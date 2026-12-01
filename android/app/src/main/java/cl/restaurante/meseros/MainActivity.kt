package cl.restaurante.meseros

import android.app.Activity
import android.app.AlertDialog
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.autofill.AutofillManager
import android.widget.*
import com.google.zxing.integration.android.IntentIntegrator
import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private lateinit var store: Store
    private lateinit var api: LocalApi
    private lateinit var root: LinearLayout
    private lateinit var bottomBar: LinearLayout
    private var statusView: TextView? = null
    private val handler = Handler(Looper.getMainLooper())
    private var screen = ""
    private var table: JSONObject? = null
    private var currentAttention: JSONObject? = null
    private val cart = mutableListOf<JSONObject>()
    private var currentOrderRequestId: String? = null
    @Volatile private var sendingOrder = false
    @Volatile private var busySync = false
    @Volatile private var connectionState = "checking"
    @Volatile private var connectionDetail = "Comprobando conexión con la central…"

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun productPrice(product: JSONObject, takeaway: Boolean): Long =
        if (takeaway && product.has("takeaway_price") && !product.isNull("takeaway_price")) product.getLong("takeaway_price")
        else product.getLong("price")

    private fun productPriceLabel(product: JSONObject): String =
        if (product.isNull("price")) "Precio pendiente"
        else if (product.has("takeaway_price") && !product.isNull("takeaway_price"))
            "Mesa ${pesos(product.getLong("price"))} · Llevar ${pesos(productPrice(product, true))}"
        else pesos(product.getLong("price"))

    private fun roundedBg(fillColor: Int, strokeColor: Int? = null, radiusDp: Int = 12, strokeWidthDp: Int = 1): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(fillColor)
            if (strokeColor != null) setStroke(dp(strokeWidthDp), strokeColor)
        }

    private enum class BtnTone { PRIMARY, SECONDARY, ACCENT, DANGER }

    private fun makeButton(
        label: String,
        tone: BtnTone = BtnTone.SECONDARY,
        compact: Boolean = false,
        enabled: Boolean = true,
        action: () -> Unit,
    ): Button = Button(this).apply {
        text = label
        isAllCaps = false
        isEnabled = enabled
        textSize = if (compact) 13.5f else 15.5f
        setTypeface(typeface, Typeface.BOLD)
        stateListAnimator = null
        elevation = 0f
        minimumWidth = 0; minWidth = 0
        minimumHeight = 0; minHeight = 0
        val padH = if (compact) dp(14) else dp(18)
        val padV = if (compact) dp(8) else dp(13)
        setPadding(padH, padV, padH, padV)
        val alphaFactor = if (enabled) 1 else 0
        when (tone) {
            BtnTone.PRIMARY -> {
                background = roundedBg(
                    if (enabled) Color.rgb(21, 128, 61) else Color.rgb(165, 198, 178),
                    radiusDp = if (compact) 9 else 12,
                )
                setTextColor(Color.WHITE)
            }
            BtnTone.ACCENT -> {
                background = roundedBg(
                    if (enabled) Color.rgb(239, 246, 255) else Color.rgb(241, 245, 249),
                    if (enabled) Color.rgb(147, 197, 253) else Color.rgb(203, 213, 225),
                    radiusDp = if (compact) 9 else 12,
                )
                setTextColor(if (enabled) Color.rgb(29, 78, 216) else Color.rgb(148, 163, 184))
            }
            BtnTone.DANGER -> {
                background = roundedBg(
                    if (enabled) Color.rgb(254, 242, 242) else Color.rgb(248, 250, 252),
                    if (enabled) Color.rgb(252, 165, 165) else Color.rgb(226, 232, 240),
                    radiusDp = if (compact) 9 else 12,
                )
                setTextColor(if (enabled) Color.rgb(185, 28, 28) else Color.rgb(148, 163, 184))
            }
            BtnTone.SECONDARY -> {
                background = roundedBg(
                    if (enabled) Color.WHITE else Color.rgb(241, 245, 249),
                    Color.rgb(203, 213, 225),
                    radiusDp = if (compact) 9 else 12,
                )
                setTextColor(if (alphaFactor == 1) Color.rgb(30, 41, 59) else Color.rgb(148, 163, 184))
            }
        }
        setOnClickListener { if (isEnabled) action() }
    }

    private fun makeCard(fillColor: Int = Color.WHITE, strokeColor: Int = Color.rgb(222, 229, 237)): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(fillColor, strokeColor, radiusDp = 14)
            setPadding(dp(16), dp(14), dp(16), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { setMargins(0, dp(6), 0, dp(6)) }
        }

    private fun makeBadge(textValue: String, bgColor: Int, textColor: Int): TextView =
        TextView(this).apply {
            text = textValue
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(textColor)
            background = roundedBg(bgColor, radiusDp = 20)
            setPadding(dp(10), dp(4), dp(10), dp(4))
        }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { handler.post { sync() } }
        override fun onLost(network: Network) {
            handler.post {
                if (store.isRevoked()) return@post
                connectionState = "disconnected"
                connectionDetail = "Sin conexión Wi-Fi con la central"
                paintStatusBanner()
            }
        }
    }

    private val syncTick = object : Runnable {
        override fun run() {
            sync()
            handler.postDelayed(this, 5000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        actionBar?.hide()
        store = Store(applicationContext); api = LocalApi(applicationContext, store)
        val job = JobInfo.Builder(201, ComponentName(this, SyncService::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(15 * 60 * 1000L)
            .setPersisted(true)
            .build()
        getSystemService(JobScheduler::class.java).schedule(job)
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(
            NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
            networkCallback,
        )
        when {
            store.isRevoked() -> revokedScreen()
            store.token() == null -> setup()
            else -> home()
        }
    }

    override fun onResume() {
        super.onResume()
        handler.removeCallbacks(syncTick)
        if (store.isRevoked()) {
            revokedScreen()
        } else {
            sync()
            handler.postDelayed(syncTick, 5000)
        }
    }

    override fun onStop() {
        super.onStop()
        handler.removeCallbacks(syncTick)
        if (store.token() != null) thread { try { api.ping("offline", "App en segundo plano") } catch (_: Exception) {} }
    }

    private fun activityLabel(): String = when (screen) {
        "home" -> "En pantalla principal"
        "tables" -> "Viendo mesas"
        "compose", "product" -> "Armando pedido (${table?.optString("name") ?: "Mesa"})"
        "queue" -> "Viendo pedidos del teléfono"
        else -> "En línea"
    }

    private fun paintStatusBanner() {
        val banner = statusView ?: return
        if (screen in listOf("setup", "pair")) {
            banner.visibility = View.GONE
            return
        }
        banner.visibility = View.VISIBLE
        when (connectionState) {
            "connected" -> {
                banner.text = "● Conectado con la central"
                banner.background = roundedBg(Color.rgb(220, 252, 231), Color.rgb(134, 239, 172), radiusDp = 10)
                banner.setTextColor(Color.rgb(22, 101, 52))
            }
            "revoked" -> {
                banner.text = "✖ TELÉFONO REVOCADO: $connectionDetail"
                banner.background = roundedBg(Color.rgb(254, 226, 226), Color.rgb(252, 165, 165), radiusDp = 10)
                banner.setTextColor(Color.rgb(153, 27, 27))
            }
            "disconnected" -> {
                banner.text = "▲ DESCONECTADO: $connectionDetail"
                banner.background = roundedBg(Color.rgb(255, 237, 213), Color.rgb(253, 186, 116), radiusDp = 10)
                banner.setTextColor(Color.rgb(154, 52, 18))
            }
            else -> {
                banner.text = "Comprobando conexión con la central…"
                banner.background = roundedBg(Color.rgb(241, 245, 249), Color.rgb(203, 213, 225), radiusDp = 10)
                banner.setTextColor(Color.rgb(71, 85, 105))
            }
        }
    }

    private fun handleAuthOrConnectionError(e: Exception): Boolean {
        if (e is ApiFailure && (e.status == 401 || e.code == "DEVICE_NOT_AUTHORIZED")) {
            store.clearToken(true)
            cart.clear()
            currentOrderRequestId = null
            connectionState = "revoked"
            connectionDetail = e.message ?: "Este teléfono fue revocado o su mesero está inactivo"
            runOnUiThread { revokedScreen(connectionDetail) }
            return true
        }
        connectionState = "disconnected"
        connectionDetail = e.message ?: "Pérdida de conexión con la central"
        runOnUiThread { paintStatusBanner() }
        return false
    }

    private fun waiterAvatarRes(name: String): Int? {
        val norm = name.trim().lowercase(Locale.ROOT)
        return when {
            norm == "francisco" || norm.startsWith("francisco ") -> R.drawable.avatar_francisco
            norm == "jorge" || norm.startsWith("jorge ") -> R.drawable.avatar_jorge
            else -> null
        }
    }

    private fun makeWaiterAvatar(name: String, sizeDp: Int = 52): View {
        val resId = waiterAvatarRes(name)
        if (resId != null) {
            return ImageView(this).apply {
                setImageResource(resId)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "Foto de perfil de $name"
                layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
            }
        }
        val initial = name.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "M" }
        return TextView(this).apply {
            text = initial
            textSize = (sizeDp * 0.4f)
            gravity = Gravity.CENTER
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.rgb(185, 28, 28))
            }
            layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
        }
    }

    private fun layout(
        title: String,
        subtitle: String = "",
        backLabel: String? = null,
        onBack: (() -> Unit)? = null,
        rightActionLabel: String? = null,
        onRightAction: (() -> Unit)? = null,
        rightView: View? = null,
    ) {
        val outer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(241, 245, 249))
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        }

        // Barra superior moderna
        val topHeader = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(dp(16), dp(14), dp(16), dp(12))
            elevation = dp(2).toFloat()
        }

        statusView = TextView(this).apply {
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(12), dp(7), dp(12), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { setMargins(0, 0, 0, dp(10)) }
            topHeader.addView(this)
        }
        paintStatusBanner()

        val titleBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        if (backLabel != null && onBack != null) {
            titleBar.addView(
                makeButton("← $backLabel", BtnTone.SECONDARY, compact = true) { onBack() }.apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ).apply { setMargins(0, 0, dp(10), 0) }
                },
            )
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleCol.addView(
            TextView(this).apply {
                text = title
                textSize = 21f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.rgb(15, 23, 42))
            },
        )
        if (subtitle.isNotEmpty()) {
            titleCol.addView(
                TextView(this).apply {
                    text = subtitle
                    textSize = 13f
                    setTextColor(Color.rgb(100, 116, 139))
                    setPadding(0, dp(2), 0, 0)
                },
            )
        }
        titleBar.addView(titleCol)
        if (rightView != null) {
            titleBar.addView(
                rightView.apply {
                    val size = layoutParams?.width ?: LinearLayout.LayoutParams.WRAP_CONTENT
                    val height = layoutParams?.height ?: LinearLayout.LayoutParams.WRAP_CONTENT
                    layoutParams = LinearLayout.LayoutParams(size, height).apply {
                        setMargins(dp(10), 0, 0, 0)
                    }
                },
            )
        }
        if (rightActionLabel != null && onRightAction != null) {
            titleBar.addView(
                makeButton(rightActionLabel, BtnTone.SECONDARY, compact = true) { onRightAction() }.apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ).apply { setMargins(dp(8), 0, 0, 0) }
                },
            )
        }
        topHeader.addView(titleBar)
        outer.addView(topHeader)

        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(20))
        }
        scroll.addView(root)
        outer.addView(scroll)

        bottomBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(dp(16), dp(10), dp(16), dp(14))
            elevation = dp(8).toFloat()
            visibility = View.GONE
        }
        outer.addView(bottomBar)

        setContentView(outer)
    }

    private fun text(value: String, size: Float = 15.5f, parent: ViewGroup = root): TextView =
        TextView(this).apply {
            text = value
            textSize = size
            setTextColor(Color.rgb(30, 41, 59))
            setPadding(0, dp(5), 0, dp(5))
            parent.addView(this)
        }

    private fun button(
        label: String,
        tone: BtnTone = BtnTone.SECONDARY,
        parent: ViewGroup = root,
        action: () -> Unit,
    ): Button = makeButton(label, tone, action = action).apply {
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { setMargins(0, dp(5), 0, dp(5)) }
        parent.addView(this)
    }

    private fun input(
        hint: String,
        value: String = "",
        numeric: Boolean = false,
        secret: Boolean = false,
        parent: ViewGroup = root,
    ): EditText = EditText(this).apply {
        this.hint = hint
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        setText(value)
        textSize = 15.5f
        setTextColor(Color.rgb(15, 23, 42))
        setHintTextColor(Color.rgb(148, 163, 184))
        background = roundedBg(Color.WHITE, Color.rgb(203, 213, 225), radiusDp = 10)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        if (numeric) inputType = InputType.TYPE_CLASS_NUMBER or if (secret) InputType.TYPE_NUMBER_VARIATION_PASSWORD else 0
        setSingleLine(true)
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { setMargins(0, dp(5), 0, dp(5)) }
        parent.addView(this)
    }

    private fun spin(values: List<String>, parent: ViewGroup = root): Spinner = Spinner(this).apply {
        adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, values)
        background = roundedBg(Color.WHITE, Color.rgb(203, 213, 225), radiusDp = 10)
        setPadding(dp(8), dp(6), dp(8), dp(6))
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { setMargins(0, dp(5), 0, dp(5)) }
        parent.addView(this)
    }

    private fun notice(message: String) {
        AlertDialog.Builder(this).setMessage(message).setPositiveButton("Aceptar", null).show()
    }

    private fun task(block: () -> Unit) {
        thread {
            try {
                block()
            } catch (e: Exception) {
                runOnUiThread { notice(e.message ?: "No fue posible conectar con la central") }
            }
        }
    }

    private fun revokedScreen(reason: String = "Este teléfono fue revocado o su mesero fue desactivado en la central.") {
        connectionState = "revoked"
        connectionDetail = reason
        screen = "revoked"
        layout("Acceso revocado", "Este teléfono ya no tiene autorización para operar.")
        val card = makeCard(Color.rgb(254, 242, 242), Color.rgb(252, 165, 165))
        text("Motivo: $reason", 15.5f, card).apply {
            setTextColor(Color.rgb(153, 27, 27))
            setTypeface(typeface, Typeface.BOLD)
        }
        text("Solicita en Caja que vuelvan a vincular este teléfono o que reactiven tu usuario.", 14.5f, card)
        root.addView(card)
        val pending = store.queued().count { it.getString("state") != "received" }
        if (store.queued().isNotEmpty()) {
            button("Ver pedidos guardados ($pending pendientes)", BtnTone.SECONDARY) { queue() }
        }
        button("Vincular teléfono nuevamente", BtnTone.PRIMARY) { setup() }
    }

    private fun setup() {
        screen = "setup"
        layout(
            "Conectar con la central",
            "En Caja, abre Caja y cierre → Conectar teléfono.",
            backLabel = if (store.token() != null) "Inicio" else null,
            onBack = if (store.token() != null) ({ home() }) else null,
        )
        val card = makeCard()
        text("Apunta la cámara al código QR de la pantalla de Caja para configurar el teléfono automáticamente.", 15f, card)
        button("📷 Escanear código QR", BtnTone.PRIMARY, card) {
            IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                .setPrompt("Apunta al QR que aparece en la caja")
                .setBeepEnabled(false).setOrientationLocked(false).initiateScan()
        }
        button("Ingresar dirección manualmente", BtnTone.SECONDARY, card) { manualSetup() }
        root.addView(card)
    }

    private fun manualSetup() {
        screen = "setup"
        layout(
            "Conexión manual",
            "Usa el Wi-Fi local del restaurante.",
            backLabel = "Volver",
            onBack = { setup() },
        )
        val card = makeCard()
        text("Dirección IP del PC de Caja", 14f, card).setTypeface(null, Typeface.BOLD)
        val ip = input("Ej.: 192.168.1.81", store.prefs.getString("ip", "") ?: "", parent = card)
        text("Puerto TLS", 14f, card).setTypeface(null, Typeface.BOLD)
        val port = input("3443", store.prefs.getInt("port", 3443).toString(), true, parent = card)
        text("Huella SHA-256 de la central", 14f, card).setTypeface(null, Typeface.BOLD)
        val fingerprint = input("Huella de 64 caracteres", store.prefs.getString("fingerprint", "") ?: "", parent = card)
        button("Comprobar y guardar", BtnTone.PRIMARY, card) {
            val p = port.text.toString().toIntOrNull()
            if (p == null || p !in 1..65535) { notice("Indica un puerto válido"); return@button }
            store.prefs.edit().putString("ip", ip.text.toString().trim()).putInt("port", p).putString("fingerprint", fingerprint.text.toString().trim()).commit()
            task {
                if (store.token() != null) {
                    api.request("GET", "/api/me")
                    runOnUiThread { home(); notice("Conexión actualizada") }
                } else {
                    val cashiers = JSONArray(api.request("GET", "/api/mobile/cashiers", authenticate = false))
                    runOnUiThread { pair(cashiers) }
                }
            }
        }
        root.addView(card)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (result == null) { super.onActivityResult(requestCode, resultCode, data); return }
        val content = result.contents ?: return
        try {
            val qr = JSONObject(content)
            val host = qr.getString("host")
            val parts = host.split('.').map { it.toIntOrNull() }
            require(
                qr.getInt("v") == 1 && parts.size == 4 && parts.all { it != null && it in 0..255 } &&
                    (parts[0] == 10 || parts[0] == 192 && parts[1] == 168 || parts[0] == 172 && parts[1]!! in 16..31),
            ) { "El QR no corresponde a una dirección de red local válida" }
            val port = qr.getInt("port"); val fingerprint = qr.getString("sha256").uppercase()
            require(port in 1..65535 && fingerprint.matches(Regex("[0-9A-F]{64}"))) { "El código QR no contiene datos válidos de la central" }
            val oldIp = store.prefs.getString("ip", null); val oldPort = store.prefs.getInt("port", 3443)
            val oldFingerprint = store.prefs.getString("fingerprint", null)
            if (store.token() != null && oldFingerprint?.replace(":", "")?.replace(" ", "")?.uppercase() != fingerprint) {
                throw IllegalArgumentException("La huella no coincide con la central autorizada. Consulta en caja antes de cambiarla.")
            }
            store.prefs.edit().putString("ip", host).putInt("port", port).putString("fingerprint", fingerprint).commit()
            task {
                try {
                    if (store.token() != null) {
                        api.request("GET", "/api/me")
                        runOnUiThread { home(); notice("Conexión actualizada") }
                    } else {
                        val users = JSONArray(api.request("GET", "/api/mobile/cashiers", authenticate = false))
                        runOnUiThread { pair(users) }
                    }
                } catch (e: Exception) {
                    store.prefs.edit().putString("ip", oldIp).putInt("port", oldPort).putString("fingerprint", oldFingerprint).commit()
                    throw e
                }
            }
        } catch (e: Exception) { notice(e.message ?: "El código QR no es válido") }
    }

    private fun pair(cashiers: JSONArray) {
        screen = "pair"
        layout("Autorizar este teléfono", "El cajero debe ingresar su PIN una sola vez.", backLabel = "Volver", onBack = { setup() })
        val users = (0 until cashiers.length()).map { cashiers.getJSONObject(it) }
        if (users.isEmpty()) { text("No hay cajeros activos."); return }
        val card = makeCard()
        text("Cajero que autoriza", 14f, card).setTypeface(null, Typeface.BOLD)
        val cashier = spin(users.map { it.getString("name") }, card)
        text("PIN del cajero", 14f, card).setTypeface(null, Typeface.BOLD)
        val pin = input("PIN de 4 a 8 dígitos", numeric = true, secret = true, parent = card)

        text("Selecciona el mesero de este teléfono", 14f, card).apply {
            setTypeface(null, Typeface.BOLD)
            setPadding(0, dp(8), 0, dp(6))
        }

        var selectedChoice = "Francisco"
        val selectorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { setMargins(0, 0, 0, dp(8)) }
        }
        val customBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        text("Nombre del nuevo mesero", 13.5f, customBox).setTypeface(null, Typeface.BOLD)
        val customNameInput = input("Escribe el nombre a mano…", parent = customBox)

        fun rebuildSelector() {
            selectorRow.removeAllViews()
            val options = listOf(
                Triple("Francisco", "Francisco", true),
                Triple("Jorge", "Jorge", true),
                Triple("CUSTOM", "Agregar", false),
            )
            options.forEachIndexed { idx, (key, label, hasAvatar) ->
                val isSelected = selectedChoice == key
                val optCard = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER_HORIZONTAL
                    background = roundedBg(
                        if (isSelected) Color.rgb(239, 246, 255) else Color.rgb(248, 250, 252),
                        if (isSelected) Color.rgb(37, 99, 235) else Color.rgb(203, 213, 225),
                        radiusDp = 12,
                        strokeWidthDp = if (isSelected) 2 else 1,
                    )
                    setPadding(dp(8), dp(12), dp(8), dp(10))
                    isClickable = true
                    isFocusable = true
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                        val left = if (idx == 0) 0 else 4
                        val right = if (idx == options.lastIndex) 0 else 4
                        setMargins(dp(left), 0, dp(right), 0)
                    }
                    setOnClickListener {
                        selectedChoice = key
                        customBox.visibility = if (key == "CUSTOM") View.VISIBLE else View.GONE
                        if (key == "CUSTOM") customNameInput.requestFocus()
                        rebuildSelector()
                    }
                }
                if (hasAvatar) {
                    optCard.addView(makeWaiterAvatar(label, 52))
                } else {
                    optCard.addView(
                        TextView(this).apply {
                            text = "＋"
                            textSize = 24f
                            gravity = Gravity.CENTER
                            setTypeface(typeface, Typeface.BOLD)
                            setTextColor(if (isSelected) Color.rgb(37, 99, 235) else Color.rgb(71, 85, 105))
                            background = GradientDrawable().apply {
                                shape = GradientDrawable.OVAL
                                setColor(if (isSelected) Color.rgb(219, 234, 254) else Color.rgb(226, 232, 240))
                            }
                            layoutParams = LinearLayout.LayoutParams(dp(52), dp(52))
                        },
                    )
                }
                optCard.addView(
                    TextView(this).apply {
                        text = if (isSelected) "✔ $label" else label
                        textSize = 14f
                        gravity = Gravity.CENTER
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(if (isSelected) Color.rgb(29, 78, 216) else Color.rgb(15, 23, 42))
                        setPadding(0, dp(6), 0, 0)
                    },
                )
                selectorRow.addView(optCard)
            }
        }

        rebuildSelector()
        card.addView(selectorRow)
        card.addView(customBox)

        button("✔ Autorizar teléfono", BtnTone.PRIMARY, card) {
            getSystemService(AutofillManager::class.java).cancel()
            val identity = if (selectedChoice == "CUSTOM") customNameInput.text.toString().trim() else selectedChoice
            val cashierPin = pin.text.toString(); pin.text.clear()
            if (identity.isEmpty() || cashierPin.isEmpty()) { notice("Indica el nombre del mesero y el PIN del cajero"); return@button }
            val cashierId = users[cashier.selectedItemPosition].getInt("id")
            task {
                val result = JSONObject(api.request("POST", "/api/mobile/pair", JSONObject().put("cashierId", cashierId).put("pin", cashierPin).put("name", identity), false))
                store.saveToken(result.getString("token")); store.prefs.edit().putString("name", result.getJSONObject("waiter").getString("name")).commit()
                connectionState = "connected"
                connectionDetail = "Conectado con la central"
                runOnUiThread { home(); sync() }
            }
        }
        root.addView(card)
    }

    private fun sync() {
        if (store.token() == null || busySync) return
        busySync = true
        thread {
            try {
                api.ping("online", activityLabel())
                connectionState = "connected"
                connectionDetail = "Conectado con la central"
                runOnUiThread { paintStatusBanner() }
                try {
                    val previousCatalog = store.prefs.getString("catalog", "") ?: ""
                    val catalog = api.request("GET", "/api/catalog")
                    store.prefs.edit().putString("catalog", catalog).commit()
                    if (previousCatalog != catalog && screen == "compose" && !sendingOrder) {
                        runOnUiThread {
                            if (screen == "compose" && !sendingOrder) compose()
                        }
                    }
                } catch (e: Exception) {
                    if (handleAuthOrConnectionError(e)) return@thread
                }
                synchronized(SyncService.syncLock) { api.sync() }
            } catch (e: Exception) {
                handleAuthOrConnectionError(e)
            } finally {
                busySync = false
                if (screen == "queue") runOnUiThread { queue() }
            }
        }
    }

    private fun home() {
        if (store.isRevoked()) { revokedScreen(); return }
        screen = "home"
        val waiterName = store.prefs.getString("name", "Mesero") ?: "Mesero"
        layout(
            "Hola, $waiterName",
            "Toma de pedidos en red local",
            rightView = makeWaiterAvatar(waiterName, 54),
        )

        val mainCard = makeCard()
        text("Selecciona una mesa para ver su cuenta actual o enviar nuevos platos a cocina y bar.", 14.5f, mainCard)
            .setTextColor(Color.rgb(71, 85, 105))
        button("🍽️  Ver mesas y tomar pedido", BtnTone.PRIMARY, mainCard) { loadTables() }
        root.addView(mainCard)

        val pending = store.queued().count { it.getString("state") != "received" }
        val queueCard = makeCard(
            if (pending > 0) Color.rgb(255, 251, 235) else Color.WHITE,
            if (pending > 0) Color.rgb(252, 211, 77) else Color.rgb(222, 229, 237),
        )
        val qHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        TextView(this).apply {
            text = "Historial de envíos del teléfono"
            textSize = 16f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.rgb(15, 23, 42))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            qHeader.addView(this)
        }
        if (pending > 0) {
            qHeader.addView(makeBadge("$pending pendiente(s)", Color.rgb(254, 243, 199), Color.rgb(146, 64, 14)))
        } else {
            qHeader.addView(makeBadge("Al día", Color.rgb(220, 252, 231), Color.rgb(22, 101, 52)))
        }
        queueCard.addView(qHeader)
        button("📋  Abrir pedidos del teléfono", if (pending > 0) BtnTone.ACCENT else BtnTone.SECONDARY, queueCard) { queue() }
        root.addView(queueCard)

        val toolsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { setMargins(0, dp(6), 0, 0) }
        }
        toolsRow.addView(
            makeButton("🔄 Sincronizar", BtnTone.SECONDARY) {
                sync()
                Toast.makeText(this, "Comprobando conexión y pedidos", Toast.LENGTH_SHORT).show()
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(0, 0, dp(6), 0)
                }
            },
        )
        toolsRow.addView(
            makeButton("⚙️ Conexión", BtnTone.SECONDARY) { setup() }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(dp(6), 0, 0, 0)
                }
            },
        )
        root.addView(toolsRow)
    }

    private fun loadTables() {
        if (store.isRevoked()) { revokedScreen(); return }
        task {
            try {
                val tables = api.request("GET", "/api/tables"); val catalog = api.request("GET", "/api/catalog")
                store.prefs.edit().putString("tables", tables).putString("catalog", catalog).commit()
                connectionState = "connected"
                connectionDetail = "Conectado con la central"
                runOnUiThread { tables() }
            } catch (e: Exception) {
                if (handleAuthOrConnectionError(e)) return@task
                if (!store.prefs.contains("tables") || !store.prefs.contains("catalog")) throw e
                runOnUiThread {
                    Toast.makeText(this, "Sin conexión con la central. Mostrando últimos datos guardados.", Toast.LENGTH_LONG).show()
                    tables()
                }
            }
        }
    }

    private fun tables() {
        screen = "tables"
        val tablesArr = JSONArray(store.prefs.getString("tables", "[]"))
        val totalTables = tablesArr.length()
        val occupiedCount = (0 until totalTables).count { !tablesArr.getJSONObject(it).isNull("attention_id") }
        layout(
            "Mesas del salón",
            "${totalTables - occupiedCount} libres · $occupiedCount ocupadas",
            backLabel = "Inicio",
            onBack = { home() },
            rightActionLabel = "🔄 Actualizar",
            onRightAction = { loadTables() },
        )

        val letterTables = mutableListOf<JSONObject>()
        val numberTables = mutableListOf<JSONObject>()
        for (i in 0 until totalTables) {
            val item = tablesArr.getJSONObject(i)
            val name = item.optString("name", "")
            if (name == "Mesa A" || name == "Mesa B" || name == "Mesa C") {
                letterTables.add(item)
            } else {
                numberTables.add(item)
            }
        }

        fun buildTableCard(item: JSONObject, leftMarginDp: Int, rightMarginDp: Int, compact: Boolean = false): LinearLayout {
            val occupied = !item.isNull("attention_id")
            val billRequested = occupied && item.optString("attention_status") == "bill_requested"
            return LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = roundedBg(
                    when {
                        billRequested -> Color.rgb(239, 246, 255)
                        occupied -> Color.rgb(255, 251, 235)
                        else -> Color.WHITE
                    },
                    when {
                        billRequested -> Color.rgb(59, 130, 246)
                        occupied -> Color.rgb(245, 158, 11)
                        else -> Color.rgb(134, 239, 172)
                    },
                    radiusDp = 14,
                    strokeWidthDp = 2,
                )
                setPadding(dp(if (compact) 12 else 16), dp(14), dp(if (compact) 12 else 16), dp(14))
                isClickable = true
                isFocusable = true
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(dp(leftMarginDp), dp(6), dp(rightMarginDp), dp(6))
                }
                setOnClickListener { openTable(item, true) }
                addView(
                    TextView(this@MainActivity).apply {
                        text = item.getString("name")
                        textSize = if (compact) 17f else 18.5f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(Color.rgb(15, 23, 42))
                    },
                )
                addView(
                    makeBadge(
                        when {
                            billRequested -> if (compact) "🧾 Cuenta" else "🧾 Cuenta pedida"
                            occupied -> "● Ocupada"
                            else -> "● Libre"
                        },
                        when {
                            billRequested -> Color.rgb(219, 234, 254)
                            occupied -> Color.rgb(254, 243, 199)
                            else -> Color.rgb(220, 252, 231)
                        },
                        when {
                            billRequested -> Color.rgb(29, 78, 216)
                            occupied -> Color.rgb(180, 83, 9)
                            else -> Color.rgb(21, 128, 61)
                        },
                    ).apply {
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT,
                        ).apply { setMargins(0, dp(8), 0, 0) }
                    },
                )
            }
        }

        if (letterTables.isNotEmpty()) {
            val letterRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                )
            }
            letterTables.forEachIndexed { idx, item ->
                val left = if (idx == 0) 0 else 4
                val right = if (idx == letterTables.lastIndex) 0 else 4
                letterRow.addView(buildTableCard(item, left, right, compact = true))
            }
            root.addView(letterRow)
        }

        var currentRow: LinearLayout? = null
        for (i in numberTables.indices) {
            if (i % 2 == 0) {
                currentRow = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    )
                }
                root.addView(currentRow)
            }
            val item = numberTables[i]
            val left = if (i % 2 == 0) 0 else 6
            val right = if (i % 2 == 0) 6 else 0
            currentRow?.addView(buildTableCard(item, left, right, compact = false))
        }
        if (numberTables.size % 2 == 1) {
            currentRow?.addView(
                View(this).apply {
                    layoutParams = LinearLayout.LayoutParams(0, 1, 1f).apply { setMargins(dp(6), dp(6), 0, dp(6)) }
                },
            )
        }
    }

    private fun openTable(item: JSONObject, clearCart: Boolean) {
        if (store.isRevoked()) { revokedScreen(); return }
        table = item
        if (clearCart) {
            cart.clear()
            currentOrderRequestId = null
        }
        val attentionId = if (item.isNull("attention_id")) null else item.getInt("attention_id")
        if (attentionId == null) currentAttention = null
        task {
            try {
                val catalog = api.request("GET", "/api/catalog")
                store.prefs.edit().putString("catalog", catalog).commit()
                if (attentionId != null) {
                    val raw = api.request("GET", "/api/attentions/$attentionId")
                    store.prefs.edit().putString("attention_$attentionId", raw).commit()
                    currentAttention = JSONObject(raw)
                }
                connectionState = "connected"
                connectionDetail = "Conectado con la central"
            } catch (e: Exception) {
                if (handleAuthOrConnectionError(e)) return@task
                if (attentionId != null) {
                    val cached = store.prefs.getString("attention_$attentionId", null)
                    currentAttention = if (cached != null) JSONObject(cached) else null
                }
            }
            runOnUiThread { compose() }
        }
    }

    private fun confirmLeaveTable() {
        if (cart.isNotEmpty()) {
            AlertDialog.Builder(this)
                .setMessage("¿Descartar el pedido que estás armando?")
                .setPositiveButton("Descartar") { _, _ ->
                    cart.clear()
                    currentOrderRequestId = null
                    tables()
                }
                .setNegativeButton("Seguir", null)
                .show()
        } else {
            tables()
        }
    }

    private fun requestPreBillFromPhone(attentionId: Int, targetTable: JSONObject) {
        if (store.isRevoked()) { revokedScreen(); return }
        task {
            try {
                val res = JSONObject(api.request("POST", "/api/attentions/$attentionId/prebill", JSONObject()))
                val tablesRaw = api.request("GET", "/api/tables")
                val attRaw = api.request("GET", "/api/attentions/$attentionId")
                store.prefs.edit().putString("tables", tablesRaw).putString("attention_$attentionId", attRaw).commit()
                currentAttention = JSONObject(attRaw)
                targetTable.put("attention_status", "bill_requested")
                val totalWithoutTip = res.optInt("totalWithoutTip", 0)
                val suggestedTip = res.optInt("suggestedTip", 0)
                val totalWithTip = res.optInt("totalWithTip", 0)
                runOnUiThread {
                    compose()
                    AlertDialog.Builder(this)
                        .setTitle("🧾 Pre-cuenta enviada a Caja")
                        .setMessage(
                            "El ticket de Emma Restaurant para ${targetTable.getString("name")} se está imprimiendo en la impresora de Caja.\n\n" +
                                "Total sin propina: ${pesos(totalWithoutTip)}\n" +
                                "Propina sugerida: ${pesos(suggestedTip)}\n" +
                                "Total con propina: ${pesos(totalWithTip)}",
                        )
                        .setPositiveButton("Entendido", null)
                        .show()
                }
            } catch (e: Exception) {
                if (handleAuthOrConnectionError(e)) return@task
                throw e
            }
        }
    }

    private fun compose() {
        screen = "compose"; val target = table ?: return home()
        val occupied = !target.isNull("attention_id")
        layout(
            target.getString("name"),
            if (occupied) "Mesa ocupada · Historial y nuevo pedido" else "Mesa libre · Nuevo pedido",
            backLabel = "Mesas",
            onBack = { confirmLeaveTable() },
            rightActionLabel = if (occupied) "🔄 Refrescar" else null,
            onRightAction = if (occupied) ({ openTable(target, false) }) else null,
        )

        // TARJETA 1: HISTORIAL EN MESA
        val historyCard = makeCard()
        val historyHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(6))
        }
        historyHeader.addView(
            TextView(this).apply {
                text = "Historial de lo pedido en mesa"
                textSize = 16.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.rgb(15, 23, 42))
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            },
        )
        val attention = currentAttention
        val account = attention?.optJSONObject("account")
        if (occupied && account != null) {
            historyHeader.addView(
                makeBadge(
                    "Saldo ${pesos(account.optInt("balance", 0))}",
                    Color.rgb(220, 252, 231),
                    Color.rgb(21, 128, 61),
                ),
            )
        }
        historyCard.addView(historyHeader)

        if (!occupied) {
            text("Mesa libre: aún no hay pedidos registrados.", 14f, historyCard).setTextColor(Color.rgb(100, 116, 139))
        } else if (attention == null) {
            text("Sin conexión para consultar el detalle de la mesa.", 14f, historyCard).setTextColor(Color.rgb(180, 83, 9))
        } else {
            val ordersArr = attention.optJSONArray("orders") ?: JSONArray()
            val orderMeta = mutableMapOf<Int, String>()
            for (i in 0 until ordersArr.length()) {
                val ord = ordersArr.getJSONObject(i)
                val time = try {
                    DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault()).format(Instant.parse(ord.getString("received_at")))
                } catch (_: Exception) { "" }
                val waiter = ord.optString("created_by_name", "")
                orderMeta[ord.getInt("id")] = listOf("Pedido #${ord.getInt("id")}", time, waiter).filter { it.isNotBlank() }.joinToString(" · ")
            }
            val itemsArr = attention.optJSONArray("items") ?: JSONArray()
            if (itemsArr.length() == 0) {
                text("Aún no hay productos registrados en esta mesa.", 14f, historyCard).setTextColor(Color.rgb(100, 116, 139))
            } else {
                data class HistoryGroup(
                    val name: String,
                    val voided: Boolean,
                    val pendingPrice: Boolean,
                    val unitAmount: Int,
                    val prepDetails: String,
                    var count: Int = 0,
                    val orders: LinkedHashSet<String> = LinkedHashSet(),
                )
                val groups = LinkedHashMap<String, HistoryGroup>()
                for (i in 0 until itemsArr.length()) {
                    val unit = itemsArr.getJSONObject(i)
                    val voided = unit.optString("status") == "voided"
                    val pendingPrice = !voided && unit.isNull("price")
                    val unitAmount = if (voided) unit.optInt("voided_amount", 0) else unit.optInt("unit_total", 0)
                    val sidesArr = unit.optJSONArray("sides") ?: JSONArray()
                    val sidesText = (0 until sidesArr.length()).joinToString(" + ") { sidesArr.getString(it) }
                    val extrasArr = unit.optJSONArray("extras") ?: JSONArray()
                    val extrasText = (0 until extrasArr.length()).map { extrasArr.getJSONObject(it) }
                        .filter { it.optString("status") == "active" }
                        .joinToString(", ") { "+ ${it.getString("description")}" }
                    val prepDetails = listOf(
                        if (unit.optString("destination") == "takeaway") "Para llevar" else "",
                        if (!unit.isNull("starter") && unit.optString("starter").isNotBlank()) "Entrada: ${unit.optString("starter")}" else "",
                        if (unit.optInt("consome", 0) == 1 && unit.optString("kind") != "consome") "Consomé" else "",
                        if (!unit.isNull("spicy") && unit.optString("spicy").isNotBlank()) "Picante: ${unit.optString("spicy")}" else "",
                        if (!unit.isNull("cooking_level") && unit.optString("cooking_level").isNotBlank()) "Cocción: ${unit.optString("cooking_level")}" else "",
                        sidesText,
                        if (!unit.isNull("notes") && unit.optString("notes").isNotBlank()) "Obs: ${unit.optString("notes")}" else "",
                        extrasText,
                    ).filter { it.isNotBlank() }.joinToString(" · ")
                    val key = "${unit.getString("name")}|$voided|$pendingPrice|$unitAmount|$prepDetails"
                    val group = groups.getOrPut(key) { HistoryGroup(unit.getString("name"), voided, pendingPrice, unitAmount, prepDetails) }
                    group.count++
                    orderMeta[unit.optInt("order_id")]?.takeIf { it.isNotBlank() }?.let { group.orders.add(it) }
                }
                for (group in groups.values) {
                    val totalAmount = group.unitAmount * group.count
                    val priceText = when {
                        group.voided -> "ANULADO (${pesos(totalAmount)})"
                        group.pendingPrice -> "Sin precio"
                        else -> pesos(totalAmount)
                    }
                    val itemBox = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        setPadding(0, dp(5), 0, dp(5))
                    }
                    val topRow = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                    }
                    topRow.addView(
                        TextView(this).apply {
                            text = "${group.count}x ${group.name}"
                            textSize = 15f
                            setTypeface(typeface, Typeface.BOLD)
                            setTextColor(if (group.voided) Color.rgb(153, 27, 27) else Color.rgb(15, 23, 42))
                            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                        },
                    )
                    topRow.addView(
                        TextView(this).apply {
                            text = priceText
                            textSize = 14.5f
                            setTypeface(typeface, Typeface.BOLD)
                            setTextColor(if (group.voided) Color.rgb(153, 27, 27) else Color.rgb(51, 65, 85))
                        },
                    )
                    itemBox.addView(topRow)
                    val details = listOf(group.prepDetails, group.orders.joinToString(" / ")).filter { it.isNotBlank() }.joinToString(" · ")
                    if (details.isNotBlank()) {
                        itemBox.addView(
                            TextView(this).apply {
                                text = details
                                textSize = 13f
                                setTextColor(Color.rgb(100, 116, 139))
                            },
                        )
                    }
                    historyCard.addView(itemBox)
                }
                if (account != null) {
                    val divider = View(this).apply {
                        setBackgroundColor(Color.rgb(226, 232, 240))
                        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1)).apply {
                            setMargins(0, dp(8), 0, dp(8))
                        }
                    }
                    historyCard.addView(divider)
                    val charges = account.optInt("charges", 0)
                    val balance = account.optInt("balance", 0)
                    val pendingPrices = account.optInt("pendingPrices", 0)
                    val tipPercent = attention.optInt("tipPercent", 10)
                    val suggestedTip = Math.round(charges * (tipPercent / 100.0)).toInt()
                    text(
                        "Total sin propina: ${pesos(charges)} · Propina ($tipPercent%): ${pesos(suggestedTip)}",
                        14f,
                        historyCard,
                    ).setTextColor(Color.rgb(71, 85, 105))
                    text(
                        "Total con propina: ${pesos(charges + suggestedTip)} · Saldo: ${pesos(balance)}",
                        15f,
                        historyCard,
                    ).setTypeface(null, Typeface.BOLD)

                    val billAlreadyRequested = attention.optString("status") == "bill_requested"
                    if (billAlreadyRequested) {
                        historyCard.addView(
                            makeBadge(
                                "🧾 Pre-cuenta impresa en Caja",
                                Color.rgb(219, 234, 254),
                                Color.rgb(29, 78, 216),
                            ).apply {
                                layoutParams = LinearLayout.LayoutParams(
                                    LinearLayout.LayoutParams.WRAP_CONTENT,
                                    LinearLayout.LayoutParams.WRAP_CONTENT,
                                ).apply { setMargins(0, dp(6), 0, dp(2)) }
                            },
                        )
                    }

                    val attId = attention.getInt("id")
                    button(
                        if (billAlreadyRequested) "🧾  Reimprimir pre-cuenta en Caja" else "🧾  Pedir pre-cuenta (Imprimir en Caja)",
                        if (billAlreadyRequested) BtnTone.SECONDARY else BtnTone.ACCENT,
                        historyCard,
                    ) {
                        if (pendingPrices > 0) {
                            notice("Hay $pendingPrices producto(s) especial(es) sin precio asignado. Pide en Caja que ingresen el precio antes de imprimir la pre-cuenta.")
                            return@button
                        }
                        val confirmAndSend = {
                            AlertDialog.Builder(this)
                                .setTitle("Pedir pre-cuenta · ${target.getString("name")}")
                                .setMessage(
                                    "Se imprimirá de inmediato el comprobante de pre-cuenta de Emma Restaurant en la impresora de Caja.\n\n" +
                                        "Total sin propina: ${pesos(charges)}\n" +
                                        "Propina sugerida ($tipPercent%): ${pesos(suggestedTip)}\n" +
                                        "Total con propina: ${pesos(charges + suggestedTip)}",
                                )
                                .setPositiveButton("🖨️ Imprimir en Caja") { _, _ ->
                                    requestPreBillFromPhone(attId, target)
                                }
                                .setNegativeButton("Cancelar", null)
                                .show()
                        }
                        if (cart.isNotEmpty()) {
                            val draftCount = cart.sumOf { it.optInt("quantity", 1) }
                            AlertDialog.Builder(this)
                                .setTitle("Pedido sin enviar en borrador")
                                .setMessage("Tienes $draftCount producto(s) en el borrador que aún no envías a cocina/bar. ¿Quieres imprimir la pre-cuenta solo con lo que ya está cargado?")
                                .setPositiveButton("Imprimir pre-cuenta igual") { _, _ -> confirmAndSend() }
                                .setNegativeButton("Volver al pedido", null)
                                .show()
                        } else {
                            confirmAndSend()
                        }
                    }
                }
                val csHist = attention.optJSONObject("consomeSummary")
                if (csHist != null && csHist.optInt("excess", 0) > 0) {
                    text(
                        "▲ Exceso de consomés en mesa: ${csHist.optInt("consomes")} consomés para ${csHist.optInt("dishes")} plato(s).",
                        13.5f,
                        historyCard,
                    ).setTextColor(Color.rgb(180, 83, 9))
                }
            }
        }
        root.addView(historyCard)

        // TARJETA 2: TOMA DE PEDIDO
        val orderCard = makeCard()
        TextView(this).apply {
            text = "Agregar al nuevo pedido"
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.rgb(15, 23, 42))
            setPadding(0, 0, 0, dp(8))
            orderCard.addView(this)
        }

        val catalog = JSONObject(store.prefs.getString("catalog", "{}") ?: "{}")
        val products = catalog.optJSONArray("products") ?: JSONArray()
        val allProducts = (0 until products.length()).map { products.getJSONObject(it) }

        fun cartLineStockIssue(line: JSONObject): String? {
            if (!line.has("productId")) return null
            val pid = line.getInt("productId")
            val prod = allProducts.find { it.getInt("id") == pid } ?: return "⛔ Producto ya no disponible — Elimínalo"
            if (prod.optInt("blocked", 0) == 1) return "⛔ BLOQUEADO EN CAJA — Elimínalo para enviar"
            if (!prod.isNull("stock")) {
                val s = prod.getInt("stock")
                if (s <= 0) return "⛔ SE AGOTÓ (stock 0) — Elimínalo para enviar"
                val totalRequested = cart.filter { it.optInt("productId", -1) == pid }.sumOf { it.optInt("quantity", 1) }
                if (totalRequested > s) return "⛔ SOLO QUEDAN $s DISP. (tienes $totalRequested en el pedido)"
            }
            return null
        }

        fun openCategoryDialog(
            title: String,
            filterPredicate: (JSONObject) -> Boolean,
            allowCustom: Boolean = false,
            autoFocusSearch: Boolean = false,
        ) {
            val list = allProducts.filter(filterPredicate)
            if (list.isEmpty() && !allowCustom) {
                notice("No hay productos disponibles en esta categoría.")
                return
            }
            val dialogLayout = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(16), dp(14), dp(16), dp(8))
                setBackgroundColor(Color.rgb(248, 250, 252))
            }
            val searchBox = EditText(this).apply {
                hint = if (autoFocusSearch) "🔍 Ej.: wancaina, cebiche, shaufa, crispi…" else "🔍 Buscar en $title…"
                setSingleLine(true)
                textSize = 15.5f
                setTextColor(Color.rgb(15, 23, 42))
                setHintTextColor(Color.rgb(100, 116, 139))
                background = roundedBg(Color.WHITE, Color.rgb(59, 130, 246), radiusDp = 10, strokeWidthDp = 2)
                setPadding(dp(14), dp(11), dp(14), dp(11))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, 0, 0, dp(10)) }
            }
            dialogLayout.addView(searchBox)

            val listScroll = ScrollView(this).apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    (resources.displayMetrics.heightPixels * 0.58).toInt(),
                )
            }
            val itemsContainer = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
            }
            listScroll.addView(itemsContainer)
            dialogLayout.addView(listScroll)

            lateinit var alert: AlertDialog

            fun renderDialogItems(query: String) {
                itemsContainer.removeAllViews()
                val matched = smartFilterProducts(list, query)
                if (matched.isEmpty()) {
                    TextView(this).apply {
                        text = "No se encontraron coincidencias para «${query.trim()}»."
                        textSize = 14f
                        setTextColor(Color.rgb(100, 116, 139))
                        setPadding(dp(4), dp(10), dp(4), dp(10))
                        itemsContainer.addView(this)
                    }
                }
                for (prod in matched) {
                    val inCart = cart.filter { l -> l.optInt("productId", -1) == prod.getInt("id") }.sumOf { l -> l.optInt("quantity", 1) }
                    val isBlocked = prod.optInt("blocked", 0) == 1
                    val hasStock = !prod.isNull("stock")
                    val stock = if (hasStock) prod.getInt("stock") else -1
                    val rem = if (hasStock) (stock - inCart).coerceAtLeast(0) else -1
                    val unavailable = isBlocked || (hasStock && rem <= 0)
                    val priceLabel = productPriceLabel(prod)
                    val categoryLabel = prod.optString("category", "")

                    val itemCard = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        background = roundedBg(
                            if (unavailable) Color.rgb(241, 245, 249) else Color.WHITE,
                            if (unavailable) Color.rgb(226, 232, 240) else Color.rgb(203, 213, 225),
                            radiusDp = 11,
                        )
                        setPadding(dp(14), dp(12), dp(14), dp(12))
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT,
                        ).apply { setMargins(0, dp(4), 0, dp(4)) }
                        setOnClickListener {
                            when {
                                isBlocked -> notice("«${prod.getString("name")}» está bloqueado en Caja y no se puede seleccionar.")
                                hasStock && stock <= 0 -> notice("«${prod.getString("name")}» está agotado.")
                                hasStock && rem <= 0 -> notice("Ya agregaste todas las unidades disponibles de «${prod.getString("name")}» ($stock).")
                                else -> {
                                    alert.dismiss()
                                    product(prod, catalog)
                                }
                            }
                        }
                    }

                    val leftCol = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                    }
                    leftCol.addView(
                        TextView(this).apply {
                            text = prod.getString("name")
                            textSize = 15.5f
                            setTypeface(typeface, Typeface.BOLD)
                            setTextColor(if (unavailable) Color.rgb(148, 163, 184) else Color.rgb(15, 23, 42))
                        },
                    )
                    leftCol.addView(
                        TextView(this).apply {
                            text = if (categoryLabel.isNotBlank()) "$categoryLabel · $priceLabel" else priceLabel
                            textSize = 13f
                            setTextColor(Color.rgb(100, 116, 139))
                        },
                    )
                    itemCard.addView(leftCol)

                    when {
                        isBlocked -> itemCard.addView(makeBadge("⛔ BLOQUEADO", Color.rgb(254, 226, 226), Color.rgb(153, 27, 27)))
                        hasStock && stock <= 0 -> itemCard.addView(makeBadge("⛔ AGOTADO", Color.rgb(254, 226, 226), Color.rgb(153, 27, 27)))
                        hasStock && rem <= 0 -> itemCard.addView(makeBadge("0 disp.", Color.rgb(254, 243, 199), Color.rgb(180, 83, 9)))
                        hasStock -> itemCard.addView(makeBadge("Quedan $rem", Color.rgb(220, 252, 231), Color.rgb(21, 128, 61)))
                    }
                    itemsContainer.addView(itemCard)
                }
                val qNorm = normalizeSearch(query)
                if (allowCustom && (qNorm.isEmpty() || "otro plato fuera del menu especial".contains(qNorm) || matched.isEmpty())) {
                    itemsContainer.addView(
                        makeButton("➕ Otro plato fuera del menú", BtnTone.ACCENT) {
                            alert.dismiss()
                            customDish()
                        }.apply {
                            layoutParams = LinearLayout.LayoutParams(
                                LinearLayout.LayoutParams.MATCH_PARENT,
                                LinearLayout.LayoutParams.WRAP_CONTENT,
                            ).apply { setMargins(0, dp(6), 0, dp(4)) }
                        },
                    )
                }
            }

            searchBox.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    renderDialogItems(s?.toString() ?: "")
                }
                override fun afterTextChanged(s: Editable?) = Unit
            })

            alert = AlertDialog.Builder(this)
                .setTitle(title)
                .setView(dialogLayout)
                .setNegativeButton("Cerrar", null)
                .create()
            renderDialogItems("")
            alert.show()
            if (autoFocusSearch) {
                searchBox.requestFocus()
                alert.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
            }
        }

        // Botón superior de búsqueda inteligente directa en todo el menú
        orderCard.addView(
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = roundedBg(Color.rgb(239, 246, 255), Color.rgb(147, 197, 253), radiusDp = 11, strokeWidthDp = 2)
                setPadding(dp(14), dp(12), dp(14), dp(12))
                isClickable = !sendingOrder
                isFocusable = !sendingOrder
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, 0, 0, dp(10)) }
                if (!sendingOrder) {
                    setOnClickListener {
                        openCategoryDialog(
                            "🔍 Búsqueda inteligente de platos y bebidas",
                            { true },
                            allowCustom = true,
                            autoFocusSearch = true,
                        )
                    }
                }
                addView(
                    TextView(this@MainActivity).apply {
                        text = "🔍 Buscar plato o bebida…"
                        textSize = 15.5f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(Color.rgb(29, 78, 216))
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                    },
                )
                addView(
                    makeBadge("Inteligente", Color.rgb(219, 234, 254), Color.rgb(30, 64, 175)),
                )
            },
        )

        // Grilla 2x2 de categorías rápidas
        val rowCat1 = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        rowCat1.addView(
            makeButton("🍲 + Colación", BtnTone.ACCENT, enabled = !sendingOrder) {
                openCategoryDialog("Colaciones", { it.getString("kind") == "colacion" })
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(0, 0, dp(5), dp(8))
                }
            },
        )
        rowCat1.addView(
            makeButton("🥩 + Criollos / Carta", BtnTone.ACCENT, enabled = !sendingOrder) {
                openCategoryDialog("Platos Criollos y Agregados", {
                    it.getString("kind") in setOf("carta", "otro") && it.optString("category") != "Platos Marinos"
                }, allowCustom = true)
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(dp(5), 0, 0, dp(8))
                }
            },
        )
        orderCard.addView(rowCat1)

        val rowCat2 = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        rowCat2.addView(
            makeButton("🐟 + Platos Marinos", BtnTone.ACCENT, enabled = !sendingOrder) {
                openCategoryDialog("Platos Marinos", { it.optString("category") == "Platos Marinos" })
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(0, 0, dp(5), dp(8))
                }
            },
        )
        rowCat2.addView(
            makeButton("🥤 + Bebestibles", BtnTone.ACCENT, enabled = !sendingOrder) {
                openCategoryDialog("Bebestibles y Bar", { it.getString("kind") in setOf("bebida", "bebestible_especial") })
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(dp(5), 0, 0, dp(8))
                }
            },
        )
        orderCard.addView(rowCat2)

        orderCard.addView(
            makeButton("🍵 + Agregar consomé de cortesía", BtnTone.SECONDARY, enabled = !sendingOrder) {
                val existingConsome = cart.find { it.optBoolean("consomeOnly") }
                if (existingConsome != null) {
                    val q = existingConsome.optInt("quantity", 1)
                    if (q < 99) existingConsome.put("quantity", q + 1)
                } else {
                    cart.add(
                        JSONObject()
                            .put("consomeOnly", true)
                            .put("quantity", 1)
                            .put("destination", "dine_in")
                            .put("displayName", "Consomé de cortesía")
                            .put("displayKind", "consome")
                            .put("displaySubtotal", 0L)
                            .put("displayPending", false)
                            .put("displayDetails", "Cortesía en mesa"),
                    )
                }
                currentOrderRequestId = null
                compose()
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, 0, 0, dp(10)) }
            },
        )

        if (cart.isEmpty()) {
            text("Todavía no has agregado productos nuevos a este envío.", 14f, orderCard)
                .setTextColor(Color.rgb(100, 116, 139))
        }

        var hasAnyStockIssue = false
        cart.forEachIndexed { index, line ->
            val qty = line.optInt("quantity", 1)
            val isConsomeOnly = line.optBoolean("consomeOnly")
            val destLabel = if (line.optString("destination") == "takeaway") " · Para llevar" else ""
            val details = line.optString("displayDetails")
            val stockIssue = cartLineStockIssue(line)
            if (stockIssue != null) hasAnyStockIssue = true

            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(10), dp(8), dp(10))
                background = roundedBg(
                    if (stockIssue != null) Color.rgb(254, 226, 226) else Color.rgb(248, 250, 252),
                    if (stockIssue != null) Color.rgb(248, 113, 113) else Color.rgb(226, 232, 240),
                    radiusDp = 10,
                )
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, dp(4), 0, dp(4)) }
            }
            val infoText = TextView(this).apply {
                val baseText = "${qty}x ${line.optString("displayName")}$destLabel"
                val middleText = if (details.isNotBlank()) "$baseText\n$details" else baseText
                text = if (stockIssue != null) "$middleText\n$stockIssue" else middleText
                textSize = 14.5f
                setTextColor(if (stockIssue != null) Color.rgb(153, 27, 27) else Color.rgb(15, 23, 42))
                if (stockIssue != null) setTypeface(typeface, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(0, 0, dp(6), 0)
                }
            }
            row.addView(infoText)

            if (isConsomeOnly) {
                row.addView(
                    makeButton("−", BtnTone.SECONDARY, compact = true, enabled = qty > 1 && !sendingOrder) {
                        if (qty > 1) {
                            line.put("quantity", qty - 1)
                            currentOrderRequestId = null
                            compose()
                        }
                    }.apply {
                        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                            setMargins(0, 0, dp(4), 0)
                        }
                    },
                )
                row.addView(
                    makeButton("+", BtnTone.SECONDARY, compact = true, enabled = qty < 99 && !sendingOrder) {
                        if (qty < 99) {
                            line.put("quantity", qty + 1)
                            currentOrderRequestId = null
                            compose()
                        }
                    }.apply {
                        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                            setMargins(0, 0, dp(4), 0)
                        }
                    },
                )
            } else {
                row.addView(
                    makeButton("Editar", BtnTone.SECONDARY, compact = true, enabled = !sendingOrder) {
                        val original = if (line.has("productId")) {
                            allProducts.find { it.getInt("id") == line.getInt("productId") }
                        } else {
                            JSONObject().put("name", line.getString("customName")).put("kind", "otro").put("sides_changeable", 1)
                        }
                        if (original == null) notice("Este producto ya no está en el catálogo; quítalo para continuar.")
                        else product(original, catalog, index)
                    }.apply {
                        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                            setMargins(0, 0, dp(4), 0)
                        }
                    },
                )
            }
            row.addView(
                makeButton("Eliminar", BtnTone.DANGER, compact = true, enabled = !sendingOrder) {
                    cart.removeAt(index)
                    currentOrderRequestId = null
                    compose()
                },
            )
            orderCard.addView(row)
        }

        if (hasAnyStockIssue) {
            TextView(this).apply {
                text = "⛔ Uno o más platos se agotaron o fueron bloqueados en Caja antes de enviar. Elimina o edita los platos marcados en rojo para enviar el resto del pedido."
                textSize = 13.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.rgb(153, 27, 27))
                background = roundedBg(Color.rgb(254, 226, 226), Color.rgb(248, 113, 113), radiusDp = 10)
                setPadding(dp(14), dp(10), dp(14), dp(10))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, dp(6), 0, dp(4)) }
                orderCard.addView(this)
            }
        }

        val cs = attention?.optJSONObject("consomeSummary")
        val prevDishes = cs?.optInt("dishes", 0) ?: 0
        val prevConsomes = cs?.optInt("consomes", 0) ?: 0
        val cartDishes = cart.filter {
            it.optString("destination") == "dine_in" &&
                it.optString("displayKind") in listOf("colacion", "carta", "otro")
        }.sumOf { it.optInt("quantity", 1) }
        val cartConsomes = cart.filter {
            it.optBoolean("consomeOnly") || it.optBoolean("consome")
        }.sumOf { it.optInt("quantity", 1) }
        val totalDishes = prevDishes + cartDishes
        val totalConsomes = prevConsomes + cartConsomes
        if (cartConsomes > 0 && totalConsomes > totalDishes) {
            TextView(this).apply {
                text = "▲ Advertencia: Hay $totalConsomes consomés para $totalDishes plato(s) en mesa. Se enviará una advertencia al cajero."
                textSize = 13.5f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.rgb(146, 64, 14))
                background = roundedBg(Color.rgb(254, 243, 199), Color.rgb(252, 211, 77), radiusDp = 10)
                setPadding(dp(14), dp(10), dp(14), dp(10))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { setMargins(0, dp(6), 0, dp(4)) }
                orderCard.addView(this)
            }
        }

        root.addView(orderCard)

        // BARRA INFERIOR FIJA PARA ENVIAR PEDIDO
        if (cart.isNotEmpty()) {
            bottomBar.visibility = View.VISIBLE
            val known = cart.sumOf { it.optLong("displaySubtotal", 0) }
            val pending = cart.any { it.optBoolean("displayPending") }
            val totalUnits = cart.sumOf { it.optInt("quantity", 1) }
            val summaryRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, 0, 0, dp(8))
            }
            summaryRow.addView(
                TextView(this).apply {
                    text = "$totalUnits producto(s) en nuevo envío"
                    textSize = 14f
                    setTextColor(Color.rgb(71, 85, 105))
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                },
            )
            summaryRow.addView(
                TextView(this).apply {
                    text = "${if (pending) "Subtotal conocido" else "Subtotal"}: ${pesos(known)}"
                    textSize = 15.5f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(Color.rgb(15, 23, 42))
                },
            )
            bottomBar.addView(summaryRow)
            bottomBar.addView(
                makeButton(
                    if (sendingOrder) "Confirmando stock y enviando…" else "✔ Guardar y enviar pedido",
                    BtnTone.PRIMARY,
                    enabled = !sendingOrder && !hasAnyStockIssue,
                ) { saveOrder() }.apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    )
                },
            )
        }
    }

    private fun customDish() {
        val input = EditText(this).apply {
            hint = "Nombre del plato acordado con cocina"
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        AlertDialog.Builder(this)
            .setTitle("Otro plato fuera del menú")
            .setView(input)
            .setPositiveButton("Continuar") { _, _ ->
                val name = input.text.toString().trim()
                if (name.isNotEmpty()) {
                    product(
                        JSONObject().put("name", name).put("kind", "otro").put("sides_changeable", 1),
                        JSONObject(store.prefs.getString("catalog", "{}") ?: "{}"),
                    )
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun normalizeSearch(raw: String): String {
        val lower = raw.lowercase(Locale("es", "CL"))
            .replace("ñ", "n")
            .replace("nh", "n")
            .replace("ny", "n")
        val decomposed = Normalizer.normalize(lower, Normalizer.Form.NFD)
            .replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
        return decomposed.replace(Regex("[^a-z0-9]+"), " ").trim()
    }

    private fun phoneticFold(word: String): String {
        if (word.isEmpty()) return ""
        var s = word
            .replace("espaguet", "spaget")
            .replace("spaguet", "spaget")
            .replace("spaghet", "spaget")
            .replace("espaghet", "spaget")
            .replace("huanca", "wanka")
            .replace("guanca", "wanka")
            .replace("wanca", "wanka")
            .replace("whisk", "wisk")
            .replace("guisk", "wisk")
            .replace("krisp", "krisp")
            .replace("crisp", "krisp")
            .replace("sauer", "sour")
            .replace("sawer", "sour")
            .replace("saltead", "saltad")
            .replace("sh", "ch")
            .replace("ch", "§")
            .replace("h", "")
            .replace("§", "ch")
            .replace("ll", "y")
            .replace("v", "b")
            .replace("z", "s")
            .replace("ce", "se")
            .replace("ci", "si")
            .replace("qu", "k")
            .replace("ca", "ka")
            .replace("co", "ko")
            .replace("cu", "ku")
            .replace("ck", "k")
            .replace("ge", "je")
            .replace("gi", "ji")
            .replace("gu", "g")
            .replace("y", "i")
        // Colapsa letras repetidas consecutivas (ej. rr -> r, tt -> t, ss -> s)
        val sb = StringBuilder()
        for (ch in s) {
            if (sb.isEmpty() || sb.last() != ch) sb.append(ch)
        }
        var res = sb.toString()
        if (res.length > 5 && res.endsWith("es")) res = res.dropLast(2)
        else if (res.length > 3 && res.endsWith("s")) res = res.dropLast(1)
        return res
    }

    private fun dishAliases(normName: String): String {
        val extra = mutableListOf<String>()
        if ("spaghetti" in normName) extra.add("tallarin fideos pasta espagueti")
        if ("tallarin" in normName) extra.add("spaghetti fideos pasta espagueti")
        if ("huancaina" in normName) extra.add("wancaina guancaina amarilla")
        if ("ceviche" in normName) extra.add("cebiche seviche sebishe")
        if ("chaufa" in normName) extra.add("shaufa arroz")
        if ("chicharron" in normName) extra.add("chicharon shisharron")
        if ("krispy" in normName) extra.add("crispy crispi crocante")
        if ("caipirinha" in normName) extra.add("caipirina kaypirina")
        if ("sour" in normName) extra.add("pisco sauer")
        if ("pechuga" in normName) extra.add("pollo")
        if ("vacuno" in normName || "lomo" in normName) extra.add("carne res")
        if ("duo" in normName) extra.add("dos 2")
        return extra.joinToString(" ")
    }

    private fun editDistance(a: String, b: String): Int {
        val m = a.length
        val n = b.length
        if (m == 0) return n
        if (n == 0) return m
        val dp = Array(m + 1) { IntArray(n + 1) }
        for (i in 0..m) dp[i][0] = i
        for (j in 0..n) dp[0][j] = j
        for (i in 1..m) {
            for (j in 1..n) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                var best = minOf(
                    dp[i - 1][j] + 1,
                    dp[i][j - 1] + 1,
                    dp[i - 1][j - 1] + cost,
                )
                if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) {
                    best = minOf(best, dp[i - 2][j - 2] + 1)
                }
                dp[i][j] = best
            }
        }
        return dp[m][n]
    }

    private fun isSubsequence(short: String, long: String): Boolean {
        if (short.isEmpty()) return true
        if (short.length > long.length) return false
        var i = 0
        for (ch in long) {
            if (ch == short[i]) {
                i++
                if (i == short.length) return true
            }
        }
        return false
    }

    private fun smartFilterProducts(list: List<JSONObject>, rawQuery: String): List<JSONObject> {
        val stopWords = setOf("de", "a", "la", "el", "en", "con", "al", "lo", "los", "las", "para")
        val qNorm = normalizeSearch(rawQuery)
        if (qNorm.isEmpty()) return list
        val qTokens = qNorm.split(" ").filter { it.isNotBlank() && (it !in stopWords || qNorm.length <= 3) }
        if (qTokens.isEmpty()) return list

        data class Scored(val product: JSONObject, val score: Int, val originalIndex: Int)
        val results = mutableListOf<Scored>()

        list.forEachIndexed { index, prod ->
            val nameNorm = normalizeSearch(prod.optString("name", ""))
            val catNorm = normalizeSearch(prod.optString("category", ""))
            val aliases = dishAliases(nameNorm)
            val fullNorm = "$nameNorm $catNorm $aliases".trim()
            val candTokens = fullNorm.split(" ").filter { it.isNotBlank() }
            val candPhon = candTokens.map { phoneticFold(it) }
            val fullPhon = candPhon.joinToString(" ")

            var totalScore = 0
            var allMatched = true

            for (qt in qTokens) {
                val qp = phoneticFold(qt)
                var best = 0

                for (ct in candTokens) {
                    if (ct == qt) best = maxOf(best, 100)
                    else if (ct.startsWith(qt)) best = maxOf(best, 92)
                    else if (ct.contains(qt)) best = maxOf(best, 78)
                }
                for (cp in candPhon) {
                    if (cp.isNotEmpty() && qp.isNotEmpty()) {
                        if (cp == qp) best = maxOf(best, 90)
                        else if (cp.startsWith(qp)) best = maxOf(best, 84)
                        else if (cp.contains(qp)) best = maxOf(best, 74)
                    }
                }
                if (best < 70 && qt.length >= 3) {
                    for (ct in candTokens) {
                        val target = if (ct.length > qt.length + 1) ct.substring(0, qt.length + 1) else ct
                        val d = editDistance(qt, target)
                        if (d <= 1) best = maxOf(best, 66)
                        else if (d == 2 && qt.length >= 5) best = maxOf(best, 54)
                    }
                    for (cp in candPhon) {
                        if (cp.isEmpty() || qp.isEmpty()) continue
                        val target = if (cp.length > qp.length + 1) cp.substring(0, qp.length + 1) else cp
                        val d = editDistance(qp, target)
                        if (d <= 1) best = maxOf(best, 62)
                        else if (d == 2 && qp.length >= 5) best = maxOf(best, 50)
                    }
                }
                if (best < 45 && qp.length >= 3) {
                    for (cp in candPhon) {
                        if (isSubsequence(qp, cp)) {
                            best = maxOf(best, 42)
                            break
                        }
                    }
                }

                if (best == 0) {
                    allMatched = false
                    break
                }
                totalScore += best
            }

            if (allMatched) {
                // Bonificación si coincide con el inicio del nombre del plato
                if (nameNorm.startsWith(qTokens.first())) totalScore += 15
                results.add(Scored(prod, totalScore, index))
            }
        }

        return results
            .sortedWith(compareByDescending<Scored> { it.score }.thenBy { it.originalIndex })
            .map { it.product }
    }

    private fun pesos(amount: Number): String =
        "$" + NumberFormat.getIntegerInstance(Locale("es", "CL")).format(amount)

    private fun product(product: JSONObject, catalog: JSONObject, editingIndex: Int? = null) {
        screen = "product"
        val name = product.getString("name")
        val kind = product.getString("kind")
        val existing = editingIndex?.let { cart[it] }
        val priceInfo = if (product.has("price") && !product.isNull("price")) productPriceLabel(product) else "Precio pendiente en caja"
        layout(
            name,
            priceInfo,
            backLabel = "Pedido",
            onBack = { compose() },
        )

        val otherInCart = cart.filterIndexed { idx, line ->
            idx != editingIndex && product.has("id") && line.optInt("productId", -1) == product.getInt("id")
        }.sumOf { it.optInt("quantity", 1) }
        val hasStockLimit = product.has("stock") && !product.isNull("stock")
        val maxQty = if (hasStockLimit) (product.getInt("stock") - otherInCart).coerceIn(1, 99) else 99

        val configCard = makeCard()
        if (hasStockLimit) {
            configCard.addView(
                makeBadge("Stock disponible: $maxQty unidad(es)", Color.rgb(220, 252, 231), Color.rgb(21, 128, 61)).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ).apply { setMargins(0, 0, 0, dp(8)) }
                },
            )
        }

        // 1. CANTIDAD CON BOTONES − / +
        var currentQty = (existing?.optInt("quantity", 1) ?: 1).coerceIn(1, maxQty)
        val qtyRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(4), 0, dp(10))
        }
        qtyRow.addView(
            TextView(this).apply {
                text = "Cantidad"
                textSize = 16f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.rgb(15, 23, 42))
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            },
        )
        lateinit var minusBtn: Button
        lateinit var plusBtn: Button
        val qtyLabel = TextView(this).apply {
            text = currentQty.toString()
            textSize = 21f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.rgb(15, 23, 42))
            gravity = Gravity.CENTER
            minWidth = dp(52)
            setPadding(dp(10), 0, dp(10), 0)
        }
        fun refreshQty() {
            qtyLabel.text = currentQty.toString()
            minusBtn.isEnabled = currentQty > 1
            plusBtn.isEnabled = currentQty < maxQty
        }
        minusBtn = makeButton("−", BtnTone.SECONDARY) {
            if (currentQty > 1) { currentQty--; refreshQty() }
        }.apply { minWidth = dp(48) }
        plusBtn = makeButton("+", BtnTone.SECONDARY) {
            if (currentQty < maxQty) { currentQty++; refreshQty() }
        }.apply { minWidth = dp(48) }
        refreshQty()
        qtyRow.addView(minusBtn)
        qtyRow.addView(qtyLabel)
        qtyRow.addView(plusBtn)
        configCard.addView(qtyRow)

        // 2. DESTINO (CHIPS DE 1 TOQUE)
        val food = kind in listOf("colacion", "carta", "otro")
        var isTakeaway = existing?.optString("destination") == "takeaway"
        var wantConsome = existing?.optBoolean("consome", false) == true && !isTakeaway

        text("Destino", 14.5f, configCard).setTypeface(null, Typeface.BOLD)
        val destRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(2), 0, dp(8))
        }
        val consomeSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }

        fun paintDestAndConsome() {
            destRow.removeAllViews()
            destRow.addView(
                makeButton("🍽️ Para la mesa", if (!isTakeaway) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                    isTakeaway = false
                    paintDestAndConsome()
                }.apply {
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                        setMargins(0, 0, dp(5), 0)
                    }
                },
            )
            destRow.addView(
                makeButton("🥡 Para llevar", if (isTakeaway) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                    isTakeaway = true
                    wantConsome = false
                    paintDestAndConsome()
                }.apply {
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                        setMargins(dp(5), 0, 0, 0)
                    }
                },
            )
            consomeSection.removeAllViews()
            if (food && !isTakeaway) {
                text("Consomé de cortesía (en mesa)", 14.5f, consomeSection).setTypeface(null, Typeface.BOLD)
                val cRow = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    setPadding(0, dp(2), 0, dp(8))
                }
                cRow.addView(
                    makeButton("Sin consomé", if (!wantConsome) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                        wantConsome = false
                        paintDestAndConsome()
                    }.apply {
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                            setMargins(0, 0, dp(5), 0)
                        }
                    },
                )
                cRow.addView(
                    makeButton("🍵 Con consomé", if (wantConsome) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                        wantConsome = true
                        paintDestAndConsome()
                    }.apply {
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                            setMargins(dp(5), 0, 0, 0)
                        }
                    },
                )
                consomeSection.addView(cRow)
            }
        }
        paintDestAndConsome()
        configCard.addView(destRow)
        configCard.addView(consomeSection)

        fun requiredHeader(label: String): TextView {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            configCard.addView(row)
            text(label, 14.5f, row).apply {
                setTypeface(null, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            return text("  Selecciona una opción", 13f, row).apply {
                setTextColor(Color.rgb(164, 48, 31))
                visibility = View.GONE
            }
        }
        var starterWarning: TextView? = null
        var spicyWarning: TextView? = null
        var cookingWarning: TextView? = null

        // 3. ENTRADA (CHIPS DE 1 TOQUE PARA COLACIONES)
        val starters = catalog.optJSONArray("starters") ?: JSONArray()
        val starterNames = (0 until starters.length()).map { starters.getJSONObject(it).getString("name") }
        var selectedStarter: String? = existing?.optString("starter")?.takeIf { it.isNotBlank() }
        if (kind == "colacion" && starterNames.isNotEmpty()) {
            starterWarning = requiredHeader("Entrada de la colación (obligatoria)")
            val starterContainer = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(2), 0, dp(8))
            }
            fun paintStarters() {
                starterContainer.removeAllViews()
                starterNames.forEachIndexed { idx, sName ->
                    starterContainer.addView(
                        makeButton(sName, if (selectedStarter == sName) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                            selectedStarter = sName
                            starterWarning?.visibility = View.GONE
                            paintStarters()
                        }.apply {
                            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                                setMargins(if (idx == 0) 0 else dp(5), 0, if (idx == starterNames.lastIndex) 0 else dp(5), 0)
                            }
                        },
                    )
                }
            }
            paintStarters()
            configCard.addView(starterContainer)
        }

        // 4. NIVEL DE PICANTE (CHIPS DE 1 TOQUE)
        val spicyLevels = listOf("Bajo", "Medio", "Alto")
        val requiresSpicy = product.optInt("spicy_required", 0) == 1
        var selectedSpicy: String? = existing?.optString("spicy")?.takeIf { it.isNotBlank() }
        if (requiresSpicy) {
            spicyWarning = requiredHeader("Nivel de picante (obligatorio)")
            val spicyContainer = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(2), 0, dp(8))
            }
            fun paintSpicy() {
                spicyContainer.removeAllViews()
                spicyLevels.forEachIndexed { idx, level ->
                    spicyContainer.addView(
                        makeButton("🌶️ $level", if (selectedSpicy == level) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                            selectedSpicy = level
                            spicyWarning?.visibility = View.GONE
                            paintSpicy()
                        }.apply {
                            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                                setMargins(if (idx == 0) 0 else dp(4), 0, if (idx == spicyLevels.lastIndex) 0 else dp(4), 0)
                            }
                        },
                    )
                }
            }
            paintSpicy()
            configCard.addView(spicyContainer)
        }

        val cookingArray = product.optJSONArray("cooking_levels") ?: JSONArray()
        val cookingLevels = (0 until cookingArray.length()).map { cookingArray.getString(it) }
        var selectedCooking: String? = existing?.optString("cookingLevel")?.takeIf { it.isNotBlank() }
            ?: if ("Default" in cookingLevels) "Default" else null
        if (cookingLevels.isNotEmpty()) {
            cookingWarning = requiredHeader("Nivel de cocción (obligatorio)")
            val cookingContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            fun paintCooking() {
                cookingContainer.removeAllViews()
                cookingLevels.forEach { level ->
                    cookingContainer.addView(makeButton(level, if (selectedCooking == level) BtnTone.PRIMARY else BtnTone.SECONDARY, compact = true) {
                        selectedCooking = level
                        cookingWarning?.visibility = View.GONE
                        paintCooking()
                    })
                }
            }
            paintCooking()
            configCard.addView(cookingContainer)
        }

        // 5. ACOMPAÑAMIENTOS (CHIPS EN GRILLA DE 2 COLUMNAS)
        val fixed = product.optInt("sides_changeable", 1) == 0
        val defaultSides = existing?.optJSONArray("sides") ?: product.optJSONArray("default_sides") ?: JSONArray()
        val chosenSides = LinkedHashSet<String>((0 until defaultSides.length()).map { defaultSides.getString(it) })
        val sidesArr = catalog.optJSONArray("sides") ?: JSONArray()
        val sideNames = (0 until sidesArr.length()).map { sidesArr.getJSONObject(it).getString("name") }
        val surcharge = catalog.optJSONObject("settings")?.optInt("takeawaySurcharge", 0) ?: 0

        if (food) {
            if (fixed && chosenSides.isEmpty()) {
                text("Acompañamientos fijos", 14.5f, configCard).setTypeface(null, Typeface.BOLD)
                text("Sin acompañamiento (no admite cambio)", 13.5f, configCard).setTextColor(Color.rgb(100, 116, 139))
            } else {
                text(
                    if (fixed) "Acompañamientos fijos" else "Acompañamientos (máximo 2)",
                    14.5f,
                    configCard,
                ).setTypeface(null, Typeface.BOLD)
                val sidesContainer = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, dp(2), 0, dp(6))
                }
                fun paintSides() {
                    sidesContainer.removeAllViews()
                    var row: LinearLayout? = null
                    sideNames.forEachIndexed { idx, sName ->
                        if (idx % 2 == 0) {
                            row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                            sidesContainer.addView(row)
                        }
                        val active = sName in chosenSides
                        val canToggle = !fixed && (active || chosenSides.size < 2)
                        row?.addView(
                            makeButton(
                                if (active) "✔ $sName" else sName,
                                if (active) BtnTone.PRIMARY else BtnTone.SECONDARY,
                                compact = true,
                                enabled = canToggle,
                            ) {
                                if (active) chosenSides.remove(sName)
                                else if (chosenSides.size < 2) chosenSides.add(sName)
                                paintSides()
                            }.apply {
                                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                                    setMargins(if (idx % 2 == 0) 0 else dp(4), dp(4), if (idx % 2 == 0) dp(4) else 0, dp(4))
                                }
                            },
                        )
                    }
                    if (sideNames.size % 2 == 1) {
                        row?.addView(View(this).apply { layoutParams = LinearLayout.LayoutParams(0, 1, 1f) })
                    }
                }
                paintSides()
                configCard.addView(sidesContainer)
                if (surcharge > 0) {
                    text("Para llevar con 2 acompañamientos: recargo de ${pesos(surcharge)} c/u.", 13f, configCard)
                        .setTextColor(Color.rgb(100, 116, 139))
                }
            }
        }

        // 6. OBSERVACIONES Y AÑADIDOS
        text("Observaciones para cocina (opcional)", 14f, configCard).setTypeface(null, Typeface.BOLD)
        val notes = input("Ej.: sin sal, poco cocido", existing?.optString("notes") ?: "", parent = configCard)
        notes.filters = arrayOf(InputFilter.LengthFilter(500))

        val extrasBefore = existing?.optJSONArray("extras") ?: JSONArray()
        text("Añadidos con cobro extra (opcional, separados por coma)", 14f, configCard).setTypeface(null, Typeface.BOLD)
        val extra = input(
            "Ej.: huevo frito, porción palta",
            (0 until extrasBefore.length()).joinToString(", ") { extrasBefore.getString(it) },
            parent = configCard,
        )

        root.addView(configCard)

        // BARRA INFERIOR FIJA PARA GUARDAR EL PLATO
        bottomBar.visibility = View.VISIBLE
        val actionRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        actionRow.addView(
            makeButton("Cancelar", BtnTone.SECONDARY) { compose() }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    setMargins(0, 0, dp(6), 0)
                }
            },
        )
        actionRow.addView(
            makeButton(if (existing == null) "✔ Agregar al pedido" else "✔ Guardar cambios", BtnTone.PRIMARY) {
                val count = currentQty
                val chosen = chosenSides.toList()
                starterWarning?.visibility = if (kind == "colacion" && selectedStarter == null) View.VISIBLE else View.GONE
                spicyWarning?.visibility = if (requiresSpicy && selectedSpicy == null) View.VISIBLE else View.GONE
                cookingWarning?.visibility = if (cookingLevels.isNotEmpty() && selectedCooking == null) View.VISIBLE else View.GONE
                if (count !in 1..99 || chosen.size > 2) {
                    notice("Revisa la cantidad y los acompañamientos (máximo dos).")
                    return@makeButton
                }
                if (kind == "colacion" && selectedStarter == null) {
                    notice("Selecciona la entrada de la colación.")
                    return@makeButton
                }
                if (requiresSpicy && selectedSpicy == null) {
                    notice("Selecciona el nivel de picante.")
                    return@makeButton
                }
                if (cookingLevels.isNotEmpty() && selectedCooking == null) {
                    notice("Selecciona el nivel de cocción.")
                    return@makeButton
                }
                val line = JSONObject()
                    .put("quantity", count)
                    .put("destination", if (isTakeaway) "takeaway" else "dine_in")
                    .put("displayName", name)
                    .put("displayKind", kind)
                if (product.has("id")) {
                    line.put("productId", product.getInt("id"))
                    if (!product.isNull("price")) line.put("seenPrice", productPrice(product, isTakeaway))
                } else {
                    line.put("customName", name)
                }
                if (food && !fixed) line.put("sides", JSONArray(chosen))
                if (selectedStarter != null) line.put("starter", selectedStarter)
                if (food && !isTakeaway && wantConsome) line.put("consome", true)
                if (selectedSpicy != null) line.put("spicy", selectedSpicy)
                if (selectedCooking != null) line.put("cookingLevel", selectedCooking)
                if (notes.text.isNotBlank()) line.put("notes", notes.text.toString().trim())
                val extras = extra.text.toString().split(',').map { it.trim() }.filter { it.isNotEmpty() }
                if (extras.size > 10 || extras.any { it.length > 200 }) {
                    notice("Puedes agregar hasta 10 añadidos de 200 caracteres")
                    return@makeButton
                }
                if (extras.isNotEmpty()) line.put("extras", JSONArray(extras))
                val surchargePerUnit = if (food && isTakeaway && chosen.size == 2) surcharge else 0
                val hasPrice = product.has("price") && !product.isNull("price")
                line.put("displaySubtotal", ((if (hasPrice) productPrice(product, isTakeaway) else 0L) + surchargePerUnit) * count)
                line.put("displayPending", !hasPrice || extras.isNotEmpty())
                line.put(
                    "displayDetails",
                    listOf(
                        chosen.joinToString(" + "),
                        selectedStarter ?: "",
                        if (food && !isTakeaway && wantConsome) "Consomé" else "",
                        if (selectedSpicy != null) "Picante: $selectedSpicy" else "",
                        if (selectedCooking != null) "Cocción: $selectedCooking" else "",
                        if (surchargePerUnit > 0) "Recargo ${pesos(surchargePerUnit)} c/u" else "",
                        notes.text.toString().trim(),
                        extra.text.toString().trim(),
                    ).filter { it.isNotBlank() }.joinToString(" · "),
                )
                if (editingIndex == null) cart.add(line) else cart[editingIndex] = line
                currentOrderRequestId = null
                compose()
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.6f).apply {
                    setMargins(dp(6), 0, 0, 0)
                }
            },
        )
        bottomBar.addView(actionRow)
    }

    private fun saveOrder() {
        val target = table ?: return
        if (sendingOrder || cart.isEmpty()) return
        val id = currentOrderRequestId ?: UUID.randomUUID().toString().also { currentOrderRequestId = it }
        val items = JSONArray()
        cart.forEach { line ->
            val copy = JSONObject(line.toString())
            copy.remove("displayName")
            copy.remove("displayKind")
            copy.remove("displayDetails")
            copy.remove("displaySubtotal")
            copy.remove("displayPending")
            items.put(copy)
        }
        val order = JSONObject().put("clientRequestId", id).put("clientCreatedAt", Instant.now().toString()).put("lines", items)
        if (target.isNull("attention_id")) order.put("tableId", target.getInt("id")).put("expectedAttentionId", JSONObject.NULL) else order.put("attentionId", target.getInt("attention_id"))
        sendingOrder = true
        compose()
        thread {
            try {
                val response = JSONObject(api.request("POST", "/api/orders", order))
                val state = response.getString("status")
                try {
                    val freshCatalog = api.request("GET", "/api/catalog")
                    store.prefs.edit().putString("catalog", freshCatalog).commit()
                } catch (_: Exception) {}
                val detail = when (state) {
                    "received", "duplicate", "reconciled" -> "Recibido por la central · pedido #${response.optInt("orderId")}"
                    "conflict" -> "Revisión en caja: ${response.optString("detail")}"
                    else -> "Caja descartó el pedido pendiente"
                }
                val savedState = if (state in listOf("received", "duplicate", "reconciled")) "received" else state
                store.saveOrderWithState(id, order, savedState, detail)
                runOnUiThread {
                    sendingOrder = false
                    currentOrderRequestId = null
                    cart.clear()
                    Toast.makeText(this, detail, Toast.LENGTH_LONG).show()
                    queue()
                }
            } catch (e: ApiFailure) {
                if (handleAuthOrConnectionError(e)) {
                    sendingOrder = false
                    return@thread
                }
                if (e.status in 400..499 && e.status != 429 && e.code != "DAY_NOT_OPEN") {
                    try {
                        val freshCatalog = api.request("GET", "/api/catalog")
                        store.prefs.edit().putString("catalog", freshCatalog).commit()
                    } catch (_: Exception) {}
                    runOnUiThread {
                        sendingOrder = false
                        currentOrderRequestId = null
                        compose()
                        AlertDialog.Builder(this)
                            .setTitle("⛔ No se pudo enviar el pedido")
                            .setMessage("${e.message}\n\nTu pedido sigue en pantalla sin perderse. Elimina o modifica el plato marcado en rojo para enviar el resto del pedido.")
                            .setPositiveButton("Entendido", null)
                            .show()
                    }
                    return@thread
                }
                store.saveOrder(id, order)
                store.markOffline(id, order)
                runOnUiThread {
                    sendingOrder = false
                    currentOrderRequestId = null
                    cart.clear()
                    Toast.makeText(this, "No se pudo confirmar ahora (${e.message}). Guardado en la cola del teléfono.", Toast.LENGTH_LONG).show()
                    queue()
                }
            } catch (_: Exception) {
                store.saveOrder(id, order)
                store.markOffline(id, order)
                runOnUiThread {
                    sendingOrder = false
                    currentOrderRequestId = null
                    cart.clear()
                    Toast.makeText(this, "Sin conexión Wi-Fi: pedido guardado en el teléfono para reintentar.", Toast.LENGTH_LONG).show()
                    queue()
                }
            }
        }
    }

    private fun recoverOrderToCart(item: JSONObject) {
        val payload = item.getJSONObject("payload")
        val catalogObj = JSONObject(store.prefs.getString("catalog", "{}") ?: "{}")
        val productsArr = catalogObj.optJSONArray("products") ?: JSONArray()
        val prodMap = (0 until productsArr.length()).map { productsArr.getJSONObject(it) }.associateBy { it.getInt("id") }
        val surchargeSetting = catalogObj.optJSONObject("settings")?.optInt("takeawaySurcharge", 0) ?: 0
        cart.clear()
        currentOrderRequestId = null
        val lines = payload.getJSONArray("lines")
        for (i in 0 until lines.length()) {
            val rawLine = JSONObject(lines.getJSONObject(i).toString())
            val qty = rawLine.optInt("quantity", 1)
            if (rawLine.optBoolean("consomeOnly")) {
                rawLine.put("displayName", "Consomé de cortesía")
                rawLine.put("displayKind", "consome")
                rawLine.put("displaySubtotal", 0L)
                rawLine.put("displayPending", false)
                rawLine.put("displayDetails", "Cortesía en mesa")
            } else {
                val prod = if (rawLine.has("productId")) prodMap[rawLine.getInt("productId")] else null
                val name = prod?.getString("name") ?: rawLine.optString("customName", "Plato")
                val kind = prod?.getString("kind") ?: "otro"
                val hasPrice = prod != null && !prod.isNull("price")
                val sidesArr = rawLine.optJSONArray("sides") ?: JSONArray()
                val sidesList = (0 until sidesArr.length()).map { sidesArr.getString(it) }
                val extrasArr = rawLine.optJSONArray("extras") ?: JSONArray()
                val extrasList = (0 until extrasArr.length()).map { extrasArr.getString(it) }
                val surchargePerUnit = if (kind in listOf("colacion", "carta", "otro") && rawLine.optString("destination") == "takeaway" && sidesList.size == 2) surchargeSetting else 0
                rawLine.put("displayName", name)
                rawLine.put("displayKind", kind)
                rawLine.put("displaySubtotal", ((if (hasPrice) productPrice(prod!!, rawLine.optString("destination") == "takeaway") else 0L) + surchargePerUnit) * qty)
                rawLine.put("displayPending", !hasPrice || extrasList.isNotEmpty())
                rawLine.put(
                    "displayDetails",
                    listOf(
                        sidesList.joinToString(" + "),
                        rawLine.optString("starter", ""),
                        if (rawLine.optBoolean("consome")) "Consomé" else "",
                        if (rawLine.has("spicy")) "Picante: ${rawLine.optString("spicy")}" else "",
                        if (rawLine.has("cookingLevel")) "Cocción: ${rawLine.optString("cookingLevel")}" else "",
                        rawLine.optString("notes", ""),
                        extrasList.joinToString(", "),
                    ).filter { it.isNotBlank() }.joinToString(" · "),
                )
            }
            cart.add(rawLine)
        }
        val tablesArr = JSONArray(store.prefs.getString("tables", "[]"))
        val targetTable = (0 until tablesArr.length()).map { tablesArr.getJSONObject(it) }.find {
            (payload.has("tableId") && it.optInt("id") == payload.optInt("tableId")) ||
                (payload.has("attentionId") && !it.isNull("attention_id") && it.optInt("attention_id") == payload.optInt("attentionId"))
        } ?: (if (tablesArr.length() > 0) tablesArr.getJSONObject(0) else JSONObject().put("id", payload.optInt("tableId", 1)).put("name", "Mesa ${payload.optInt("tableId", 1)}").put("attention_id", if (payload.has("attentionId")) payload.getInt("attentionId") else JSONObject.NULL))
        store.removeOrder(item.getString("id"))
        openTable(targetTable, false)
    }

    private fun queue() {
        screen = "queue"
        layout(
            "Pedidos del teléfono",
            "Estado de confirmación con la central",
            backLabel = if (store.isRevoked()) "Volver" else "Inicio",
            onBack = { if (store.isRevoked()) revokedScreen(connectionDetail) else home() },
            rightActionLabel = if (!store.isRevoked()) "🔄 Sincronizar" else null,
            onRightAction = if (!store.isRevoked()) ({ sync() }) else null,
        )
        val items = store.queued()
        if (items.isEmpty()) {
            val emptyCard = makeCard()
            text("No hay pedidos guardados en este teléfono.", 15f, emptyCard).setTextColor(Color.rgb(100, 116, 139))
            root.addView(emptyCard)
        }
        val catalog = JSONObject(store.prefs.getString("catalog", "{}") ?: "{}").optJSONArray("products") ?: JSONArray()
        val names = (0 until catalog.length()).map { catalog.getJSONObject(it) }.associate { it.getInt("id") to it.getString("name") }
        for (item in items.reversed()) {
            val payload = item.getJSONObject("payload")
            val state = item.getString("state")
            val lines = payload.getJSONArray("lines")
            val details = (0 until lines.length()).joinToString("\n") { i ->
                val line = lines.getJSONObject(i)
                val name = when {
                    line.optBoolean("consomeOnly") -> "Consomé de cortesía"
                    line.has("productId") -> names[line.getInt("productId")] ?: "Producto #${line.getInt("productId")}"
                    else -> line.optString("customName")
                }
                "• ${line.getInt("quantity")}x $name" +
                    (if (line.optBoolean("consome")) " · Consomé" else "") +
                    (if (line.has("spicy")) " · Picante ${line.getString("spicy")}" else "") +
                    (if (line.has("cookingLevel")) " · Cocción ${line.getString("cookingLevel")}" else "") +
                    (if (line.has("notes")) " · ${line.getString("notes")}" else "")
            }
            val time = try {
                DateTimeFormatter.ofPattern("dd/MM HH:mm").withZone(ZoneId.systemDefault()).format(Instant.parse(item.getString("created")))
            } catch (_: Exception) { item.getString("created") }
            val card = makeCard(
                when (state) {
                    "received" -> Color.WHITE
                    "error" -> Color.rgb(254, 242, 242)
                    else -> Color.rgb(255, 251, 235)
                },
                when (state) {
                    "received" -> Color.rgb(187, 247, 208)
                    "error" -> Color.rgb(252, 165, 165)
                    else -> Color.rgb(252, 211, 77)
                },
            )
            val headRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            headRow.addView(
                TextView(this).apply {
                    text = "${if (payload.has("tableId")) "Mesa ${payload.getInt("tableId")}" else "Atención #${payload.optInt("attentionId")}"} · $time"
                    textSize = 15.5f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(Color.rgb(15, 23, 42))
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                },
            )
            headRow.addView(
                makeBadge(
                    when (state) {
                        "received" -> "✔ Confirmado"
                        "error" -> "✖ Con error"
                        else -> "⏳ Pendiente"
                    },
                    when (state) {
                        "received" -> Color.rgb(220, 252, 231)
                        "error" -> Color.rgb(254, 226, 226)
                        else -> Color.rgb(254, 243, 199)
                    },
                    when (state) {
                        "received" -> Color.rgb(21, 128, 61)
                        "error" -> Color.rgb(153, 27, 27)
                        else -> Color.rgb(180, 83, 9)
                    },
                ),
            )
            card.addView(headRow)
            text(details, 14.5f, card)
            text(item.getString("detail"), 13.5f, card).apply {
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (state == "received") Color.rgb(21, 128, 61) else if (state == "error") Color.rgb(153, 27, 27) else Color.rgb(180, 83, 9))
            }
            if (state == "error") {
                button("✏️ Editar pedido en mesa (quitar plato agotado)", BtnTone.ACCENT, card) { recoverOrderToCart(item) }
                button("🔄 Reintentar envío", BtnTone.SECONDARY, card) {
                    store.update(item.getString("id"), "pending", "Pendiente de reintento")
                    queue()
                    sync()
                }
            }
            root.addView(card)
        }
    }

    override fun onBackPressed() {
        when (screen) {
            "product" -> compose()
            "compose" -> confirmLeaveTable()
            "tables" -> home()
            "queue" -> if (store.isRevoked()) revokedScreen(connectionDetail) else home()
            "pair" -> setup()
            else -> super.onBackPressed()
        }
    }

    override fun onDestroy() {
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
