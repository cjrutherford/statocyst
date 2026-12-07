package net.christopherrutherford.statocyst.relay

import android.content.Context
import android.util.Log
import java.security.SecureRandom

/** Owns the paired identities (one per relay host, most recently paired first) and a pinned mTLS configuration for each, for the process. */
object RelayService {
    private const val TAG = "RelayService"
    private val lock = Any()
    private lateinit var app: Context
    private lateinit var store: RelayStore
    private var loaded = false
    private var configs: Map<String, RelayTls.Config> = emptyMap()
    private var identities: List<RelayIdentity> = emptyList()
    private var pairing = false

    /** Called from the Application; no I/O here. */
    fun attach(context: Context) = synchronized(lock) {
        if (!::app.isInitialized) {
            app = context.applicationContext
            store = RelayStore(app)
        }
    }

    private fun ensureLoaded() = synchronized(lock) {
        if (::app.isInitialized && !loaded) { apply(store.load()); loaded = true }
    }

    /** The routing config for [host] (any case), or the most recently paired one when [host] is null. Null when unpaired or the Keystore key is gone. */
    fun config(host: String? = null): RelayTls.Config? {
        ensureLoaded()
        return synchronized(lock) { if (host == null) identities.firstOrNull()?.let { configs[it.relayHost] } else configs[host.lowercase()] }
    }

    /** The config that serves [url]'s host, if that host is paired. Request paths pick their identity through this. */
    fun configForUrl(url: String?): RelayTls.Config? {
        ensureLoaded()
        return synchronized(lock) { RelayRouting.selectHost(configs.keys, url)?.let { configs[it] } }
    }

    /** Applies [list]; an identity whose Keystore key is gone is dropped from memory (the stored record is left alone). */
    private fun apply(list: List<RelayIdentity>) {
        val live = ArrayList<RelayIdentity>()
        val built = LinkedHashMap<String, RelayTls.Config>()
        for (id in list) {
            try {
                val key = DeviceKey.load(id.keyAlias)
                if (key == null) {
                    Log.w(TAG, "paired identity for ${id.relayHost} has no Keystore key; treating as unpaired")
                    continue
                }
                built[id.relayHost.lowercase()] = RelayTls.Config(id, RelayDev.load(app), key.privateKey)
                live.add(id)
            } catch (e: Exception) {
                Log.w(TAG, "relay config unavailable for ${id.relayHost}", e)
            }
        }
        identities = live
        configs = built
    }

    /** Every paired identity, most recently paired first. */
    fun identities(): List<RelayIdentity> { ensureLoaded(); return synchronized(lock) { identities } }

    /** The most recently paired identity (the deprecated top-level status fields mirror it). */
    fun status(): RelayIdentity? = identities().firstOrNull()

    /** [list] with [id] first, replacing any entry for the same host. */
    private fun with(id: RelayIdentity): List<RelayIdentity> =
        listOf(id) + identities.filter { !it.relayHost.equals(id.relayHost, true) }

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
            val existing = identities().firstOrNull { it.relayHost == relayHost }
            val expectPin = existing?.let { RelayPairing.unhex(it.pluginSpkiSha256) }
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
            val next = synchronized(lock) { with(id) }
            store.save(next)
            synchronized(lock) { apply(next); loaded = true }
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
            val existing = identities().firstOrNull { it.relayHost == relayHost }
            val expectPin = existing?.let { RelayPairing.unhex(it.pluginSpkiSha256) }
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
            val next = synchronized(lock) { with(id) }
            store.save(next)
            synchronized(lock) { apply(next); loaded = true }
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

    /**
     * Removes the pairing for [host], or every pairing when [host] is null (the single-identity behavior callers relied on before
     * multi-host support). An unknown host is a no-op. Each removed identity's Keystore key is deleted.
     */
    fun unpair(host: String? = null) {
        val all = identities()
        val removed = if (host == null) all else all.filter { it.relayHost.equals(host.trim(), true) }
        if (host != null && removed.isEmpty()) return
        val next = all - removed.toSet()
        synchronized(lock) {
            if (next.isEmpty()) store.clear() else store.save(next)
            configs = configs.filterKeys { k -> next.any { it.relayHost.lowercase() == k } }
            identities = next
            loaded = true
        }
        removed.forEach { DeviceKey.delete(it.keyAlias) }
    }
}
