package cl.restaurante.meseros

import android.app.Activity
import android.app.AlertDialog
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.text.InputType
import android.text.InputFilter
import android.view.Gravity
import android.view.View
import android.view.autofill.AutofillManager
import android.widget.*
import org.json.JSONArray
import org.json.JSONObject
import com.google.zxing.integration.android.IntentIntegrator
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.text.NumberFormat
import java.util.Locale
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private lateinit var store: Store
    private lateinit var api: LocalApi
    private lateinit var root: LinearLayout
    private val handler = Handler(Looper.getMainLooper())
    private var screen = ""
    private var table: JSONObject? = null
    private val cart = mutableListOf<JSONObject>()
    @Volatile private var busySync = false
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { handler.post { sync() } }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(applicationContext); api = LocalApi(applicationContext, store)
        val job = JobInfo.Builder(201, ComponentName(this, SyncService::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15 * 60 * 1000L).setPersisted(true).build()
        getSystemService(JobScheduler::class.java).schedule(job)
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), networkCallback)
        if (store.token() == null) setup() else home()
        handler.postDelayed(object : Runnable { override fun run() { sync(); handler.postDelayed(this, 15000) } }, 15000)
    }
    private fun layout(title: String, subtitle: String = "") {
        val scroll = ScrollView(this)
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS; setPadding(28, 28, 28, 28) }
        scroll.addView(root); setContentView(scroll)
        text(title, 26f); if (subtitle.isNotEmpty()) text(subtitle, 16f)
    }
    private fun text(value: String, size: Float = 16f): TextView = TextView(this).apply { text = value; textSize = size; setTextColor(Color.rgb(28, 38, 42)); setPadding(0, 10, 0, 10); root.addView(this) }
    private fun button(label: String, action: () -> Unit): Button = Button(this).apply { text = label; isAllCaps = false; setOnClickListener { action() }; root.addView(this) }
    private fun input(hint: String, value: String = "", numeric: Boolean = false, secret: Boolean = false): EditText = EditText(this).apply {
        this.hint = hint; importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO; setText(value); if (numeric) inputType = InputType.TYPE_CLASS_NUMBER or if (secret) InputType.TYPE_NUMBER_VARIATION_PASSWORD else 0
        setSingleLine(true); root.addView(this)
    }
    private fun spin(values: List<String>): Spinner = Spinner(this).apply {
        adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, values); root.addView(this)
    }
    private fun notice(message: String) { AlertDialog.Builder(this).setMessage(message).setPositiveButton("Aceptar", null).show() }
    private fun task(block: () -> Unit) { thread { try { block() } catch (e: Exception) { runOnUiThread { notice(e.message ?: "No fue posible conectar con la central") } } } }
    private fun setup() {
        screen = "setup"; layout("Conectar con la central", "En la caja, abre Caja y cierre → Conectar teléfono.")
        button("Escanear QR") {
            IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                .setPrompt("Apunta al QR que aparece en la caja")
                .setBeepEnabled(false).setOrientationLocked(false).initiateScan()
        }
        button("Ingresar datos manualmente") { manualSetup() }
        if (store.token() != null) button("Volver") { home() }
    }
    private fun manualSetup() {
        screen = "setup"; layout("Conectar con la central", "En caja, abre Caja y cierre → Conectar teléfono. Usa el Wi-Fi del restaurante.")
        val ip = input("Dirección del PC, por ejemplo 192.168.1.81", store.prefs.getString("ip", "") ?: "")
        val port = input("Puerto", store.prefs.getInt("port", 3443).toString(), true)
        val fingerprint = input("Huella de seguridad SHA-256", store.prefs.getString("fingerprint", "") ?: "")
        button("Comprobar central") {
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
        button("Volver") { setup() }
    }
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (result == null) { super.onActivityResult(requestCode, resultCode, data); return }
        val content = result.contents ?: return
        try {
            val qr = JSONObject(content)
            val host = qr.getString("host")
            val parts = host.split('.').map { it.toIntOrNull() }
            require(qr.getInt("v") == 1 && parts.size == 4 && parts.all { it != null && it in 0..255 } &&
                (parts[0] == 10 || parts[0] == 192 && parts[1] == 168 || parts[0] == 172 && parts[1]!! in 16..31)) { "El QR no corresponde a una dirección de red local válida" }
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
                    if (store.token() != null) { api.request("GET", "/api/me"); runOnUiThread { home(); notice("Conexión actualizada") } }
                    else { val users = JSONArray(api.request("GET", "/api/mobile/cashiers", authenticate = false)); runOnUiThread { pair(users) } }
                } catch (e: Exception) {
                    store.prefs.edit().putString("ip", oldIp).putInt("port", oldPort).putString("fingerprint", oldFingerprint).commit()
                    throw e
                }
            }
        } catch (e: Exception) { notice(e.message ?: "El código QR no es válido") }
    }
    private fun pair(cashiers: JSONArray) {
        screen = "pair"; layout("Autorizar este teléfono", "El cajero debe ingresar su PIN una sola vez. Comprueba la huella en la pantalla de caja.")
        val users = (0 until cashiers.length()).map { cashiers.getJSONObject(it) }
        if (users.isEmpty()) { text("No hay cajeros activos."); button("Volver") { setup() }; return }
        val cashier = spin(users.map { it.getString("name") })
        val pin = input("PIN del cajero", numeric = true, secret = true)
        val name = input("Identidad del teléfono, por ejemplo Mesero 1")
        button("Autorizar teléfono") {
            getSystemService(AutofillManager::class.java).cancel()
            val identity = name.text.toString().trim(); val cashierPin = pin.text.toString(); pin.text.clear()
            if (identity.isEmpty() || cashierPin.isEmpty()) { notice("Indica la identidad y el PIN del cajero"); return@button }
            val cashierId = users[cashier.selectedItemPosition].getInt("id")
            task {
                val result = JSONObject(api.request("POST", "/api/mobile/pair", JSONObject().put("cashierId", cashierId).put("pin", cashierPin).put("name", identity), false))
                store.saveToken(result.getString("token")); store.prefs.edit().putString("name", result.getJSONObject("waiter").getString("name")).commit()
                runOnUiThread { home() }
            }
        }
        button("Volver") { setup() }
    }
    private fun sync() {
        if (store.token() == null || busySync) return
        busySync = true
        thread { try { synchronized(SyncService.syncLock) { api.sync() } } finally { busySync = false; if (screen == "queue") runOnUiThread { queue() } } }
    }
    private fun home() {
        screen = "home"; layout("Hola, ${store.prefs.getString("name", "Mesero")}", "Los pedidos se comunican solo por Wi-Fi local.")
        val pending = store.queued().count { it.getString("state") != "received" }
        button("Ver mesas") { loadTables() }
        button("Pedidos del teléfono ($pending pendientes o por revisar)") { queue() }
        button("Sincronizar ahora") { sync(); Toast.makeText(this, "Comprobando pedidos", Toast.LENGTH_SHORT).show() }
        button("Configuración de conexión") { setup() }
    }
    private fun loadTables() {
        task {
            try {
                val tables = api.request("GET", "/api/tables"); val catalog = api.request("GET", "/api/catalog")
                store.prefs.edit().putString("tables", tables).putString("catalog", catalog).commit()
            } catch (e: Exception) { if (!store.prefs.contains("tables") || !store.prefs.contains("catalog")) throw e }
            runOnUiThread { tables() }
        }
    }
    private fun tables() {
        screen = "tables"; layout("Mesas", "Si no hay Wi-Fi, se usan los últimos datos guardados. Los pedidos quedan pendientes.")
        val tables = JSONArray(store.prefs.getString("tables", "[]"))
        for (i in 0 until tables.length()) {
            val item = tables.getJSONObject(i); val occupied = !item.isNull("attention_id")
            button("${item.getString("name")} · ${if (occupied) "Ocupada" else "Libre"}") { table = item; cart.clear(); compose() }
        }
        button("Actualizar mesas") { loadTables() }; button("Volver") { home() }
    }
    private fun compose() {
        screen = "compose"; val target = table ?: return home()
        layout(target.getString("name"), "Agrega los productos y envía el pedido a la central.")
        val catalog = JSONObject(store.prefs.getString("catalog", "{}") ?: "{}")
        val products = catalog.optJSONArray("products") ?: JSONArray()
        val allProducts = (0 until products.length()).map { products.getJSONObject(it) }
        fun choose(title: String, kinds: Set<String>, custom: Boolean = false) {
            val list = allProducts.filter { it.getString("kind") in kinds }
            val names = list.map { "${it.getString("name")} · ${if (it.isNull("price")) "Precio pendiente" else pesos(it.getInt("price"))}" } + if (custom) listOf("Otro plato") else emptyList()
            if (names.isEmpty()) { notice("No hay productos disponibles en esta categoría."); return }
            AlertDialog.Builder(this).setTitle(title).setItems(names.toTypedArray()) { _, which ->
                if (custom && which == list.size) customDish() else product(list[which], catalog)
            }.setNegativeButton("Cancelar", null).show()
        }
        button("Agregar colación") { choose("Selecciona una colación", setOf("colacion")) }
        button("Agregar plato carta") { choose("Selecciona un plato de carta", setOf("carta", "otro"), true) }
        button("Agregar bebestible") { choose("Selecciona un bebestible", setOf("bebida", "bebestible_especial")) }
        if (cart.isEmpty()) text("Todavía no hay productos.")
        cart.forEachIndexed { index, line ->
            text("${index + 1}. ${line.optString("displayName")} · ${line.optString("destination").let { if (it == "takeaway") "Para llevar" else "Mesa" }}\n${line.optString("displayDetails")}")
            button("Editar producto ${index + 1}") {
                val original = if (line.has("productId")) allProducts.find { it.getInt("id") == line.getInt("productId") }
                    else JSONObject().put("name", line.getString("customName")).put("kind", "otro").put("sides_changeable", 1)
                if (original == null) notice("Este producto ya no está en el catálogo; quítalo para continuar.") else product(original, catalog, index)
            }
            button("Quitar producto ${index + 1}") { cart.removeAt(index); compose() }
        }
        if (cart.isNotEmpty()) {
            val known = cart.sumOf { it.optLong("displaySubtotal", 0) }
            val pending = cart.any { it.optBoolean("displayPending") }
            text("${if (pending) "Subtotal conocido" else "Subtotal estimado"}: ${pesos(known)}")
            if (pending) text("Caja completa los precios de los añadidos y otros platos.", 14f)
            text("El precio definitivo lo confirma la central al recibir el pedido.", 14f)
        }
        if (cart.isNotEmpty()) button("Guardar y enviar pedido") { saveOrder() }
        button("Volver a mesas") { if (cart.isNotEmpty()) AlertDialog.Builder(this).setMessage("¿Descartar el pedido que estás armando?").setPositiveButton("Descartar") { _, _ -> cart.clear(); tables() }.setNegativeButton("Seguir", null).show() else tables() }
    }
    private fun customDish() {
        val input = EditText(this); input.hint = "Nombre del plato"
        AlertDialog.Builder(this).setTitle("Otro plato").setView(input).setPositiveButton("Continuar") { _, _ ->
            val name = input.text.toString().trim(); if (name.isNotEmpty()) product(JSONObject().put("name", name).put("kind", "otro").put("sides_changeable", 1), JSONObject(store.prefs.getString("catalog", "{}") ?: "{}"))
        }.setNegativeButton("Cancelar", null).show()
    }
    private fun pesos(amount: Number): String = "$" + NumberFormat.getIntegerInstance(Locale("es", "CL")).format(amount)
    private fun product(product: JSONObject, catalog: JSONObject, editingIndex: Int? = null) {
        screen = "product"; val name = product.getString("name"); val kind = product.getString("kind")
        val existing = editingIndex?.let { cart[it] }
        layout(name, "Indica la preparación para este producto.")
        if (product.has("price") && !product.isNull("price")) text("Precio: ${pesos(product.getInt("price"))}", 16f) else text("Precio pendiente en caja", 16f)
        val quantity = input("Cantidad", existing?.optInt("quantity", 1)?.toString() ?: "1", true); val destination = spin(listOf("Para la mesa", "Para llevar"))
        if (existing?.optString("destination") == "takeaway") destination.setSelection(1)
        val starters = catalog.optJSONArray("starters") ?: JSONArray()
        val starterNames = (0 until starters.length()).map { starters.getJSONObject(it).getString("name") }
        val starter = if (kind == "colacion") { text("Entrada"); spin(listOf("Selecciona una entrada") + starterNames).also { field ->
            existing?.optString("starter")?.let { previous -> val pos = starterNames.indexOf(previous); if (pos >= 0) field.setSelection(pos + 1) }
        } } else null
        val food = kind in listOf("colacion", "carta", "otro")
        val fixed = product.optInt("sides_changeable", 1) == 0
        val defaultSides = existing?.optJSONArray("sides") ?: product.optJSONArray("default_sides") ?: JSONArray()
        val sides = catalog.optJSONArray("sides") ?: JSONArray()
        val boxes = mutableListOf<CheckBox>()
        if (food) {
            text(if (fixed) "Acompañamientos fijos" else "Acompañamientos (máximo dos)")
            for (i in 0 until sides.length()) {
                val side = sides.getJSONObject(i).getString("name")
                val box = CheckBox(this).apply { text = side; isChecked = (0 until defaultSides.length()).any { defaultSides.getString(it) == side }; isEnabled = !fixed }
                root.addView(box); boxes.add(box)
            }
        }
        val notes = input("Observaciones (opcional)", existing?.optString("notes") ?: "")
        notes.filters = arrayOf(InputFilter.LengthFilter(500))
        val extrasBefore = existing?.optJSONArray("extras") ?: JSONArray()
        val extra = input("Añadidos separados por coma (opcional)", (0 until extrasBefore.length()).joinToString(", ") { extrasBefore.getString(it) })
        val surcharge = catalog.optJSONObject("settings")?.optInt("takeawaySurcharge", 0) ?: 0
        if (food) text("Para llevar con dos acompañamientos: recargo de ${pesos(surcharge)} por unidad.", 14f)
        button(if (existing == null) "Agregar al pedido" else "Guardar cambios") {
            val count = quantity.text.toString().toIntOrNull() ?: 0
            val chosen = boxes.filter { it.isChecked }.map { it.text.toString() }
            if (count !in 1..99 || chosen.size > 2) { notice("Revisa la cantidad y los acompañamientos (máximo dos)."); return@button }
            if (starter != null && starter.selectedItemPosition == 0) { notice("Selecciona la entrada de la colación."); return@button }
            val line = JSONObject().put("quantity", count).put("destination", if (destination.selectedItemPosition == 1) "takeaway" else "dine_in").put("displayName", name)
            if (product.has("id")) { line.put("productId", product.getInt("id")); if (!product.isNull("price")) line.put("seenPrice", product.getInt("price")) } else line.put("customName", name)
            if (food && !fixed) line.put("sides", JSONArray(chosen))
            if (starter != null) line.put("starter", starterNames[starter.selectedItemPosition - 1])
            if (notes.text.isNotBlank()) line.put("notes", notes.text.toString().trim())
            val extras = extra.text.toString().split(',').map { it.trim() }.filter { it.isNotEmpty() }
            if (extras.size > 10 || extras.any { it.length > 200 }) { notice("Puedes agregar hasta 10 añadidos de 200 caracteres"); return@button }
            if (extras.isNotEmpty()) line.put("extras", JSONArray(extras))
            val surchargePerUnit = if (food && destination.selectedItemPosition == 1 && chosen.size == 2) surcharge else 0
            val hasPrice = product.has("price") && !product.isNull("price")
            line.put("displaySubtotal", ((if (hasPrice) product.getLong("price") else 0L) + surchargePerUnit) * count)
            line.put("displayPending", !hasPrice || extras.isNotEmpty())
            line.put("displayDetails", listOf("Cantidad: $count", chosen.joinToString(" + "), if (starter != null) starterNames[starter.selectedItemPosition - 1] else "", if (surchargePerUnit > 0) "Recargo ${pesos(surchargePerUnit)} c/u" else "", notes.text.toString(), extra.text.toString()).filter { it.isNotBlank() }.joinToString(" · "))
            if (editingIndex == null) cart.add(line) else cart[editingIndex] = line
            compose()
        }
        button("Cancelar") { compose() }
    }
    private fun saveOrder() {
        val target = table ?: return
        val id = UUID.randomUUID().toString(); val items = JSONArray()
        cart.forEach { line -> val copy = JSONObject(line.toString()); copy.remove("displayName"); copy.remove("displayDetails"); copy.remove("displaySubtotal"); copy.remove("displayPending"); items.put(copy) }
        val order = JSONObject().put("clientRequestId", id).put("clientCreatedAt", Instant.now().toString()).put("lines", items)
        if (target.isNull("attention_id")) order.put("tableId", target.getInt("id")).put("expectedAttentionId", JSONObject.NULL) else order.put("attentionId", target.getInt("attention_id"))
        store.saveOrder(id, order); cart.clear()
        Toast.makeText(this, "Guardado. La central aún debe confirmar la recepción.", Toast.LENGTH_LONG).show()
        queue(); sync()
    }
    private fun queue() {
        screen = "queue"; layout("Pedidos del teléfono", "Guardado en el teléfono no significa recibido por cocina.")
        val items = store.queued()
        if (items.isEmpty()) text("No hay pedidos guardados.")
        for (item in items.reversed()) {
            val payload = item.getJSONObject("payload")
            val state = item.getString("state")
            val catalog = JSONObject(store.prefs.getString("catalog", "{}") ?: "{}").optJSONArray("products") ?: JSONArray()
            val names = (0 until catalog.length()).map { catalog.getJSONObject(it) }.associate { it.getInt("id") to it.getString("name") }
            val lines = payload.getJSONArray("lines")
            val details = (0 until lines.length()).joinToString("\n") { i ->
                val line = lines.getJSONObject(i)
                val name = if (line.has("productId")) names[line.getInt("productId")] ?: "Producto #${line.getInt("productId")}" else line.optString("customName")
                "${line.getInt("quantity")} x $name" + if (line.has("notes")) " · ${line.getString("notes")}" else ""
            }
            val time = try { DateTimeFormatter.ofPattern("dd/MM HH:mm").withZone(ZoneId.systemDefault()).format(Instant.parse(item.getString("created"))) } catch (_: Exception) { item.getString("created") }
            text("$time · ${if (payload.has("tableId")) "Mesa ${payload.getInt("tableId")}" else "Atención #${payload.optInt("attentionId")}"}\n$details")
            text(item.getString("detail"), 15f).setTextColor(if (state == "received") Color.rgb(15, 105, 55) else Color.rgb(155, 65, 0))
            if (state == "error") button("Reintentar pedido") { store.update(item.getString("id"), "pending", "Pendiente de reintento"); queue(); sync() }
        }
        button("Sincronizar ahora") { sync() }; button("Volver") { home() }
    }
    override fun onBackPressed() { when (screen) { "product" -> compose(); "compose" -> compose(); "tables", "queue" -> home(); "pair" -> setup(); else -> super.onBackPressed() } }
    override fun onDestroy() { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback); handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
