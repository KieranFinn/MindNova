package local.deepmind.query

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.webkit.WebResourceResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** 只接收打包解析器整理过的页面。回答不落盘，不进入主页面的来源和引擎。 */
internal class PreviewPages {
    companion object {
        const val ORIGIN = "https://mindnova-preview.invalid"
        const val REGISTER = "/_inline/page"
        private const val LIFETIME = 15_000L
        private const val CHARSET = "<meta charset=\"utf-8\">"
    }

    private class Page(val bytes: ByteArray, val policy: String, val expires: Long)

    // WebView 在后台线程读取资源，主线程负责登记和回收。
    private val pages = ConcurrentHashMap<String, Page>()
    private val main = Handler(Looper.getMainLooper())

    fun clear() {
        main.removeCallbacksAndMessages(null)
        pages.clear()
    }

    suspend fun register(body: String): String? {
        if (pages.size >= 16) return null
        val page = withContext(Dispatchers.Default) {
            try {
                prepare(body)
            } catch (_: JSONException) {
                null
            }
        } ?: return null
        if (pages.size >= 16) return null
        val address = "$ORIGIN/${UUID.randomUUID()}"
        pages[address] = page
        main.postDelayed({ pages.remove(address) }, LIFETIME)
        return address
    }

    private fun prepare(body: String): Page? {
        if (body.length > 3_145_728 || body.toByteArray().size > 3_145_728) return null
        val data = JSONObject(body)
        val html = data.opt("html") as? String ?: return null
        val scripts = data.getJSONArray("scripts")
        val handlers = data.getJSONArray("handlers")
        if (!html.startsWith("<!DOCTYPE html>") || CHARSET !in html || html.toByteArray().size > 1_048_576 ||
            scripts.length() !in 1..64 || handlers.length() > 96) return null

        val actions = if (handlers.length() == 0) "'none'" else "'unsafe-hashes' ${hashes(handlers)}"
        val policy = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; " +
            "frame-src 'none'; child-src 'none'; object-src 'none'; worker-src 'none'; " +
            "img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; " +
            "script-src ${hashes(scripts)}; script-src-attr $actions"
        val meta = "<meta http-equiv=\"Content-Security-Policy\" content=\"$policy\">"
        return Page(html.replaceFirst(CHARSET, CHARSET + meta).toByteArray(), policy, SystemClock.elapsedRealtime() + LIFETIME)
    }

    private fun hashes(blocks: JSONArray): String {
        val sha = MessageDigest.getInstance("SHA-256")
        return (0 until blocks.length()).map { index ->
            val text = blocks.get(index) as? String ?: throw JSONException("script")
            "'sha256-" + Base64.getEncoder().encodeToString(sha.digest(text.toByteArray())) + "'"
        }.distinct().joinToString(" ")
    }

    fun recognizes(address: String) = pages.containsKey(address)

    /** 只由 GET 子框架消费一次。即使脚本取到了自己的地址，也无法再取到内容。 */
    fun take(address: String): WebResourceResponse? {
        val page = pages.remove(address) ?: return null
        if (SystemClock.elapsedRealtime() >= page.expires) return null
        val headers = mapOf(
            "Content-Security-Policy" to "sandbox allow-scripts allow-forms; frame-ancestors $APP_ORIGIN; ${page.policy}",
            "Cache-Control" to "no-store",
            "X-Content-Type-Options" to "nosniff",
            "X-DNS-Prefetch-Control" to "off",
            "Referrer-Policy" to "no-referrer",
            "Permissions-Policy" to "camera=(), microphone=(), geolocation=(), payment=(), usb=(), " +
                "display-capture=(), clipboard-read=(), clipboard-write=(), fullscreen=(), autoplay=()",
        )
        return WebResourceResponse("text/html", "utf-8", 200, "OK", headers, page.bytes.inputStream())
    }
}
