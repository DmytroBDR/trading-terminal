package ua.tradingterminal

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.webkit.JavascriptInterface
import android.widget.RemoteViews
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Віджет на головному екрані: настрій ринку (за даними Bybit) і 3 найсильніші сигнали,
 * які востаннє порахував термінал. Лише читання публічних цін — без ключів і без торгівлі.
 */
class TerminalWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        val app = ctx.applicationContext
        val pending = goAsync()
        thread {
            try {
                val mood = fetchMood()
                if (mood != null) prefs(app).edit().putString("mood", mood).putLong("moodAt", System.currentTimeMillis()).apply()
            } catch (_: Exception) {
            }
            render(app, mgr, ids)
            pending.finish()
        }
    }

    companion object {
        private fun prefs(c: Context) = c.getSharedPreferences("widget", Context.MODE_PRIVATE)

        /** Частка USDT-ф'ючерсів Bybit, що виросли за добу, і зміна BTC. */
        fun fetchMood(): String? {
            val c = URL("https://api.bybit.com/v5/market/tickers?category=linear").openConnection() as HttpURLConnection
            c.connectTimeout = 10000
            c.readTimeout = 15000
            try {
                if (c.responseCode != 200) return null
                val j = JSONObject(c.inputStream.bufferedReader().readText())
                val list = j.getJSONObject("result").getJSONArray("list")
                var up = 0
                var n = 0
                var btc = Double.NaN
                for (i in 0 until list.length()) {
                    val t = list.getJSONObject(i)
                    val s = t.optString("symbol")
                    if (!s.endsWith("USDT")) continue
                    val ch = t.optString("price24hPcnt").toDoubleOrNull() ?: continue
                    val to = t.optString("turnover24h").toDoubleOrNull() ?: 0.0
                    if (to < 1e6) continue
                    n++
                    if (ch > 0) up++
                    if (s == "BTCUSDT") btc = ch
                }
                if (n == 0) return null
                val share = up * 100 / n
                val word = when {
                    share >= 65 -> "ріст"
                    share >= 55 -> "скоріше ріст"
                    share > 45 -> "нейтрально"
                    share > 35 -> "скоріше падіння"
                    else -> "падіння"
                }
                val b = if (btc.isNaN()) "" else String.format(Locale.US, " · BTC %+.1f%%", btc * 100)
                return "Ринок: $word · ростуть $share%$b"
            } finally {
                c.disconnect()
            }
        }

        fun render(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
            val p = prefs(ctx)
            val v = RemoteViews(ctx.packageName, R.layout.widget_terminal)
            v.setTextViewText(R.id.w_mood, p.getString("appMood", null) ?: p.getString("mood", "Ринок: оновлюю…"))
            val sig = p.getString("signals", null)
            v.setTextViewText(R.id.w_sig, if (sig.isNullOrBlank()) "Відкрийте термінал, щоб з'явилися сигнали" else sig)
            val at = maxOf(p.getLong("moodAt", 0), p.getLong("sigAt", 0))
            v.setTextViewText(R.id.w_time, if (at > 0) "оновлено " + SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at)) else "")
            val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            v.setOnClickPendingIntent(R.id.w_root, PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            for (id in ids) mgr.updateAppWidget(id, v)
        }

        fun refreshAll(ctx: Context) {
            val mgr = AppWidgetManager.getInstance(ctx)
            val ids = mgr.getAppWidgetIds(ComponentName(ctx, TerminalWidget::class.java))
            if (ids.isNotEmpty()) render(ctx, mgr, ids)
        }
    }
}

/** Сторінка терміналу передає віджету настрій і найсильніші сигнали. */
class WidgetBridge(private val ctx: Context) {
    @JavascriptInterface
    fun save(json: String) {
        try {
            val j = JSONObject(json)
            ctx.getSharedPreferences("widget", Context.MODE_PRIVATE).edit()
                .putString("appMood", j.optString("mood").take(120).ifBlank { null })
                .putString("signals", j.optString("signals").take(300))
                .putLong("sigAt", System.currentTimeMillis())
                .apply()
            TerminalWidget.refreshAll(ctx)
        } catch (_: Exception) {
        }
    }
}
