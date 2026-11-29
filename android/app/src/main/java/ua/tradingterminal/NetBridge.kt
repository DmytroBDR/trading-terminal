package ua.tradingterminal

import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Міст між сторінкою і мережею: сторінка викликає AndroidNet.get(id, url),
 * запит виконується у фоновому потоці, відповідь повертається у window.__netDone.
 * Дозволені лише публічні API бірж зі списку ALLOWED (тільки читання цін, без ключів).
 */
class NetBridge(private val web: WebView) {

    private val pool = Executors.newFixedThreadPool(6)
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun get(id: String, url: String) {
        pool.execute {
            var code: Int
            var body: String
            try {
                val u = URL(url)
                if (u.protocol != "https" || u.host !in ALLOWED) {
                    code = -2
                    body = "host not allowed: ${u.host}"
                } else {
                    val c = u.openConnection() as HttpURLConnection
                    c.connectTimeout = 10_000
                    c.readTimeout = 15_000
                    c.requestMethod = "GET"
                    c.setRequestProperty("Accept", "application/json")
                    c.setRequestProperty("User-Agent", "TradingTerminal/1.0 (Android)")
                    code = c.responseCode
                    val stream = if (code in 200..299) c.inputStream else c.errorStream
                    body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                    c.disconnect()
                }
            } catch (e: Exception) {
                code = -1
                body = e.message ?: "network error"
            }
            val js = "window.__netDone(${JSONObject.quote(id)},$code,${JSONObject.quote(body)})"
            main.post { web.evaluateJavascript(js, null) }
        }
    }

    companion object {
        val ALLOWED = setOf(
            "api.crypto.com",
            "api.coingecko.com",
            "api.bybit.com",
            "api.bytick.com",
            "data-api.binance.vision",
            "api.binance.com",
            "query1.finance.yahoo.com",
            "query2.finance.yahoo.com"
        )
    }
}
