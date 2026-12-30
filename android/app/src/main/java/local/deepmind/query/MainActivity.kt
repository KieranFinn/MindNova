package local.deepmind.query

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.core.content.edit
import androidx.core.graphics.toColorInt
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Executors

private const val HOST = "appassets.androidplatform.net"
internal const val APP_ORIGIN = "https://$HOST"
private const val HOME = "$APP_ORIGIN/"
private fun Uri.local() = scheme == "https" && encodedAuthority == HOST

/** 主页面来自应用包。模型提供的交互网页有独立来源和沙箱，不能调用本机接口。 */
class MainActivity : ComponentActivity() {
    private val engine get() = (application as App).engine
    private lateinit var frame: FrameLayout
    private var launchMark: ImageView? = null
    private lateinit var web: WebView
    private val refresh by lazy { InteractionRefresh(window, web) }
    private val previews = PreviewPages()
    private val documents = Documents(this, { tell(it) }) { if (active) web.reload() }
    private val decoder = Executors.newSingleThreadExecutor()
    private val preparing = HashMap<Int, Job>()
    private var research: Int? = null
    private var page: ((String) -> Unit)? = null
    private var generation = 0L
    private var active = false
    private val checkPage = Runnable {
        if (active && page == null && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            tell("界面未能载入。请更新「Android System WebView」后重新打开应用。") { finish() }
        }
    }

