package net.christopherrutherford.statocyst.relay

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONObject

/** Everything needed to authenticate to the relay again. The private key never leaves the Keystore; only its [keyAlias] is stored. */
data class RelayIdentity(
    val relayHost: String,
    val deviceId: String,
    val deviceName: String,
    val keyAlias: String,
    /** Base64 DER of the device certificate. */
    val certDer: String,
    /** Base64 DER of the device CA. Informational only; never a trust root for the server. */
    val caCertDer: String,
    /** Hex SHA-256 of the plugin identity SPKI (the pin). */
    val pluginSpkiSha256: String,
    val pairedAt: String,
    val certNotAfter: String,
) {
    fun toJson(): String = JSONObject()
        .put("relayHost", relayHost).put("deviceId", deviceId).put("deviceName", deviceName).put("keyAlias", keyAlias)
        .put("deviceCert", certDer).put("deviceCaCert", caCertDer).put("pluginSpkiSha256", pluginSpkiSha256)
        .put("pairedAt", pairedAt).put("certNotAfter", certNotAfter).toString()

    companion object {
        fun fromJson(json: String): RelayIdentity? = try {
            val o = JSONObject(json)
            val id = RelayIdentity(
                o.getString("relayHost"), o.getString("deviceId"), o.getString("deviceName"), o.getString("keyAlias"),
                o.getString("deviceCert"), o.optString("deviceCaCert"), o.getString("pluginSpkiSha256"),
                o.optString("pairedAt"), o.optString("certNotAfter"),
            )
            if (id.relayHost.isEmpty() || id.keyAlias.isEmpty() || id.certDer.isEmpty() || id.pluginSpkiSha256.length != 64) null else id
        } catch (_: Exception) {
            null
        }
    }
}

/** Identity persistence in EncryptedSharedPreferences. Fails closed: with no usable encrypted store a pairing is refused, never saved in the clear. */
class RelayStore(private val context: Context) {
    private val lock = Any()
    private var prefs: SharedPreferences? = null

    private fun open(): SharedPreferences? = synchronized(lock) {
        prefs?.let { return it }
        val app = context.applicationContext
        fun create() = EncryptedSharedPreferences.create(
            app,
            NAME,
            MasterKey.Builder(app).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        prefs = try {
            create()
        } catch (first: Exception) {
            Log.w(TAG, "encrypted relay store unreadable; resetting it (unpaired)", first)
            try {
                app.deleteSharedPreferences(NAME)
                create()
            } catch (second: Exception) {
                Log.e(TAG, "encrypted relay store unavailable", second)
                null
            }
        }
        prefs
    }

    fun canSave(): Boolean = open() != null

    fun load(): RelayIdentity? = open()?.getString(KEY, null)?.let(RelayIdentity::fromJson)

    fun save(identity: RelayIdentity) {
        val p = open() ?: throw RelayError("storage_unavailable", "No secure credential storage is available, so the pairing cannot be saved.")
        if (!p.edit().putString(KEY, identity.toJson()).commit()) {
            throw RelayError("storage_unavailable", "The pairing could not be saved.")
        }
    }

    fun clear() {
        open()?.edit()?.remove(KEY)?.commit()
    }

    private companion object {
        const val NAME = "statocyst_relay_identity"
        const val KEY = "identity"
        const val TAG = "RelayStore"
    }
}
