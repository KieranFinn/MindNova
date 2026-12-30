package local.deepmind.query

import android.os.Build
import android.os.PowerManager
import android.view.MotionEvent
import android.view.View
import android.view.Window

/** 只提出流畅度偏好，分辨率和最终显示模式仍由系统决定。 */
internal class InteractionRefresh(private val window: Window, private val content: View) {
    private val power = content.context.getSystemService(PowerManager::class.java)
    private val settle = Runnable { prefer(0f) }

    fun resume() {
        if (Build.VERSION.SDK_INT >= 35) {
            // Android 15 起，页面实际绘制时才投票，静止时无需持续请求高刷。
            content.requestedFrameRate = if (power?.isPowerSaveMode == true) View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT
                else View.REQUESTED_FRAME_RATE_CATEGORY_HIGH
        }
    }

    fun input(action: Int) {
        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_SCROLL -> {
                content.removeCallbacks(settle)
                if (power?.isPowerSaveMode == true) return prefer(0f)
                val display = content.display ?: return
                val mode = display.mode
                val peak = display.supportedModes.maxOfOrNull {
                    if (it.physicalWidth == mode.physicalWidth && it.physicalHeight == mode.physicalHeight)
                        it.refreshRate else 0f
                } ?: 0f
                if (peak > 61f) prefer(peak)
                if (action == MotionEvent.ACTION_SCROLL) releaseAfterScroll()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> releaseAfterScroll()
        }
    }

    private fun releaseAfterScroll() {
        if (window.attributes.preferredRefreshRate > 0f) content.postDelayed(settle, 1100)
    }

    private fun prefer(rate: Float) {
        val params = window.attributes
        if (params.preferredRefreshRate == rate) return
        params.preferredRefreshRate = rate
        window.attributes = params
    }

    fun pause() {
        content.removeCallbacks(settle)
        prefer(0f)
    }
}