    @SuppressLint("SetJavaScriptEnabled") // 仅应用包和经过隔离的本地页面可执行脚本
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            // 不让网页中的表单触发系统自动填充或把私有正文交给系统的内容捕获服务。
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
            }
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            webViewClient = Pages()
        }
        active = true
        frame = FrameLayout(this)
        frame.addView(web)
        // 首次绘制前，WebView 即使先提交了一个空白帧，也保持同一份图标和主题色。
        launchMark = ImageView(this).apply {
            setImageResource(R.drawable.icon_front)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            frame.addView(this, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER))
        }
        // 同一方向的键盘和系统栏取最大值，避免重复留白。
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(frame)
        val look = getSharedPreferences("window", MODE_PRIVATE)
        val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        if (look.getBoolean("system", true)) paint(null, night)
        else paint(look.getString("background", null), look.getBoolean("dark", night))
        onBackPressedDispatcher.addCallback(this) {
            val ime = WindowInsetsCompat.Type.ime()
            when {
                ViewCompat.getRootWindowInsets(frame)?.isVisible(ime) == true ->
                    WindowCompat.getInsetsController(window, frame).hide(ime)
                page == null -> moveTaskToBack(true)
                else -> web.evaluateJavascript("window.dispatchEvent(new CustomEvent('shell', {detail:'back'}))", null)
            }
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "dmqBridge", setOf(APP_ORIGIN)) { _, message, origin, main, reply ->
                if (active && main && origin.local() && message.type == WebMessageCompat.TYPE_STRING) {
                    message.data?.let { receive(it, reply::postMessage) }
                }
            }
            web.loadUrl(HOME)
        } else {
            dispose()
            tell("系统自带的网页组件太旧了。请到应用商店更新「Android System WebView」，再打开一次。") { finish() }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (active) ViewCompat.requestApplyInsets(frame)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (active && event.actionMasked != MotionEvent.ACTION_MOVE) refresh.input(event.actionMasked)
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (active && event.actionMasked == MotionEvent.ACTION_SCROLL) refresh.input(event.actionMasked)
        return super.dispatchGenericMotionEvent(event)
    }

    override fun onStart() {
        super.onStart()
        if (active) {
            web.onResume()
            refresh.resume()
            if (page == null) {
                frame.removeCallbacks(checkPage)
                frame.postDelayed(checkPage, 20_000)
            }
        }
    }

    override fun onStop() {
        if (active) {
            frame.removeCallbacks(checkPage)
            refresh.pause()
            web.onPause()
        }
        super.onStop()
    }

    private fun detachPage() {
        engine.disconnect(generation)
        generation++
        frame.removeCallbacks(checkPage)
        documents.discardPending()
        page = null
        research = null
        preparing.values.toList().forEach { it.cancel() }
        preparing.clear()
        previews.clear()
    }

    private fun dispose() {
        if (!active) return
        active = false
        refresh.pause()
        detachPage()
        frame.removeView(web)
        web.destroy()
    }

    override fun onDestroy() {
        dispose()
        decoder.shutdownNow()
        super.onDestroy()
    }

    /** 大型网页、图解和导出的 JSON 在后台按收到的顺序解包，停止消息不能抢到请求前。 */
    private fun receive(text: String, reply: (String) -> Unit) {
        val current = generation
        if (page == null) frame.removeCallbacks(checkPage)
        page = reply
        decoder.execute {
            val message = try { JSONObject(text) } catch (_: JSONException) { return@execute }
            runOnUiThread {
                if (active && !isFinishing && current == generation && engine.owns(current)) fromPage(message)
            }
        }
    }

    private fun fromPage(message: JSONObject) {
        message.optJSONObject("shell")?.let { return shell(it) }
        val id = message.optInt("id")
        if (id <= 0 || message.has("task")) return
        if (message.optBoolean("cancel")) {
            if (research == id) research = null
            else preparing.remove(id)?.cancel() ?: engine.request(message)
            return
        }
        val method = message.optString("method")
        val path = message.optString("path")
        when {
            path.startsWith("/api/v1/") && method in METHODS -> engine.request(message)
            path == PreviewPages.REGISTER && method == "POST" -> {
                val job = lifecycleScope.launch(start = CoroutineStart.LAZY) {
                    val url = previews.register(message.optString("body"))
                    preparing.remove(id)
                    respond(id, if (url == null) 422 else 200, url.orEmpty())
                }
                preparing[id] = job
                job.start()
            }
            path == Documents.BACKUP && method == "POST" -> {
                val current = generation
                documents.backup { status ->
                    if (generation == current) respond(id, status, if (status == 200) "saved" else "")
                }
            }
            path == Documents.RESEARCH && method == "POST" && research == null -> {
                val current = generation
                research = id
                documents.research { status, body ->
                    if (generation == current && research == id) {
                        research = null
                        respond(id, status, body)
                    }
                }
            }
            else -> respond(id, 403)
        }
    }

    private fun respond(id: Int, status: Int, text: String = "") {
        val current = generation
        decoder.execute {
            val line = JSONObject().put("id", id).put("status", status).put("text", text).put("end", true).toString()
            runOnUiThread { if (current == generation) page?.invoke(line) }
        }
    }

    private fun shell(message: JSONObject) {
        when (message.optString("kind")) {
            "theme" -> {
                val background = message.optString("background")
                if (!COLOR.matches(background)) return
                val dark = message.optBoolean("dark")
                getSharedPreferences("window", MODE_PRIVATE).edit {
                    putString("background", background)
                    putBoolean("dark", dark)
                    putBoolean("system", message.optBoolean("system"))
                }
                paint(background, dark)
            }
            "leave" -> moveTaskToBack(true)
            "save" -> {
                val format = message.optString("format")
                if (format == "html" || format == "md") {
                    documents.save(message.optString("name"), format == "html", message.opt("text") as? String ?: return)
                }
            }
            "backup" -> documents.backup()
            "restore" -> documents.restore()
        }
    }

    private fun paint(background: String?, dark: Boolean) {
        val color = if (background != null && COLOR.matches(background)) background.toColorInt() else getColor(R.color.paper)
        frame.setBackgroundColor(color)
        launchMark?.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, frame).run {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun tell(text: String, then: () -> Unit = {}) {
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this).setMessage(text).setPositiveButton("好") { _, _ -> then() }.setCancelable(false).show()
    }

    private inner class Pages : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) {
            if (url != HOME || !active || launchMark == null) return
            view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    launchMark?.let { frame.removeView(it) }
                    launchMark = null
                }
            })
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            if (!active || isFinishing) return
            detachPage()
            if (url == HOME) {
                generation = engine.connect({ page?.invoke(it) }, { tell(it) })
                // 主题是主脚本启动时的第一条消息。脚本无法执行时给出可操作的提示。
                frame.postDelayed(checkPage, 20_000)
            }
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val url = request.url
            if (request.method != "GET") return denied()
            if (!url.local()) {
                if (request.isForMainFrame) return denied()
                return previews.take(url.toString()) ?: denied()
            }
            val path = if (request.isForMainFrame && url.toString() == HOME) "index.html"
                else url.encodedPath?.removePrefix("/")?.takeIf { !request.isForMainFrame && ASSET.matches(it) }
                    ?: return denied()
            val type = TYPES[path.substringAfterLast('.')] ?: return denied()
            return try {
                WebResourceResponse(type, "utf-8", 200, "OK", HEADERS, assets.open("frontend/$path"))
            } catch (_: IOException) {
                denied()
            }
        }

        private fun denied() = WebResourceResponse(
            "text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArray(0).inputStream())

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (!request.isForMainFrame) return request.method != "GET" || !previews.recognizes(url.toString())
            if (url.toString() == HOME && !request.isRedirect) return false
            if (url.host == HOST || url.host == "mindnova-preview.invalid") return true
            if (request.hasGesture() && !request.isRedirect && url.scheme in setOf("http", "https", "mailto")) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(this@MainActivity, "没有能打开网址的应用", Toast.LENGTH_SHORT).show()
                } catch (_: SecurityException) {
                    tell("系统未允许打开这个链接。")
                }
            }
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (active && request.isForMainFrame) {
                frame.removeCallbacks(checkPage)
                tell("无法载入应用界面，请更新系统网页组件后重新打开。") { finish() }
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            dispose()
            tell("系统已关闭页面。点「好」重新打开，未确认的操作不会自动重发。") { recreate() }
            return true
        }
    }

    private companion object {
        val COLOR = Regex("#[a-fA-F0-9]{6}")
        val ASSET = Regex("assets/[A-Za-z0-9_.-]+")
        val METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE")
        val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "css" to "text/css", "svg" to "image/svg+xml",
            "png" to "image/png", "woff2" to "font/woff2", "woff" to "font/woff", "ttf" to "font/ttf",
        )
        val HEADERS = mapOf(
            "Content-Security-Policy" to ("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
                "font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
                "worker-src blob:; frame-src ${PreviewPages.ORIGIN}"),
            "Referrer-Policy" to "no-referrer",
            "Cache-Control" to "no-store",
            "X-Content-Type-Options" to "nosniff",
            "X-DNS-Prefetch-Control" to "off",
            "Cross-Origin-Resource-Policy" to "same-origin",
        )
    }
}
