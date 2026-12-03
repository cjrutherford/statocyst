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
                call.resolve(JSObject().put("ok", true).put("value", statusJson(id)))
            } catch (e: RelayError) {
                call.resolve(failure(e.code, e.message ?: ""))
            } catch (e: Exception) {
                call.resolve(failure("internal_error", "Pairing failed unexpectedly."))
            }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        io.execute { call.resolve(statusJson(RelayService.status())) }
    }

    @PluginMethod
    fun unpair(call: PluginCall) {
        io.execute {
            RelayService.unpair()
            call.resolve(statusJson(null))
        }
    }

    companion object {
        fun failure(code: String, message: String): JSObject =
            JSObject().put("ok", false).put("error", JSObject().put("code", code).put("message", message))

        fun statusJson(id: RelayIdentity?): JSObject {
            val n = JSONObject.NULL
            return JSObject()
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
