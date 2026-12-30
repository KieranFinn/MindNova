package local.deepmind.query

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.file.Files
import java.security.MessageDigest
import java.time.LocalDate

/** 只由主窗口显式请求一次文件授权。未向子框架开放 WebChromeClient 的通用文件选择器。 */
internal class Documents(
    private val activity: ComponentActivity,
    private val tell: (String) -> Unit,
    private val restored: () -> Unit,
) {
    companion object {
        const val RESEARCH = "/_inline/research-file"
        const val BACKUP = "/_inline/backup"
        private const val MAX_JSON = 512 * 1024
    }

    private val resolver get() = activity.contentResolver
    private var pending: ((Uri?) -> Unit)? = null
    private var busy = false
    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val receive = pending
        pending = null
        receive?.invoke(if (result.resultCode == Activity.RESULT_OK) result.data?.data else null)
    }

    fun discardPending() {
        pending = null
    }

    fun save(name: String, html: Boolean, text: String) {
        val extension = if (html) ".html" else ".md"
        val title = name.removeSuffix(extension).take(60).replace(Regex("""[\p{Cc}\p{Cf}/\\:*?"<>|]"""), "-")
            .trim(' ', '.').ifBlank { "MindNova" } + extension
        pick(if (html) "text/html" else "text/markdown", title) { uri ->
            withContext(Dispatchers.IO) {
                output(uri).bufferedWriter(Charsets.UTF_8).use { it.write(text) }
            }
            notice("已保存")
        }
    }

    fun backup(reply: ((Int) -> Unit)? = null) {
        val title = "MindNova 备份 ${LocalDate.now()}.db"
        if (reply == null) return pick("*/*", title) { snapshot(it, backup = true) }
        pick("*/*", title, onStop = reply) { uri ->
            reply(if (snapshot(uri, backup = true)) 200 else 422)
        }
    }
    fun restore() = pick("*/*") { snapshot(it, backup = false) }

    private suspend fun snapshot(uri: Uri, backup: Boolean): Boolean {
        val engine = (activity.application as App).engine
        val folder = withContext(Dispatchers.IO) { Files.createTempDirectory(activity.cacheDir.toPath(), "snapshot-").toFile() }
        val draft = File(folder, "copy.db")
        try {
            if (!backup) withContext(Dispatchers.IO) {
                input(uri).use { source -> draft.outputStream().use { source.copyTo(it) } }
            }
            val error = engine.run(if (backup) "backup" else "restore", draft.path)
            if (error != null) {
                tell(error)
                return false
            }
            if (backup) {
                withContext(Dispatchers.IO) {
                    // 文件提供者可能截断写入。关闭后再按块回读，只把核对通过的副本报给页面。
                    val digest = MessageDigest.getInstance("SHA-256")
                    java.security.DigestInputStream(draft.inputStream(), digest).use { source ->
                        output(uri).use { source.copyTo(it) }
                    }
                    val expected = digest.digest()
                    val block = ByteArray(65536)
                    input(uri).use { file ->
                        var remaining = draft.length()
                        while (remaining > 0) {
                            val n = file.read(block)
                            if (n <= 0 || n > remaining) throw IOException()
                            digest.update(block, 0, n)
                            remaining -= n
                        }
                        if (file.read() != -1 || !expected.contentEquals(digest.digest())) throw IOException()
                    }
                }
                notice("已备份")
            } else {
                restored()
                notice("已恢复")
            }
            return true
        } finally {
            // 连同 SQLite 可能产生的 WAL 一起清理，取消操作也不保留中间副本。
            withContext(NonCancellable + Dispatchers.IO) { folder.deleteRecursively() }
        }
    }

    fun research(reply: (Int, String) -> Unit) {
        pick("application/json", onStop = { reply(it, "") }) { uri ->
            val result = withContext(Dispatchers.IO) {
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                }
                if (name == null || name.length > 255 || !name.endsWith(".json", true)) throw IOException()
                // 不依赖提供者报的文件长度。多读一个字节，就能拒绝截断后仍像 JSON 的超大输入。
                val bytes = ByteArray(MAX_JSON + 1)
                var count = 0
                input(uri).use { stream ->
                    while (count < bytes.size) {
                        val size = stream.read(bytes, count, bytes.size - count)
                        if (size < 0) break
                        if (size == 0) throw IOException()
                        count += size
                    }
                }
                if (count !in 1..MAX_JSON) throw IOException()
                val text = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, count))
                JSONObject().put("name", name.substringAfterLast('/')).put("text", text.toString()).toString()
            }
            reply(200, result)
        }
    }

    private fun input(uri: Uri) = resolver.openInputStream(uri) ?: throw IOException()
    private fun output(uri: Uri) = resolver.openOutputStream(uri, "wt") ?: throw IOException()
    private fun notice(text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()

    private fun pick(
        type: String,
        title: String? = null,
        onStop: (Int) -> Unit = { code ->
            when (code) {
                204 -> Unit
                409 -> notice("请先完成上一次文件操作")
                503 -> tell("没能打开系统文件选择器，请检查文件管理器。")
                else -> tell("无法读写所选文件，请检查权限、可用空间或换一个位置。")
            }
        },
        action: suspend (Uri) -> Unit,
    ) {
        if (busy || pending != null) return onStop(409)
        val intent = Intent(if (title == null) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType(type)
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
        if (title != null) intent.putExtra(Intent.EXTRA_TITLE, title)
        pending = { uri ->
            if (uri == null) onStop(204)
            else if (uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority.isNullOrEmpty()) onStop(422)
            else activity.lifecycleScope.launch {
                busy = true
                try {
                    action(uri)
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    // 提供者的错误可能包含私有文件名或来源，不把原始异常交给页面或日志。
                    onStop(422)
                } finally {
                    busy = false
                }
            }
        }
        try {
            picker.launch(intent)
        } catch (_: ActivityNotFoundException) {
            pending = null
            onStop(503)
        } catch (_: SecurityException) {
            pending = null
            onStop(503)
        }
    }
}
