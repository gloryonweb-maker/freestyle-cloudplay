package com.gloryonweb.cloudplayinstaller

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.URL
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * CloudPlay installer for Android phones. Does what installer/install.js
 * does on Windows: finds the Freestyle, downloads the latest CloudPlay.wgt
 * from this repository's releases and installs it over sdb.
 */
class MainActivity : Activity() {

    companion object {
        const val REPO = "gloryonweb-maker/freestyle-cloudplay"
        const val APP_ID = "FrstyCloud.CloudPlay"
        const val PKG_ID = "FrstyCloud"
        const val REMOTE_FILE = "/home/owner/share/tmp/sdk_tools/package.wgt"

        const val BG = 0xFF14162E.toInt()
        const val CARD = 0xFF22264A.toInt()
        const val TEXT = 0xFFEEEEEE.toInt()
        const val DIM = 0xFFAAB0D0.toInt()
        const val GREEN = 0xFF9FE870.toInt()
    }

    private lateinit var phoneIpView: TextView
    private lateinit var tvIpInput: EditText
    private lateinit var findButton: Button
    private lateinit var installButton: Button
    private lateinit var guidePanel: LinearLayout
    private lateinit var guideIpView: TextView
    private lateinit var finalPanel: LinearLayout
    private lateinit var statusView: TextView
    private lateinit var scroll: ScrollView

    @Volatile private var running = false
    @Volatile private var cancelled = false

