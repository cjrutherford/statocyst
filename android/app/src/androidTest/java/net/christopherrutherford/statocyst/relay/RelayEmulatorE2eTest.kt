package net.christopherrutherford.statocyst.relay

import android.net.Uri
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.test.platform.app.InstrumentationRegistry
import net.christopherrutherford.statocyst.jellyfin.JellyfinSession
import net.christopherrutherford.statocyst.jellyfin.JellyfinSessions
import org.json.JSONObject
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runners.MethodSorters
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket

/**
 * Emulator end-to-end against the local relay stack (scripts/relay-android-e2e.sh). Skipped unless the
 * instrumentation arguments below are present, so the normal androidTest suite is unaffected.
 *
 *   relayHost      tunnel host, e.g. abcde12345.tunnel.localtest
 *   relayResolve   ip:port the emulator reaches that host at (10.0.2.2:<forwarder port>)
 *   relayCaPemB64  base64 of the Pebble root PEM
 *   relayCode      an armed pairing code
 *   relayPin       optional expected plugin SPKI SHA-256 (hex)
 *   jfUserId, jfToken, audioItemId   Jellyfin session and an audio item
 */
@UnstableApi
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class RelayEmulatorE2eTest {
    private val args = InstrumentationRegistry.getArguments()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun arg(k: String) = args.getString(k) ?: ""
    private val host get() = arg("relayHost")
    private val base get() = "https://$host"

    @Before
    fun requireStack() {
        assumeTrue("relay e2e args not provided", host.isNotEmpty() && arg("relayCode").isNotEmpty())
        if (!ready) {
            ready = true
            java.io.File(context.filesDir, RelayDev.FILE).writeText(
                JSONObject()
                    .put("caPem", String(Base64.decode(arg("relayCaPemB64"), Base64.DEFAULT)))
                    .put("resolve", JSONObject().put(host, arg("relayResolve")))
                    .toString(),
            )
            RelayService.attach(context)
            RelayService.unpair()
            savedSessions = JellyfinSessions.all(context)
        }
    }

    @Test
    fun t1_pairsWithAdminArmedCode() {
        Log.i(TAG, "SDK_INT=${Build.VERSION.SDK_INT}; exporter path: " + if (Build.VERSION.SDK_INT >= 31) "platform android.net.ssl.SSLSockets" else "bundled Conscrypt")
        assertTrue("this image must use the platform exporter path", Build.VERSION.SDK_INT >= 31)
        val id = RelayService.pair(host, arg("relayCode"), "emulator-e2e")
        assertEquals(host, id.relayHost)
        assertTrue(id.pluginSpkiSha256.matches(Regex("[0-9a-f]{64}")))
        arg("relayPin").takeIf { it.isNotEmpty() }?.let { assertEquals(it, id.pluginSpkiSha256) }
        assertEquals(id.deviceId, RelayService.status()?.deviceId)
        assertNotNull(DeviceKey.load(id.keyAlias))
        alias = id.keyAlias
        JellyfinSessions.clear(context)
        JellyfinSessions.save(context, JellyfinSession("e2e-server", base, arg("jfUserId"), arg("jfToken")))
    }

    @Test
    fun t2_authenticatedApiCallOverMtls() {
        // The app's own authenticated opener (Authorization: MediaBrowser ... Token=...), routed over the pinned mTLS.
        val c = net.christopherrutherford.statocyst.jellyfin.JellyfinAuth.open("$base/Users/Me", arg("jfToken"))
        assertEquals(200, c.responseCode)
        val body = c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
        assertEquals(arg("jfUserId"), JSONObject(body).getString("Id"))
        c.disconnect()
    }

    @Test
    fun t3_media3RangeFetch() {
        val url = "$base/Audio/${arg("audioItemId")}/stream?static=true&api_key=${arg("jfToken")}"
        val src = RelayRouting.httpDataSourceFactory().createDataSource()
        val len = src.open(DataSpec.Builder().setUri(Uri.parse(url)).setPosition(100).setLength(1024).build())
        val hdr = src.responseHeaders.entries.associate { it.key.lowercase() to it.value.joinToString() }
        val buf = ByteArray(2048)
        var total = 0
        while (true) {
            val n = src.read(buf, 0, buf.size)
            if (n < 0) break
            total += n
        }
        src.close()
        Log.i(TAG, "media3 range: len=$len read=$total content-range=${hdr["content-range"]}")
        assertEquals(1024, total)
        assertTrue("Content-Range expected (206): $hdr", hdr["content-range"]?.startsWith("bytes 100-1123/") == true)
    }

    @Test
    fun t4_shareCreateThenAnonymousTapPage() {
        val r = RelayShares.execute(context, "create", "e2e-server", itemId = arg("audioItemId"), expiresInHours = 24)
        assertTrue(r.toString(), r.getBoolean("ok"))
        val v = r.getJSONObject("value")
        val url = v.getString("url")
        assertTrue(url, url.startsWith("$base/s/"))
        // Anonymous: no client certificate, system roots plus the dev CA only. The host is not in DNS, so dial the
        // forwarder but keep SNI and hostname verification on the real name.
        val ctx = SSLContext.getInstance("TLS").apply { init(null, arrayOf(RelayTls.systemTrustManager(String(Base64.decode(arg("relayCaPemB64"), Base64.DEFAULT)))), null) }
        val (ip, port) = arg("relayResolve").let { it.substringBeforeLast(':') to it.substringAfterLast(':').toInt() }
        val raw = Socket().apply { connect(InetSocketAddress(ip, port), 10_000); soTimeout = 20_000 }
        val s = ctx.socketFactory.createSocket(raw, host, port, true) as SSLSocket
        s.startHandshake()
        s.outputStream.write("GET ${Uri.parse(url).path} HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n\r\n".toByteArray())
        val resp = s.inputStream.readBytes().toString(Charsets.UTF_8)
        s.close()
        Log.i(TAG, "anonymous tap page: " + resp.lineSequence().first())
        assertTrue(resp.take(40), resp.startsWith("HTTP/1.1 200"))
        assertTrue("tap marker", resp.contains("data-mode=\"tap\""))
        // The same anonymous path must not reach the API.
        val api = Socket().apply { connect(InetSocketAddress(ip, port), 10_000); soTimeout = 20_000 }
        val s2 = ctx.socketFactory.createSocket(api, host, port, true) as SSLSocket
        s2.startHandshake()
        val got = try {
            s2.outputStream.write("GET /System/Info/Public HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n\r\n".toByteArray())
            s2.inputStream.readBytes().size
        } catch (_: Exception) { 0 }
        s2.close()
        assertEquals("anonymous API access must yield no HTTP response", 0, got)
    }

    @Test
    fun t5_wrongCodeThenUnpair() {
        val before = RelayService.status()!!
        val e = try {
            RelayService.pair(host, "ZZZZ-ZZZZZZ", "emulator-e2e-2"); null
        } catch (e: RelayError) { e }
        assertNotNull("wrong code must fail", e)
        Log.i(TAG, "wrong code -> ${e!!.code}")
        assertTrue(e.code, e.code in setOf("wrong_code", "code_refused"))
        // The failed attempt leaves the existing pairing and its key intact.
        assertEquals(before.keyAlias, RelayService.status()?.keyAlias)
        assertNotNull(DeviceKey.load(before.keyAlias))
        RelayService.unpair()
        assertNull(RelayService.status())
        assertNull(RelayService.config())
        assertNull("Keystore alias deleted", DeviceKey.load(before.keyAlias))
    }

    companion object {
        private const val TAG = "RelayE2e"
        private var ready = false
        private var alias: String? = null
        private var savedSessions: List<JellyfinSession> = emptyList()

        @AfterClass
        @JvmStatic
        fun cleanup() {
            if (!ready) return
            val ctx = InstrumentationRegistry.getInstrumentation().targetContext
            RelayService.unpair()
            java.io.File(ctx.filesDir, RelayDev.FILE).delete()
            JellyfinSessions.clear(ctx)
            savedSessions.forEach { JellyfinSessions.save(ctx, it) }
        }
    }
}
