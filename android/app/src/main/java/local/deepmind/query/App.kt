package local.deepmind.query

import android.app.Application
import android.os.Handler
import android.os.Looper
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import org.json.JSONObject
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

/** 引擎跟着应用走，不跟着界面走：转屏、切出去再回来，正在生成的回答都不会断。 */
class App : Application() {
    lateinit var engine: EngineHost
        private set

    override fun onCreate() {
        super.onCreate()
        // 首次安装要解包解释器。与 WebView 并行启动，别等页面发来第一条消息才开始。
        engine = EngineHost(this)
    }
}

fun interface LineListener {
    fun onLine(line: String)
}

/** 引擎就在应用自己的进程里，直接调用函数说话，没有端口。 */
class EngineHost(app: Application) {
    private companion object {
        const val ERROR = "本机引擎没有响应。请稍后重试，仍未恢复时请完全关闭应用后重新打开。"
        const val PAGE_RANGE = 1L shl 32
    }
    private var page = 0L
    private var onReply: ((String) -> Unit)? = null
    private var onFailure: ((String) -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val tasks = HashMap<Int, (String?) -> Unit>()
    private var early: ArrayList<JSONObject>? = ArrayList()
    private var nextTask = 0
    private lateinit var engine: PyObject
    private var failed = false
    private val timeout = Runnable { started(false) }

    init {
        main.postDelayed(timeout, 60_000)
        worker.execute {
            try {
                if (!Python.isStarted()) Python.start(AndroidPlatform(app))
                val listener = LineListener(::received)
                engine = Python.getInstance().getModule("android_entry").callAttr("start", listener)
            } catch (_: Exception) {
                main.post { started(false) }
            } catch (_: LinkageError) {
                main.post { started(false) }
            }
        }
    }

    /** 恢复备份后页面从 1 重新编号。旧窗口仍在路上的分段不能投到新窗口。 */
    fun connect(reply: (String) -> Unit, failure: (String) -> Unit): Long {
        disconnect(page)
        page += PAGE_RANGE
        onReply = reply
        onFailure = failure
        if (failed) failure(ERROR)
        return page
    }

    // 覆盖安装后系统可能紧接着重新打开界面，旧窗口晚销毁时不能清空新窗口的请求。
    fun owns(connection: Long) = connection == page && onReply != null

    fun disconnect(connection: Long) {
        if (!owns(connection)) return
        onReply = null
        onFailure = null
        early?.removeAll { it.optLong("id") > 0 }
    }

    fun request(message: JSONObject) {
        val id = message.optLong("id")
        if (id !in 1L until PAGE_RANGE || message.has("task")) return
        send(message.put("id", page + id))
    }

    /** 让引擎做备份或恢复。编号用负数，和界面的请求分开。 */
    suspend fun run(task: String, path: String): String? = suspendCoroutine { done ->
        val id = --nextTask
        tasks[id] = { done.resume(it) }
        send(JSONObject().put("id", id).put("task", task).put("path", path))
    }

    private fun started(ok: Boolean) {
        main.removeCallbacks(timeout)
        val waiting = early.orEmpty()
        early = null
        if (!ok && !failed) onFailure?.invoke(ERROR)
        failed = !ok
        // 启动超时后逐个报告失败。迟到的 ready 只接受新请求，绝不自动重发。
        waiting.forEach(::send)
    }

    private fun send(message: JSONObject) {
        early?.let { it.add(message); return }
        val id = message.getLong("id")
        if (failed) return reject(id)
        worker.execute {
            try {
                engine.callAttr("receive", message.toString())
            } catch (_: Exception) {
                main.post { reject(id) }
            }
        }
    }

    private fun reject(id: Long) {
        if (id < 0) tasks.remove(id.toInt())?.invoke(ERROR)
        else if (id - page in 1L until PAGE_RANGE) {
            onReply?.invoke(JSONObject().put("id", id - page).put("error", ERROR).toString())
        }
    }

    private fun received(line: String) {
        if (line.startsWith("{\"ready\"")) {
            main.post { started(JSONObject(line).optBoolean("ready")) }
            return
        }
        // 引擎固定以 id 开头。在引擎线程换回页面编号，避免主线程复制很长的导出全文。
        val comma = line.indexOf(',')
        if (comma < 7 || !line.startsWith("{\"id\":")) return
        val id = line.substring(6, comma).trim().toLongOrNull() ?: return
        if (id > 0) {
            val local = id % PAGE_RANGE
            val reply = line.replaceRange(6, comma, local.toString())
            main.post { if (id - local == page) onReply?.invoke(reply) }
            return
        }
        val message = JSONObject(line)
        if (message.has("end") || message.has("error")) {
            main.post { tasks.remove(id.toInt())?.invoke(message.optString("error").ifEmpty { null }) }
        }
    }
}
