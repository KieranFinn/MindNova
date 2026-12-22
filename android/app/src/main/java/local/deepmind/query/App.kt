package local.deepmind.query

import android.app.Application
import android.os.Handler
import android.os.Looper
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import org.json.JSONObject
import java.util.concurrent.Executors

/** 引擎跟着应用走，不跟着界面走：转屏、切出去再回来，正在生成的回答都不会断。 */
class App : Application() {
    val engine by lazy { EngineHost(this) }
}

fun interface LineListener {
    fun onLine(line: String)
}

/** 引擎就在应用自己的进程里，直接调用函数说话，没有端口。 */
class EngineHost(app: Application) {
    /** 把引擎的回复交给界面，在主线程上调用。 */
    var onReply: ((String) -> Unit)? = null

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val tasks = HashMap<Int, (String?) -> Unit>()
    private var early: ArrayList<String>? = ArrayList()
    private var nextTask = 0
    private lateinit var engine: PyObject

    init {
        worker.execute {
            if (!Python.isStarted()) Python.start(AndroidPlatform(app))
            val listener = LineListener { line -> main.post { received(line) } }
            engine = Python.getInstance().getModule("android_entry").callAttr("start", listener)
        }
    }

    fun send(line: String) {
        // 引擎还在启动，先排着
        early?.add(line) ?: worker.execute { engine.callAttr("receive", line) }
    }

    /** 让引擎做备份或恢复。编号用负数，和界面的请求分开。 */
    fun run(task: String, path: String, done: (String?) -> Unit) {
        val id = --nextTask
        tasks[id] = done
        send(JSONObject().put("id", id).put("task", task).put("path", path).toString())
    }

    private fun received(line: String) {
        if (line.startsWith("{\"ready\"")) {
            val waiting = early.orEmpty()
            early = null
            waiting.forEach(::send)
            return
        }
        if (!line.startsWith("{\"id\": -")) {
            onReply?.invoke(line)
            return
        }
        val message = JSONObject(line)
        if (message.has("end") || message.has("error")) {
            tasks.remove(message.getInt("id"))?.invoke(message.optString("error").ifEmpty { null })
        }
    }
}
