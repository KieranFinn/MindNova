package local.deepmind.query

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.LocalDate

/** 唯一的界面。页面从应用包里读，请求转给引擎；存文件这类要系统帮忙的事在这里做。 */
class MainActivity : ComponentActivity() {
    private val engine get() = (application as App).engine
    private lateinit var frame: FrameLayout
    private lateinit var web: WebView
    private var page: JavaScriptReplyProxy? = null

    /** 等你选好位置之后要写进去的内容。 */
    private var pending: ((Uri) -> Unit)? = null
    private fun chosen(uri: Uri?) {
        val save = pending
        pending = null
        if (uri != null) save?.invoke(uri)
    }
    private val create = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*"), ::chosen)
    private val createHtml = registerForActivityResult(ActivityResultContracts.CreateDocument("text/html"), ::chosen)
    private val open = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) restore(uri)
    }

    @SuppressLint("SetJavaScriptEnabled") // 页面全部来自应用包，外面的内容加载不进来
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            tell("系统自带的网页组件太旧了。请到应用商店更新「Android System WebView」，再打开一次。") { finish() }
            return
        }
        // 只有自己做的调试版才能连上检查，正式版不行
        WebView.setWebContentsDebuggingEnabled(applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = Pages()
        }
        frame = FrameLayout(this).apply { addView(web) }
        setContentView(frame)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // 避开状态栏、底部手势条，打字时避开键盘
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val look = getSharedPreferences("window", MODE_PRIVATE)
        paint(look.getString("background", "#F7FAF8")!!, look.getBoolean("dark", false))
        onBackPressedDispatcher.addCallback(this) { tellPage("back") }

        WebViewCompat.addWebMessageListener(web, "dmqBridge", setOf(ORIGIN)) { _, message, _, isMain, reply ->
            if (isMain) {
                page = reply
                message.data?.let(::fromPage)
            }
        }
        engine.onReply = { page?.postMessage(it) }
        web.loadUrl("$ORIGIN/")
    }

    override fun onDestroy() {
        engine.onReply = null
        if (::web.isInitialized) web.destroy()
        super.onDestroy()
    }

    private fun fromPage(text: String) {
        if (!text.startsWith("{\"shell\"")) return engine.send(text)
        val message = JSONObject(text).getJSONObject("shell")
        when (message.getString("kind")) {
            "theme" -> {
                val background = message.getString("background")
                val dark = message.getBoolean("dark")
                getSharedPreferences("window", MODE_PRIVATE).edit()
                    .putString("background", background).putBoolean("dark", dark).apply()
                paint(background, dark)
            }
            "leave" -> moveTaskToBack(true)
            "save" -> choose(message.getString("name"), message.optString("format") == "html") { uri ->
                write(uri, message.getString("text").toByteArray(Charsets.UTF_8))
            }
            "backup" -> choose("MindNova 备份 ${LocalDate.now()}.db", then = ::backUp)
            "restore" -> open.launch(arrayOf("*/*"))
        }
    }

    private fun tellPage(command: String) {
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('shell', { detail: '$command' }))", null)
    }

    private fun paint(background: String, dark: Boolean) {
        frame.setBackgroundColor(Color.parseColor(background))
        WindowCompat.getInsetsController(window, frame).run {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    // ── 存文件、备份、恢复：引擎写在应用自己的地方，再搬到你选的位置 ──

    private fun choose(name: String, html: Boolean = false, then: (Uri) -> Unit) {
        if (pending != null) return
        pending = then
        try {
            (if (html) createHtml else create).launch(name.replace('/', '-'))
        } catch (error: ActivityNotFoundException) {
            pending = null
            tell("没能打开保存窗口，请检查系统文件管理器")
        }
    }

    private fun write(uri: Uri, bytes: ByteArray) {
        try {
            val output = contentResolver.openOutputStream(uri, "wt") ?: throw IOException("无法写入所选位置")
            output.use { it.write(bytes) }
            Toast.makeText(this, "已保存", Toast.LENGTH_SHORT).show()
        } catch (error: SecurityException) {
            tell("没有权限保存到这里，请换一个位置")
        } catch (error: IOException) {
            tell("没能保存：${error.message}")
        }
    }

    private fun backUp(uri: Uri) {
        val draft = File(cacheDir, "backup.db").apply { delete() }
        engine.run("backup", draft.path) { error ->
            if (error == null) write(uri, draft.readBytes()) else tell(error)
            draft.delete()
        }
    }

    private fun restore(uri: Uri) {
        val copy = File(cacheDir, "restore.db")
        try {
            contentResolver.openInputStream(uri)!!.use { input -> copy.outputStream().use(input::copyTo) }
        } catch (error: IOException) {
            return tell("读不到这个文件：${error.message}")
        }
        engine.run("restore", copy.path) { error ->
            copy.delete()
            if (error == null) {
                web.reload()
                Toast.makeText(this, "已恢复", Toast.LENGTH_SHORT).show()
            } else tell("没有成功，现在的对话没有变。\n$error")
        }
    }

    private fun tell(text: String, then: () -> Unit = {}) {
        AlertDialog.Builder(this).setMessage(text).setPositiveButton("好") { _, _ -> then() }.setCancelable(false).show()
    }

    /** 只加载应用包里的文件；回答里的网址交给浏览器。 */
    private inner class Pages : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val path = request.url.path.orEmpty().trimStart('/').ifEmpty { "index.html" }
            val type = TYPES[path.substringAfterLast('.')]
            return try {
                if (request.url.host != HOST || type == null || ".." in path) throw IOException(path)
                WebResourceResponse(type, "utf-8", assets.open("frontend/$path"))
            } catch (_: IOException) {
                WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArray(0).inputStream())
            }
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            if (request.hasGesture() && request.url.scheme in setOf("http", "https", "mailto")) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(this@MainActivity, "没有能打开网址的应用", Toast.LENGTH_SHORT).show()
                }
            }
            return true
        }
    }

    private companion object {
        const val HOST = "appassets.androidplatform.net" // 安卓专门留给应用自带页面用的网址，不会联网
        const val ORIGIN = "https://$HOST"
        val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "css" to "text/css", "svg" to "image/svg+xml",
            "png" to "image/png", "woff2" to "font/woff2", "woff" to "font/woff", "ttf" to "font/ttf",
        )
    }
}
