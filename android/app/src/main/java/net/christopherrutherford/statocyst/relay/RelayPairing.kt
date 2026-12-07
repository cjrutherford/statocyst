package net.christopherrutherford.statocyst.relay

import android.net.ssl.SSLSockets
import android.os.Build
import org.conscrypt.Conscrypt
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Timer
import java.util.TimerTask
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/** What the relay returned in message 6, after it has been checked against what this device proved. */
class Enrolled(val deviceId: String, val certDer: String, val caCertDer: String, val pinHex: String, val certNotAfter: String)

/**
 * Device pairing over TLS ALPN `statocyst-pair/1` (PROTOCOL.md sections 1 to 4). Mirrors the desktop client in
 * apps/desktop-electron/src/main/relay/pairing.ts, including error codes.
 *
 * TLS 1.3 only. The RFC 9266 exporter comes from the platform (`android.net.ssl.SSLSockets`, API 31+). Android 7-11
 * either lack TLS 1.3 (below API 29) or the exporter (API 29-30), so there a bundled Conscrypt provider is used for the
 * pairing socket only; it is instantiated here and never installed as a JCA provider.
 */
object RelayPairing {
    const val TIMEOUT_MS = 30_000L
    private const val EXPORTER_LABEL = "EXPORTER-Channel-Binding"
    private val HEX32 = Regex("^[0-9a-f]{32}$")
    private val ENROLL_ERRORS = setOf("bad_request", "csr_invalid", "csr_key_unsupported", "csr_key_mismatch")

    private val STATUS_ERRORS = mapOf(
        1 to RelayError("wrong_code", "The pairing code is wrong."),
        2 to RelayError("code_refused", "The pairing code was refused: it is locked, already used or expired."),
        3 to RelayError("protocol_error", "The relay reported a protocol error."),
    )
    private fun statusError(n: Int) = STATUS_ERRORS[n] ?: STATUS_ERRORS.getValue(3)

    /**
     * Messages 1 to 7 over an established, authenticated channel.
     * @param leafSpkiSha256 SHA-256 of the relay certificate's SPKI; must equal the identity that answered the code
     * @param cb RFC 9266 tls-exporter channel binding (32 bytes)
     * @param expectPin abort when the plugin presents a different identity than this already-trusted one
     */
    fun exchange(
        input: InputStream, output: OutputStream, leafSpkiSha256: ByteArray, cb: ByteArray, secret: String, lookup: String,
        deviceName: String, key: Enrollee, expectPin: ByteArray?,
    ): Enrolled {
        val initiator = Initiator(secret, cb, RelayCodes.sidFor(lookup), key.spkiSha256, expectPin)
        RelayFraming.write(output, initiator.msg1())

        val m2 = RelayFraming.read(input, RelayFraming.MAX_HANDSHAKE_FRAME)
        if (m2[0].toInt() == 4) throw statusError(if (m2.size > 1) m2[1].toInt() else 3)
        // Throws, and sends nothing, when Tb does not verify or the identity is not the pinned one.
        val (msg3, pin) = try {
            initiator.onMsg2(m2)
        } catch (e: PakeException) {
            throw if (e.identity) RelayError("pin_mismatch", "The relay identity does not match the one this device trusts.")
            else RelayError("wrong_code", "The pairing code is wrong, or the connection is being intercepted.")
        }
        if (!MessageDigest.isEqual(leafSpkiSha256, pin)) {
            throw RelayError("pin_mismatch", "The relay certificate does not belong to the plugin that answered the code.")
        }
        RelayFraming.write(output, msg3)

        val m4 = RelayFraming.read(input, RelayFraming.MAX_HANDSHAKE_FRAME)
        if (m4[0].toInt() != 4 || m4.size != 2) throw statusError(3)
        if (m4[1].toInt() != 0) throw statusError(m4[1].toInt())

        RelayFraming.write(output, byteArrayOf(5) + enrolmentJson(key, deviceName))
        return readEnrolment(input, key, pin)
    }

