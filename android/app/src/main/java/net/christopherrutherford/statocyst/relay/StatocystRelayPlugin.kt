package net.christopherrutherford.statocyst.relay

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Statocyst Relay pairing for the web layer. `pair` and `unpair` resolve with the shape of the desktop bridge's
 * RelayResult / RelayStatus: `{ok: true, value: RelayStatus}` or `{ok: false, error: {code, message}}`, never a rejection
 * for an expected failure. `status` resolves a bare RelayStatus.
 */
@CapacitorPlugin(name = "StatocystRelay")
class StatocystRelayPlugin : Plugin() {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "relay-plugin").apply { isDaemon = true } }

    override fun load() {
        RelayService.attach(context)
    }

    @PluginMethod
    fun pair(call: PluginCall) {
        val host = call.getString("host") ?: ""
        val code = call.getString("code") ?: ""
        val deviceName = call.getString("deviceName") ?: ""
        io.execute {
            try {
                val id = RelayService.pair(host, code, deviceName)
                call.resolve(JSObject().put("ok", true).put("value", statusJson(RelayService.identities())))
            } catch (e: RelayError) {
                call.resolve(failure(e.code, e.message ?: ""))
            } catch (e: Exception) {
                call.resolve(failure("internal_error", "Pairing failed unexpectedly."))
            }
        }
    }

    /** Pairs through the signed-in account. Resolves with the rotated refresh token on success AND on failure after the grant. */
    @PluginMethod
    fun pairOt(call: PluginCall) {
        val host = call.getString("host") ?: ""
        val connectorId = call.getString("connectorId") ?: ""
        val refreshToken = call.getString("refreshToken") ?: ""
        val deviceName = call.getString("deviceName") ?: ""
        io.execute {
            try {
                val out = RelayService.pairOt(host, connectorId, refreshToken, deviceName)
                call.resolve(JSObject().put("ok", true).put("value", statusJson(RelayService.identities())).put("refreshToken", out.refreshToken))
            } catch (e: OtPairing.OtPairException) {
                val r = failure(e.error.code, e.error.message ?: "")
                e.refreshToken?.let { r.put("refreshToken", it) }
                call.resolve(r)
            } catch (e: Exception) {
                call.resolve(failure("internal_error", "Pairing failed unexpectedly."))
            }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        io.execute { call.resolve(statusJson(RelayService.identities())) }
    }

    @PluginMethod
    fun unpair(call: PluginCall) {
        io.execute {
            // `unpair({host})` removes one pairing; no host removes every pairing.
            RelayService.unpair(call.getString("host")?.takeIf { it.isNotBlank() })
            call.resolve(statusJson(RelayService.identities()))
        }
    }

    /** `createShare({serverId, itemId, expiresInHours?})` resolves `{ok, value: {id, url, expiresAt}}`. */
    @PluginMethod
    fun createShare(call: PluginCall) = share(call) {
        RelayShares.execute(context, "create", call.getString("serverId"), itemId = call.getString("itemId"), expiresInHours = hours(call), direct = isDirect(call))
    }

    /** `listShares({serverId})` resolves `{ok, value: ShareSummary[]}`. */
    @PluginMethod
    fun listShares(call: PluginCall) = share(call) {
        RelayShares.execute(context, "list", call.getString("serverId"), direct = isDirect(call))
    }

    /** `deleteShare({serverId, id})` resolves `{ok, value: null}`. */
    @PluginMethod
    fun deleteShare(call: PluginCall) = share(call) {
        RelayShares.execute(context, "delete", call.getString("serverId"), shareId = call.getString("id"), direct = isDirect(call))
    }

    /** `directShareInfo({serverId})` resolves `{ok, value: {enabled, baseUrl, reason}}`: direct sharing needs no relay pairing. */
    @PluginMethod
    fun directShareInfo(call: PluginCall) = share(call) { RelayShares.execute(context, "info", call.getString("serverId"), direct = true) }

    /** `mode: "direct"` selects Jellyfin's own public address instead of the relay. */
    private fun isDirect(call: PluginCall): Boolean = call.getString("mode") == "direct"

    /** An absent or null expiry means the plugin default; a non-integer value is passed as an invalid 0 so it is refused. */
    private fun hours(call: PluginCall): Int? {
        if (!call.data.has("expiresInHours") || call.data.isNull("expiresInHours")) return null
        return call.getInt("expiresInHours") ?: 0
    }

    private fun share(call: PluginCall, block: () -> JSONObject) {
        io.execute {
            val result = try {
                block()
            } catch (e: Exception) {
                RelayShares.failure("internal_error", "The share request failed unexpectedly.")
            }
            call.resolve(JSObject(result.toString()))
        }
    }

    companion object {
        fun failure(code: String, message: String): JSObject =
            JSObject().put("ok", false).put("error", JSObject().put("code", code).put("message", message))

        private fun hostJson(id: RelayIdentity): JSObject = JSObject()
            .put("relayHost", id.relayHost).put("deviceId", id.deviceId).put("deviceName", id.deviceName)
            .put("pluginSpkiSha256", id.pluginSpkiSha256).put("pairedAt", id.pairedAt).put("certNotAfter", id.certNotAfter)

        /** `hosts` lists every pairing; the deprecated top-level fields mirror the first (most recent) one. */
        fun statusJson(ids: List<RelayIdentity>): JSObject {
            val n = JSONObject.NULL
            val id = ids.firstOrNull()
            return JSObject()
                .put("hosts", org.json.JSONArray().also { arr -> ids.forEach { arr.put(hostJson(it)) } })
                .put("paired", id != null)
                .put("relayHost", id?.relayHost ?: n)
                .put("deviceId", id?.deviceId ?: n)
                .put("deviceName", id?.deviceName ?: n)
                .put("pluginSpkiSha256", id?.pluginSpkiSha256 ?: n)
                .put("pairedAt", id?.pairedAt ?: n)
                .put("certNotAfter", id?.certNotAfter ?: n)
        }
    }
}