    // ---------- screen ----------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = BG

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(32))
        }
        scroll = ScrollView(this).apply {
            setBackgroundColor(BG)
            addView(root)
        }
        setContentView(scroll)

        root.addView(text("CloudPlay 설치", 28f, TEXT, bold = true))
        root.addView(text("더 프리스타일 1세대와 삼성 스마트 TV(대략 2017~2022년 모델)에 CloudPlay를 설치해요. 이 폰과 TV가 같은 와이파이에 있어야 해요.", 15f, DIM).apply {
            setPadding(0, dp(6), 0, dp(16))
        })

        // 1. phone IP
        val ipCard = card()
        ipCard.addView(text("이 폰의 IP", 15f, DIM))
        phoneIpView = text("확인 중…", 34f, GREEN, bold = true)
        ipCard.addView(phoneIpView)
        ipCard.addView(text("TV 개발자 모드의 Host PC IP에 넣을 숫자예요.", 14f, DIM))
        root.addView(ipCard)

        // 2. projector
        val tvCard = card()
        tvCard.addView(text("프리스타일 / TV IP", 15f, DIM))
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        tvIpInput = EditText(this).apply {
            hint = "비워 두면 자동으로 찾아요"
            setHintTextColor(0xFF6E7398.toInt())
            setTextColor(TEXT)
            textSize = 20f
            inputType = InputType.TYPE_CLASS_PHONE
            setSingleLine()
        }
        row.addView(tvIpInput, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        findButton = smallButton("찾기") { onFind() }
        row.addView(findButton)
        tvCard.addView(row)
        root.addView(tvCard)

        // install button
        installButton = Button(this).apply {
            text = "CloudPlay 설치하기"
            textSize = 20f
            setTextColor(BG)
            typeface = Typeface.DEFAULT_BOLD
            background = rounded(GREEN)
            setPadding(0, dp(16), 0, dp(16))
            setOnClickListener { onInstall() }
        }
        root.addView(installButton, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8); bottomMargin = dp(16) })

        // developer mode guide (shown when the projector does not answer yet)
        guidePanel = card().apply { visibility = View.GONE }
        guidePanel.addView(text("TV에서 개발자 모드를 켜 주세요", 20f, TEXT, bold = true))
        guidePanel.addView(text(
            "프리스타일처럼 리모컨에 숫자 버튼이 없으면 SmartThings 앱의 리모컨을 써요. 숫자 버튼이 있는 리모컨이면 그걸로 눌러도 돼요. " +
            "이 앱은 켜 둔 채로 SmartThings 앱으로 왔다 갔다 하면 돼요.", 14f, DIM).apply { setPadding(0, dp(6), 0, dp(10)) })
        guidePanel.addView(text(
            "1. TV 메인(홈) 화면에서 [앱] 화면으로 들어가요.\n" +
            "2. 앱 화면을 맨 아래까지 내려서 [앱 설정]을 골라요.\n" +
            "3. 리모컨으로 1 2 3 4 5 를 차례로 눌러요. (SmartThings 리모컨은 [123] 버튼을 누르면 숫자판이 나와요)\n" +
            "4. 개발자 모드 창에서 [켜기(On)]를 골라요.\n" +
            "5. Host PC IP 칸에 아래 숫자를 넣어요.", 16f, TEXT).apply { setLineSpacing(0f, 1.25f) })
        guideIpView = text("", 34f, GREEN, bold = true).apply { setPadding(0, dp(8), 0, dp(8)); gravity = Gravity.CENTER }
        guidePanel.addView(guideIpView)
        guidePanel.addView(text(
            "6. [확인]을 누르고 TV 전원을 껐다 켜요(재부팅).\n" +
            "다시 켜지면 이 앱이 알아서 연결해서 설치를 이어 가요.", 16f, TEXT).apply { setLineSpacing(0f, 1.25f) })
        guidePanel.addView(image(R.drawable.guide_step1))
        guidePanel.addView(image(R.drawable.guide_step2))
        root.addView(guidePanel)

        // last step after a successful install
        finalPanel = card().apply { visibility = View.GONE }
        finalPanel.addView(text("설치 완료! 마지막으로 한 번만 더", 20f, GREEN, bold = true))
        finalPanel.addView(text("이걸 해야 리모컨 이동, 뒤로가기, 자동 업데이트가 작동해요.", 14f, DIM).apply { setPadding(0, dp(6), 0, dp(10)) })
        finalPanel.addView(text(
            "1. 다시 메인 화면 → [앱] → 맨 아래 [앱 설정]에서 리모컨으로 1 2 3 4 5\n" +
            "2. 개발자 모드는 [켜기] 그대로 두고, Host PC IP를 아래로 바꿔요.", 16f, TEXT).apply { setLineSpacing(0f, 1.25f) })
        finalPanel.addView(text("127.0.0.1", 34f, GREEN, bold = true).apply { setPadding(0, dp(8), 0, dp(8)); gravity = Gravity.CENTER })
        finalPanel.addView(text(
            "3. [확인]을 누르고 TV를 재부팅해요.\n" +
            "4. 앱 목록에서 CloudPlay를 켜고 Xbox 계정으로 로그인하면 끝이에요.\n\n" +
            "새 버전은 앱을 켤 때 알아서 설치돼요. 이 설치 앱은 지워도 돼요.", 16f, TEXT).apply { setLineSpacing(0f, 1.25f) })
        root.addView(finalPanel)

        statusView = text("", 14f, DIM).apply { setPadding(dp(4), dp(8), dp(4), 0); setTextIsSelectable(true) }
        root.addView(statusView)

        refreshPhoneIp()
    }

    override fun onResume() {
        super.onResume()
        refreshPhoneIp()
    }

    override fun onDestroy() {
        cancelled = true
        super.onDestroy()
    }

    private fun refreshPhoneIp() {
        val ips = phoneAddresses()
        val ip = ips.firstOrNull()
        phoneIpView.text = ip ?: "와이파이 연결 안 됨"
        if (ip != null) guideIpView.text = ip
    }

    // ---------- actions ----------

    private fun onFind() {
        if (running) return
        setBusy(true)
        status("같은 와이파이에서 프리스타일과 삼성 TV를 찾는 중이에요… (최대 1분)", clear = true)
        Thread {
            val list = findProjectors()
            runOnUiThread {
                setBusy(false)
                pickProjector(list) { status("찾았어요: ${it.name} (${it.ip})") }
            }
        }.start()
    }

    private fun onInstall() {
        if (running) {
            cancelled = true
            status("멈추는 중…")
            return
        }
        if (phoneAddresses().isEmpty()) {
            status("이 폰이 와이파이에 연결돼 있지 않아요. TV와 같은 와이파이에 연결해 주세요.", clear = true)
            return
        }
        guidePanel.visibility = View.GONE
        finalPanel.visibility = View.GONE
        val typed = tvIpInput.text.toString().trim()
        if (typed.isNotEmpty()) {
            startInstall(typed)
            return
        }
        setBusy(true)
        status("같은 와이파이에서 프리스타일과 삼성 TV를 찾는 중이에요… (최대 1분)", clear = true)
        Thread {
            val list = findProjectors()
            runOnUiThread {
                setBusy(false)
                pickProjector(list) { startInstall(it.ip) }
            }
        }.start()
    }

    private fun pickProjector(list: List<Device>, then: (Device) -> Unit) {
        if (list.isEmpty()) {
            status("프리스타일이나 삼성 TV를 못 찾았어요. TV가 켜져 있고 이 폰과 같은 와이파이인지 확인해 주세요. " +
                "TV IP(설정 → 일반 → 네트워크 → 네트워크 상태)를 위 칸에 직접 넣어도 돼요.")
            return
        }
        val sorted = list.sortedByDescending { if (it.name.contains("freestyle", true)) 1 else 0 }
        if (sorted.size == 1) {
            tvIpInput.setText(sorted[0].ip)
            then(sorted[0])
            return
        }
        AlertDialog.Builder(this)
            .setTitle("어느 기기에 설치할까요?")
            .setItems(sorted.map { "${it.name} ${it.model} (${it.ip})" }.toTypedArray()) { _, i ->
                tvIpInput.setText(sorted[i].ip)
                then(sorted[i])
            }
            .show()
    }

    private fun startInstall(ip: String) {
        setBusy(true, installing = true)
        cancelled = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        status("설치할 기기: $ip", clear = true)
        Thread {
            try {
                install(ip)
            } catch (e: Exception) {
                status("문제가 생겼어요: ${e.message ?: e.javaClass.simpleName}")
                status("인터넷 연결을 확인하고 다시 눌러 주세요.")
            } finally {
                runOnUiThread {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    setBusy(false)
                }
            }
        }.start()
    }

    private fun install(ip: String) {
        status("최신 CloudPlay를 내려받는 중이에요…")
        val rel = latestRelease()
        status("내려받기 완료: 버전 ${rel.first}")

        var sdb: Sdb? = null
        var guided = false
        while (sdb == null) {
            if (cancelled) { status("멈췄어요."); return }
            try {
                if (!portOpen(ip, Sdb.PORT, 1500)) throw Exception("closed")
                sdb = Sdb.connect(ip)
            } catch (e: Exception) {
                if (!guided) {
                    guided = true
                    runOnUiThread {
                        refreshPhoneIp()
                        guidePanel.visibility = View.VISIBLE
                        scroll.post { scroll.smoothScrollTo(0, guidePanel.top) }
                    }
                    status("아래 안내대로 개발자 모드를 켜 주세요. TV가 다시 켜지면 자동으로 이어서 설치해요…")
                }
                Thread.sleep(4000)
            }
        }
        runOnUiThread { guidePanel.visibility = View.GONE }
        status("TV와 연결됐어요.")

        try {
            // 2023+ TVs (Tizen 7 and up) only take apps re-signed with a
            // certificate made for that one TV through a Samsung account.
            // This app does not do that yet, so stop with a clear message.
            val ver = try { sdb.platformVersion() } catch (_: Exception) { null }
            val major = ver?.substringBefore('.')?.toIntOrNull()
            if (ver != null) status("TV 타이젠 버전: $ver")
            if (major != null && major >= 7) {
                status("이 TV는 2023년 이후 모델(타이젠 7 이상)이라 이 앱으로는 아직 설치할 수 없어요. " +
                    "삼성 계정으로 TV 전용 인증서를 만들어 다시 서명해야 해서, 지금은 PC의 TizenBrew Installer로 설치해 주세요.")
                return
            }
            closeApp(ip)
            Thread.sleep(1500)
            status("TV로 보내는 중이에요…")
            sdb.pushFile(REMOTE_FILE, rel.second)
            Thread.sleep(3000)
            status("설치하는 중이에요… (1~2분)")
            val out = sdb.shell("vd_appinstall $PKG_ID $REMOTE_FILE")
            val st = appVersion(ip)
            when {
                st == rel.first -> {
                    status("설치 완료 (버전 ${rel.first})")
                    runOnUiThread {
                        finalPanel.visibility = View.VISIBLE
                        scroll.post { scroll.smoothScrollTo(0, finalPanel.top) }
                    }
                }
                Regex("install completed|100%", RegexOption.IGNORE_CASE).containsMatchIn(out) ->
                    status("설치는 끝났다고 나왔는데 버전 확인이 안 돼요. 설치 버튼을 한 번 더 눌러 주세요.")
                else -> {
                    status("설치가 안 됐어요. 설치 버튼을 다시 눌러 주세요.")
                    status("TV가 보낸 내용:\n" + out.trim().lines().takeLast(6).joinToString("\n"))
                }
            }
        } finally {
            sdb.close()
        }
    }

    // ---------- network helpers ----------

    data class Device(val ip: String, val name: String, val model: String)

    private fun phoneAddresses(): List<String> {
        val out = mutableListOf<String>()
        try {
            val ifs = Collections.list(NetworkInterface.getNetworkInterfaces())
                .sortedByDescending { if (it.name.startsWith("wlan")) 1 else 0 }
            for (nif in ifs) {
                if (!nif.isUp || nif.isLoopback) continue
                for (a in Collections.list(nif.inetAddresses)) {
                    if (a is Inet4Address && a.isSiteLocalAddress) out.add(a.hostAddress ?: continue)
                }
            }
        } catch (_: Exception) {}
        return out
    }

    private fun portOpen(host: String, port: Int, ms: Int): Boolean = try {
        Socket().use { it.connect(InetSocketAddress(host, port), ms); true }
    } catch (_: Exception) { false }

    private fun http(url: String, method: String = "GET", timeout: Int = 15000, accept: String = "*/*"): Pair<Int, ByteArray> {
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = timeout
        c.readTimeout = timeout
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", "CloudPlay-Installer-Android")
        c.setRequestProperty("Accept", accept)
        try {
            val code = c.responseCode
            val stream = if (code >= 400) c.errorStream else c.inputStream
            val buf = ByteArrayOutputStream()
            stream?.use { it.copyTo(buf) }
            return code to buf.toByteArray()
        } finally {
            c.disconnect()
        }
    }

    // Samsung TVs and the Freestyle answer on port 8001 with their model.
    private fun deviceInfo(ip: String): Device? = try {
        val (_, body) = http("http://$ip:8001/api/v2/", timeout = 2500)
        val j = JSONObject(String(body))
        val d = j.optJSONObject("device") ?: JSONObject()
        Device(ip, d.optString("name").ifEmpty { j.optString("name", "Samsung") }, d.optString("modelName"))
    } catch (_: Exception) { null }

    private fun findProjectors(): List<Device> {
        val subnets = phoneAddresses().map { it.substringBeforeLast('.') }.distinct()
        val ips = subnets.flatMap { s -> (1..254).map { "$s.$it" } }
        val found = Collections.synchronizedList(mutableListOf<Device>())
        val pool = Executors.newFixedThreadPool(64)
        val next = AtomicInteger(0)
        repeat(64) {
            pool.execute {
                while (true) {
                    val i = next.getAndIncrement()
                    if (i >= ips.size) break
                    if (portOpen(ips[i], 8001, 700)) deviceInfo(ips[i])?.let { found.add(it) }
                }
            }
        }
        pool.shutdown()
        pool.awaitTermination(90, TimeUnit.SECONDS)
        return found.toList()
    }

    private fun latestRelease(): Pair<String, ByteArray> {
        val (code, body) = http("https://api.github.com/repos/$REPO/releases/latest", accept = "application/vnd.github+json")
        if (code != 200) throw Exception("GitHub 응답 $code")
        val j = JSONObject(String(body))
        val assets = j.getJSONArray("assets")
        var url: String? = null
        for (i in 0 until assets.length()) {
            val a = assets.getJSONObject(i)
            if (a.getString("name").endsWith(".wgt")) { url = a.getString("browser_download_url"); break }
        }
        if (url == null) throw Exception("릴리스에 .wgt 파일이 없어요")
        val (fc, file) = http(url, timeout = 60000)
        if (fc != 200 || file.size < 2 || file[0] != 'P'.code.toByte() || file[1] != 'K'.code.toByte()) {
            throw Exception("내려받기 실패")
        }
        return j.optString("tag_name").removePrefix("v") to file
    }

    private fun appVersion(ip: String): String? = try {
        val (code, body) = http("http://$ip:8001/api/v2/applications/$APP_ID", timeout = 4000)
        if (code == 200) JSONObject(String(body)).optString("version") else null
    } catch (_: Exception) { null }

    private fun closeApp(ip: String) {
        try { http("http://$ip:8001/api/v2/applications/$APP_ID", method = "DELETE", timeout = 4000) } catch (_: Exception) {}
    }

    // ---------- small UI helpers ----------

    private fun status(line: String, clear: Boolean = false) {
        runOnUiThread {
            statusView.text = if (clear || statusView.text.isEmpty()) line else "${statusView.text}\n$line"
        }
    }

    private fun setBusy(busy: Boolean, installing: Boolean = false) {
        running = busy
        findButton.isEnabled = !busy
        tvIpInput.isEnabled = !busy
        installButton.isEnabled = !busy || installing
        installButton.text = if (busy && installing) "멈추기" else "CloudPlay 설치하기"
        installButton.alpha = if (installButton.isEnabled) 1f else 0.5f
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun rounded(color: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(16).toFloat()
    }

    private fun text(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = s
        textSize = size
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun card() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(CARD)
        setPadding(dp(18), dp(16), dp(18), dp(16))
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(14) }
    }

    private fun smallButton(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        textSize = 16f
        setTextColor(TEXT)
        background = rounded(0xFF3A3F70.toInt())
        setPadding(dp(18), dp(8), dp(18), dp(8))
        setOnClickListener { onClick() }
    }

    private fun image(res: Int) = ImageView(this).apply {
        setImageResource(res)
        adjustViewBounds = true
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(12) }
    }
}
