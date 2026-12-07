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

/** Serialisation of the stored identity set, kept free of Android types so it can be unit tested. */
object RelayIdentities {
    /**
     * The stored identities, most recently paired first, one per host. [listJson] is the multi-host record; [legacyJson] is the
     * single-identity record written before multi-host support, used only when no list has been saved yet. The migrated entry
     * keeps its Keystore alias.
     */
    fun parse(listJson: String?, legacyJson: String?): List<RelayIdentity> {
        val parsed = if (listJson != null) {
            try {
                val arr = org.json.JSONArray(listJson)
                (0 until arr.length()).mapNotNull { RelayIdentity.fromJson(arr.optString(it)) }
            } catch (_: Exception) {
                emptyList()
            }
        } else {
            listOfNotNull(legacyJson?.let(RelayIdentity::fromJson))
        }
        return parsed.distinctBy { it.relayHost.lowercase() }
    }

    fun serialize(identities: List<RelayIdentity>): String =
        org.json.JSONArray().also { arr -> identities.forEach { arr.put(it.toJson()) } }.toString()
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

    /** Every stored identity, most recently paired first. A legacy single-identity record loads as a one-entry list. */
    fun load(): List<RelayIdentity> {
        val p = open() ?: return emptyList()
        return RelayIdentities.parse(p.getString(KEY_LIST, null), p.getString(KEY, null))
    }

    /** Replaces the stored set (and drops the legacy record). An empty set clears the store. */
    fun save(identities: List<RelayIdentity>) {
        val p = open() ?: throw RelayError("storage_unavailable", "No secure credential storage is available, so the pairing cannot be saved.")
        val ok = if (identities.isEmpty()) p.edit().remove(KEY_LIST).remove(KEY).commit()
        else p.edit().putString(KEY_LIST, RelayIdentities.serialize(identities)).remove(KEY).commit()
        if (!ok) throw RelayError("storage_unavailable", "The pairing could not be saved.")
    }

    fun clear() {
        open()?.edit()?.remove(KEY_LIST)?.remove(KEY)?.commit()
    }

    private companion object {
        const val NAME = "statocyst_relay_identity"
        /** Legacy single-identity record; read for migration, removed on the next save. */
        const val KEY = "identity"
        const val KEY_LIST = "identities"
        const val TAG = "RelayStore"
    }
}
