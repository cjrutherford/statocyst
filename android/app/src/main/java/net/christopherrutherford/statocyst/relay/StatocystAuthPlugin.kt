package net.christopherrutherford.statocyst.relay

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.util.concurrent.Executors

/** Secure storage for the Statocyst account refresh token (the access token stays in the WebView's memory). */
@CapacitorPlugin(name = "StatocystAuth")
class StatocystAuthPlugin : Plugin() {
    private val io = Executors.newSingleThreadExecutor()
    private val store by lazy { AuthStore(context) }

    @PluginMethod
    fun available(call: PluginCall) { io.execute { call.resolve(JSObject().put("available", store.available())) } }

    @PluginMethod
    fun getRefreshToken(call: PluginCall) {
        io.execute { call.resolve(JSObject().put("token", store.get() ?: JSONObject.NULL)) }
    }

    @PluginMethod
    fun setRefreshToken(call: PluginCall) {
        val token = call.getString("token")
        io.execute { call.resolve(JSObject().put("ok", store.set(token))) }
    }
}
