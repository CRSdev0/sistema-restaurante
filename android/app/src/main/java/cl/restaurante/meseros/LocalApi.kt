package cl.restaurante.meseros

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONObject
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class ApiFailure(val status: Int, message: String, val code: String = "") : Exception(message)
class LocalApi(private val context: Context, private val store: Store) {
    fun request(method: String, path: String, body: JSONObject? = null, authenticate: Boolean = true): String {
        val ip = store.prefs.getString("ip", "") ?: ""
        val parts = ip.split('.').mapNotNull { it.toIntOrNull() }
        require(parts.size == 4 && parts.all { it in 0..255 } && (parts[0] == 10 || parts[0] == 192 && parts[1] == 168 || parts[0] == 172 && parts[1] in 16..31)) { "Indica una dirección IPv4 privada de la red local" }
        val pin = (store.prefs.getString("fingerprint", "") ?: "").replace(":", "").replace(" ", "").uppercase()
        require(pin.matches(Regex("[0-9A-F]{64}"))) { "La huella de seguridad debe tener 64 caracteres hexadecimales" }
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val wifi = connectivity.allNetworks.firstOrNull { connectivity.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
            ?: throw ApiFailure(0, "Sin conexión Wi-Fi")
        val manager = object : X509TrustManager {
            override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) { throw java.security.cert.CertificateException("No se admiten clientes") }
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val cert = chain?.firstOrNull() ?: throw java.security.cert.CertificateException("Falta certificado")
                cert.checkValidity()
                val actual = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02X".format(it.toInt() and 255) }
                if (!MessageDigest.isEqual(actual.toByteArray(), pin.toByteArray())) throw java.security.cert.CertificateException("La huella de la central no coincide")
            }
        }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), SecureRandom()) }
        val port = store.prefs.getInt("port", 3443)
        val connection = wifi.openConnection(URL("https://$ip:$port$path")) as HttpsURLConnection
        connection.sslSocketFactory = ssl.socketFactory
        // La identidad del servidor se comprueba con la huella SHA-256 anterior.
        connection.hostnameVerifier = javax.net.ssl.HostnameVerifier { _, _ -> true }
        connection.connectTimeout = 5000; connection.readTimeout = 8000; connection.requestMethod = method
        connection.instanceFollowRedirects = false
        if (authenticate) connection.setRequestProperty("Authorization", "Device ${store.token() ?: throw ApiFailure(401, "Teléfono no vinculado")}")
        try {
            if (body != null) { connection.doOutput = true; connection.setRequestProperty("Content-Type", "application/json"); connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) } }
            val status = connection.responseCode
            val text = (if (status in 200..299) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            if (status !in 200..299) {
                val error = try { JSONObject(text).getJSONObject("error") } catch (_: Exception) { JSONObject() }
                throw ApiFailure(status, error.optString("message", "Error de la central ($status)"), error.optString("code"))
            }
            return text
        } finally { connection.disconnect() }
    }
    fun sync() {
        for (item in store.queued().filter { it.getString("state") in listOf("pending", "conflict") }) {
            try {
                val response = JSONObject(request("POST", "/api/orders", item.getJSONObject("payload")))
                val state = response.getString("status")
                when (state) {
                    "received", "duplicate", "reconciled" -> store.update(item.getString("id"), "received", "Recibido por la central · pedido #${response.optInt("orderId")}")
                    "conflict" -> store.update(item.getString("id"), "conflict", "Revisión en caja: ${response.optString("detail")}")
                    "discarded" -> store.update(item.getString("id"), "discarded", "Caja descartó el pedido pendiente")
                }
            } catch (e: ApiFailure) {
                if (e.status == 401 || e.code == "DEVICE_NOT_AUTHORIZED") {
                    store.clearToken(true)
                    throw e
                }
                if (e.status == 0 || e.status >= 500 || e.status == 429 || e.code == "DAY_NOT_OPEN") store.markOffline(item.getString("id"), item.getJSONObject("payload"))
                if (e.status in 400..499 && e.status != 429 && e.code != "DAY_NOT_OPEN") {
                    store.update(item.getString("id"), "error", "Requiere revisión: ${e.message}")
                    try {
                        val freshCatalog = request("GET", "/api/catalog")
                        store.prefs.edit().putString("catalog", freshCatalog).commit()
                    } catch (_: Exception) {}
                } else store.update(item.getString("id"), item.getString("state"), "No recibido: ${e.message}")
                return
            } catch (e: Exception) { store.markOffline(item.getString("id"), item.getJSONObject("payload")); store.update(item.getString("id"), item.getString("state"), "Sin conexión con la central; pendiente de envío"); throw e }
        }
    }
    fun ping(status: String = "online", activity: String = "") {
        if (store.token() == null) return
        val body = JSONObject().put("status", status)
        if (activity.isNotBlank()) body.put("activity", activity)
        request("POST", "/api/mobile/ping", body)
    }
}
