package cl.restaurante.meseros

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

class Store(val context: Context) : SQLiteOpenHelper(context, "meseros.db", null, 1) {
    val prefs = context.getSharedPreferences("config", Context.MODE_PRIVATE)
    override fun onCreate(db: SQLiteDatabase) { db.execSQL("CREATE TABLE queue (id TEXT PRIMARY KEY, payload TEXT NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL, created TEXT NOT NULL)") }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
    fun saveOrder(id: String, payload: JSONObject) {
        writableDatabase.execSQL("INSERT OR REPLACE INTO queue VALUES (?, ?, 'pending', 'Guardado en el teléfono; aún no recibido', ?)", arrayOf(id, payload.toString(), payload.getString("clientCreatedAt")))
    }
    fun saveOrderWithState(id: String, payload: JSONObject, state: String, detail: String) {
        writableDatabase.execSQL("INSERT OR REPLACE INTO queue VALUES (?, ?, ?, ?, ?)", arrayOf(id, payload.toString(), state, detail, payload.getString("clientCreatedAt")))
    }
    fun removeOrder(id: String) {
        writableDatabase.execSQL("DELETE FROM queue WHERE id=?", arrayOf(id))
    }
    fun queued(): List<JSONObject> {
        val rows = mutableListOf<JSONObject>()
        readableDatabase.rawQuery("SELECT id,payload,state,detail,created FROM queue ORDER BY created", null).use { c ->
            while (c.moveToNext()) rows.add(JSONObject().put("id", c.getString(0)).put("payload", JSONObject(c.getString(1))).put("state", c.getString(2)).put("detail", c.getString(3)).put("created", c.getString(4)))
        }
        return rows
    }
    fun update(id: String, state: String, detail: String) { writableDatabase.execSQL("UPDATE queue SET state=?, detail=? WHERE id=?", arrayOf(state, detail, id)) }
    fun markOffline(id: String, payload: JSONObject) {
        payload.put("clientWasOffline", true)
        writableDatabase.execSQL("UPDATE queue SET payload=? WHERE id=? AND state='pending'", arrayOf(payload.toString(), id))
    }
    private fun key(): javax.crypto.SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("meseros-device", null) as? javax.crypto.SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder("meseros-device", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey()
    }
    fun saveToken(token: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key())
        prefs.edit().putString("token", Base64.encodeToString(cipher.iv + cipher.doFinal(token.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)).putBoolean("revoked", false).commit()
    }
    fun clearToken(revoked: Boolean = true) {
        prefs.edit().remove("token").putBoolean("revoked", revoked).commit()
    }
    fun isRevoked(): Boolean = prefs.getBoolean("revoked", false)
    fun token(): String? {
        val encoded = prefs.getString("token", null) ?: return null
        return try { val bytes = Base64.decode(encoded, Base64.NO_WRAP); val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12))); String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8) } catch (_: Exception) { null }
    }
}
