package local.deepmind.query

import android.content.res.AssetManager
import java.io.InputStream

/** 只在应用主页带上当前 APK 的版本和构建号。脚本、字体等静态资源仍以流的方式读取。 */
internal fun AssetManager.openFrontend(path: String): InputStream {
    val stream = open("frontend/$path")
    if (path != "index.html") return stream
    val version = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"
    val html = stream.bufferedReader().use { it.readText() }
    return html.replaceFirst("<html ", "<html data-android-version=\"$version\" ").byteInputStream()
}
