package net.christopherrutherford.statocyst.relay

import android.content.Context
import android.util.Log
import java.security.SecureRandom

/** Owns the paired identity and the pinned mTLS configuration for the process. */
object RelayService {
    private const val TAG = "RelayService"
    private val lock = Any()
    private lateinit var app: Context
    private lateinit var store: RelayStore
    private var loaded = false
    private var config: RelayTls.Config? = null
    private var identity: RelayIdentity? = null
    private var pairing = false

    /** Called from the Application; no I/O here. */
    fun attach(context: Context) = synchronized(lock) {
        if (!::app.isInitialized) {
            app = context.applicationContext
            store = RelayStore(app)
        }
    }

    /** The routing config, loaded lazily from the encrypted store. Null when unpaired or when the Keystore key is gone. */
    fun config(): RelayTls.Config? = synchronized(lock) {
        if (!::app.isInitialized) return null
        if (!loaded) { apply(store.load()); loaded = true }
        config
    }

    private fun apply(id: RelayIdentity?) {
        identity = id
        config = null
        if (id == null) return
        try {
            val key = DeviceKey.load(id.keyAlias)
            if (key == null) {
                Log.w(TAG, "paired identity has no Keystore key; treating as unpaired")
                identity = null
                return
            }
            config = RelayTls.Config(id, RelayDev.load(app), key.privateKey)
        } catch (e: Exception) {
            Log.w(TAG, "relay config unavailable", e)
            identity = null
        }
    }

    fun status(): RelayIdentity? { config(); return synchronized(lock) { identity } }

    private fun newAlias() = "statocyst_relay_" + ByteArray(6).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    /** Blocking. Throws [RelayError]. */
    fun pair(host: String, code: String, deviceName: String): RelayIdentity {
        synchronized(lock) {
            if (!::app.isInitialized) throw RelayError("internal_error", "The relay is not initialised.")
            if (pairing) throw RelayError("invalid_input", "A pairing is already in progress.")
            pairing = true
        }
        var alias: String? = null
        try {
            if (!store.canSave()) throw RelayError("storage_unavailable", "No secure credential storage is available, so the pairing cannot be saved.")
            val relayHost = RelayCodes.normalizeRelayHost(host)
            val (lookup, secret) = RelayCodes.normalizePairingCode(code)
            val name = deviceName.trim()
            if (name.length < 1 || name.length > 64) throw RelayError("invalid_input", "The device name must be 1 to 64 characters.")
            // Re-pairing the same relay must prove the identity this device already trusts.
            val existing = status()
            val expectPin = existing?.takeIf { it.relayHost == relayHost }?.let { RelayPairing.unhex(it.pluginSpkiSha256) }
            val key = try {
                DeviceKey.generate(newAlias().also { alias = it })
            } catch (e: Exception) {
                throw RelayError("internal_error", "The device key could not be created.")
            }
            val enrolled = RelayPairing.pair(relayHost, secret, lookup, name, key, RelayDev.load(app), expectPin)
            val id = RelayIdentity(
                relayHost, enrolled.deviceId, name, key.alias, enrolled.certDer, enrolled.caCertDer, enrolled.pinHex,
                java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                    .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date()),
                enrolled.certNotAfter,
            )
            store.save(id)
            synchronized(lock) { apply(id); loaded = true }
            existing?.keyAlias?.takeIf { it != id.keyAlias }?.let(DeviceKey::delete)
            alias = null
            Log.i(TAG, "relay paired host=${id.relayHost}")
            return id
        } finally {
            alias?.let(DeviceKey::delete) // a failed attempt leaves no key behind
            synchronized(lock) { pairing = false }
        }
    }

    /**
     * Pairs through the signed-in Statocyst account. Blocking. The renderer's single-flight lock passes the refresh token in and
     * persists the rotated one from [OtPairing.Outcome] or [OtPairing.OtPairException].
     */
    fun pairOt(host: String, connectorId: String, refreshToken: String, deviceName: String): OtPairing.Outcome {
        synchronized(lock) {
            if (!::app.isInitialized) throw OtPairing.OtPairException(RelayError("internal_error", "The relay is not initialised."), null)
            if (pairing) throw OtPairing.OtPairException(RelayError("invalid_input", "A pairing is already in progress."), null)
            pairing = true
        }
        var alias: String? = null
        try {
            if (!store.canSave()) throw RelayError("storage_unavailable", "No secure credential storage is available, so the pairing cannot be saved.")
            val relayHost = RelayCodes.normalizeRelayHost(host)
            val name = deviceName.trim()
            if (name.length < 1 || name.length > 64) throw RelayError("invalid_input", "The device name must be 1 to 64 characters.")
            if (!Regex("^[a-zA-Z0-9]{4,32}$").matches(connectorId) || !relayHost.startsWith(connectorId.lowercase() + ".")) {
                throw RelayError("invalid_input", "The connector does not match the server address.")
            }
            val existing = status()
            val expectPin = existing?.takeIf { it.relayHost == relayHost }?.let { RelayPairing.unhex(it.pluginSpkiSha256) }
            val key = try {
                DeviceKey.generate(newAlias().also { alias = it })
            } catch (e: Exception) {
                throw RelayError("internal_error", "The device key could not be created.")
            }
            val outcome = OtPairing.pair(relayHost, connectorId, refreshToken, name, key, RelayDev.load(app), OAUTH_BASE_OVERRIDE ?: OtPairing.DEFAULT_OAUTH_BASE, expectPin)
            val enrolled = outcome.enrolled
            val id = RelayIdentity(
                relayHost, enrolled.deviceId, name, key.alias, enrolled.certDer, enrolled.caCertDer, enrolled.pinHex,
                java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                    .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date()),
                enrolled.certNotAfter,
            )
            store.save(id)
            synchronized(lock) { apply(id); loaded = true }
            existing?.keyAlias?.takeIf { it != id.keyAlias }?.let(DeviceKey::delete)
            alias = null
            Log.i(TAG, "relay paired (account) host=${id.relayHost}")
            return outcome
        } catch (e: OtPairing.OtPairException) {
            throw e
        } catch (e: RelayError) {
            throw OtPairing.OtPairException(e, null)
        } finally {
            alias?.let(DeviceKey::delete)
            synchronized(lock) { pairing = false }
        }
    }

    /** Dev and staging only: set from a debug build to point at another OT. Null in release. */
    @Volatile var OAUTH_BASE_OVERRIDE: String? = null

    fun unpair() {
        val old = status()
        synchronized(lock) {
            store.clear()
            config = null
            identity = null
            loaded = true
        }
        old?.keyAlias?.let(DeviceKey::delete)
    }
}
