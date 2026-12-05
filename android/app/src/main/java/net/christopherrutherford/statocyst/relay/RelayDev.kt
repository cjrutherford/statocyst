package net.christopherrutherford.statocyst.relay

import android.content.Context
import net.christopherrutherford.statocyst.BuildConfig
import org.json.JSONObject
import java.io.File

/**
 * Test-stack overrides, honored in debug builds only (BuildConfig.DEBUG); a release build ignores them entirely.
 * Mirrors the desktop devOverrides. A test pushes `files/relay-dev.json` into the app's files directory:
 *
 *     {"caPem": "-----BEGIN CERTIFICATE-----...", "resolve": {"abcde12345.tunnel.localtest": "10.0.2.2:18443"}}
 *
 * `caPem` is an extra trust root added to the system roots (a Pebble ACME root). `resolve` maps a relay host to
 * `ip` or `ip:port` for tunnel hosts that are not in DNS (the emulator reaches the host machine at 10.0.2.2).
 * TLS still uses the real host name for SNI, hostname verification and the pin.
 */
class RelayDev(val extraCaPem: String?, private val resolve: Map<String, Pair<String, Int?>>) {
    /** The address to connect to for [host], or null to use normal DNS and port 443. */
    fun target(host: String): Pair<String, Int?>? = resolve[host]

    companion object {
        val NONE = RelayDev(null, emptyMap())
        const val FILE = "relay-dev.json"

        fun parse(json: String): RelayDev = try {
            val o = JSONObject(json)
            val map = HashMap<String, Pair<String, Int?>>()
            o.optJSONObject("resolve")?.let { r ->
                r.keys().forEach { host ->
                    val v = r.getString(host)
                    val i = v.lastIndexOf(':')
                    map[host.lowercase()] = if (i > 0 && !v.contains("::")) v.substring(0, i) to v.substring(i + 1).toIntOrNull() else v to null
                }
            }
            RelayDev(o.optString("caPem").ifEmpty { null }, map)
        } catch (_: Exception) {
            NONE
        }

        fun load(context: Context): RelayDev {
            if (!BuildConfig.DEBUG) return NONE
            val f = File(context.filesDir, FILE)
            return if (f.isFile) parse(f.readText()) else NONE
        }
    }
}