    /** The enrolment data every pairing mode sends: `{"name","csr"}` (PROTOCOL.md message 5 body). */
    fun enrolmentJson(key: Enrollee, deviceName: String): ByteArray =
        JSONObject().put("name", deviceName).put("csr", B64.encode(key.csr(deviceName))).toString().toByteArray()

    /** Reads the plugin's answer to enrolment (message 6 or 7) and checks it against `pin`. */
    fun readEnrolment(input: InputStream, key: Enrollee, pin: ByteArray, otMode: Boolean = false): Enrolled {
        val m = RelayFraming.read(input, RelayFraming.MAX_ENROLL_FRAME)
        // PROTOCOL.md section 9: a plugin without OT support answers `04|03` to the 0x10 request.
        if (otMode && m.isNotEmpty() && m[0].toInt() == 4) {
            throw RelayError("ot_rejected", "This server's Statocyst plugin does not support account pairing yet.")
        }
        val body = try { JSONObject(String(m, 1, m.size - 1, Charsets.UTF_8)) } catch (_: Exception) { throw statusError(3) }
        if (m[0].toInt() == 7) {
            val code = body.optString("code")
            val msg = body.optString("message")
            throw RelayError(
                if (otMode && code.startsWith("ot_")) "ot_rejected" else if (code in ENROLL_ERRORS) code else "protocol_error",
                "The relay refused enrolment" + if (msg.isNotEmpty()) ": $msg" else ".",
            )
        }
        if (m[0].toInt() != 6) throw statusError(3)

        val deviceId = body.optString("deviceId")
        val certDer = body.optString("deviceCert")
        val caCertDer = body.optString("deviceCaCert")
        val pinHex = body.optString("pluginSpkiSha256")
        if (!HEX32.matches(deviceId) || certDer.isEmpty() || caCertDer.isEmpty() || pinHex != hex(pin)) {
            throw RelayError("pin_mismatch", "The relay returned an identity that differs from the one it proved.")
        }
        val notAfter = try {
            val cert = CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(B64.decode(certDer))) as X509Certificate
            if (!MessageDigest.isEqual(Csr.sha256(cert.publicKey.encoded), key.spkiSha256)) throw IllegalStateException("key mismatch")
            body.optString("notAfter").ifEmpty { isoOf(cert.notAfter.time) }
        } catch (_: Exception) {
            throw RelayError("protocol_error", "The relay returned an unusable device certificate.")
        }
        return Enrolled(deviceId, certDer, caCertDer, pinHex, notAfter)
    }

    fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    fun unhex(s: String) = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }

    private fun isoOf(millis: Long): String = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
        .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(millis))

    /** Plain X509TrustManager view, so the socket-aware variants (and their handshake-session lookups) are not involved. */
    private class PlainTrust(private val d: X509TrustManager) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = d.checkClientTrusted(chain, authType)
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = d.checkServerTrusted(chain, authType)
        override fun getAcceptedIssuers(): Array<X509Certificate> = d.acceptedIssuers
    }

    internal fun mapError(e: Throwable): RelayError = when (e) {
        is RelayError -> e
        is SocketTimeoutException -> RelayError("timeout", "Pairing took too long.")
        is UnknownHostException, is ConnectException, is NoRouteToHostException ->
            RelayError("unreachable", "The relay could not be reached.")
        is SSLException -> RelayError("tls_failed", "The relay certificate or TLS handshake was rejected.")
        is SocketException ->
            if (e.message?.contains("closed", true) == true) RelayError("timeout", "Pairing took too long.")
            else RelayError("unreachable", "The relay could not be reached.")
        is RelayFraming.FrameException -> RelayError("protocol_error", "The relay closed the connection unexpectedly.")
        is java.io.IOException -> RelayError("protocol_error", "The relay closed the connection unexpectedly.")
        else -> RelayError("internal_error", "Pairing failed unexpectedly.")
    }

    /** Opens the TLS 1.3 / ALPN `statocyst-pair/1` connection and verifies chain, hostname, protocol and ALPN. */
    internal fun connect(host: String, dev: RelayDev, timeoutMs: Int): SSLSocket {
        val tm: TrustManager = PlainTrust(RelayTls.systemTrustManager(dev.extraCaPem))
        val bundled = Build.VERSION.SDK_INT < 31
        val ctx = if (bundled) SSLContext.getInstance("TLSv1.3", Conscrypt.newProvider()) else SSLContext.getInstance("TLSv1.3")
        ctx.init(null, arrayOf(tm), null)
        val target = dev.target(host)
        val raw = Socket()
        try {
            raw.connect(InetSocketAddress(InetAddress.getByName(target?.first ?: host), target?.second ?: 443), 10_000)
            raw.soTimeout = timeoutMs
            val socket = ctx.socketFactory.createSocket(raw, host, target?.second ?: 443, true) as SSLSocket
            socket.sslParameters = socket.sslParameters.apply { protocols = arrayOf("TLSv1.3") }
            if (Conscrypt.isConscrypt(socket)) {
                Conscrypt.setApplicationProtocols(socket, arrayOf(PAIR_ALPN))
            } else if (Build.VERSION.SDK_INT >= 29) {
                socket.sslParameters = socket.sslParameters.apply { applicationProtocols = arrayOf(PAIR_ALPN) }
            }
            socket.startHandshake()
            val leaf = socket.session.peerCertificates.firstOrNull() as? X509Certificate
            if (socket.session.protocol != "TLSv1.3" || leaf == null || !RelayTls.hostMatches(host, leaf)) {
                socket.close()
                throw RelayError("tls_failed", "The relay certificate or TLS handshake was rejected.")
            }
            val alpn = if (Conscrypt.isConscrypt(socket)) Conscrypt.getApplicationProtocol(socket) else socket.applicationProtocol
            if (alpn != PAIR_ALPN) {
                socket.close()
                throw RelayError("protocol_error", "The relay did not accept the pairing protocol.")
            }
            return socket
        } catch (e: Throwable) {
            try { raw.close() } catch (_: Exception) {}
            throw e
        }
    }

    /** RFC 9266 tls-exporter channel binding: label EXPORTER-Channel-Binding, empty context, 32 bytes. */
    internal fun channelBinding(socket: SSLSocket): ByteArray =
        if (Conscrypt.isConscrypt(socket)) {
            (Conscrypt.exportKeyingMaterial(socket, EXPORTER_LABEL, ByteArray(0), 32)
                ?: throw RelayError("tls_failed", "This device's TLS stack cannot provide channel binding."))
        } else if (Build.VERSION.SDK_INT >= 31 && SSLSockets.isSupportedSocket(socket)) {
            SSLSockets.exportKeyingMaterial(socket, EXPORTER_LABEL, ByteArray(0), 32)
                ?: throw RelayError("tls_failed", "This device's TLS stack cannot provide channel binding.")
        } else {
            throw RelayError("tls_failed", "This device's TLS stack cannot provide channel binding.")
        }

    /** Pairs and returns what the relay enrolled. Blocking: call off the main thread. Throws [RelayError]. */
    fun pair(host: String, secret: String, lookup: String, deviceName: String, key: Enrollee, dev: RelayDev, expectPin: ByteArray?, timeoutMs: Long = TIMEOUT_MS): Enrolled {
        var socket: SSLSocket? = null
        val timer = Timer("relay-pair-timeout", true)
        val timedOut = java.util.concurrent.atomic.AtomicBoolean(false)
        try {
            timer.schedule(object : TimerTask() {
                override fun run() { timedOut.set(true); try { socket?.close() } catch (_: Exception) {} }
            }, timeoutMs)
            val s = connect(host, dev, timeoutMs.toInt()).also { socket = it }
            val leaf = s.session.peerCertificates[0] as X509Certificate
            return exchange(s.inputStream, s.outputStream, RelayTls.spkiSha256(leaf), channelBinding(s), secret, lookup, deviceName, key, expectPin)
        } catch (e: Throwable) {
            android.util.Log.w("RelayPairing", "pairing failed", e)
            throw if (timedOut.get()) RelayError("timeout", "Pairing took too long.") else mapError(e)
        } finally {
            timer.cancel()
            try { socket?.close() } catch (_: Exception) {}
        }
    }
}
