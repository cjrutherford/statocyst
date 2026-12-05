package net.christopherrutherford.statocyst.relay

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.EOFException
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Runs the real initiator against a scripted in-process plugin over loopback sockets. */
class RelayPairingExchangeTest {
    private val secret = "M2X9PW"
    private val lookup = "K7QD"
    private val cb = ByteArray(32) { it.toByte() }
    private val pluginSpki = ByteArray(32) { (it * 3).toByte() }

    private class Plugin(var tamperTb: Boolean = false, var firstReply: ByteArray? = null, var finalReply: ((Enrollee, ByteArray) -> ByteArray)? = null,
                         var status: Int = 0, var pinInReply: String? = null)

    private class Outcome(val receivedMsg3: AtomicBoolean = AtomicBoolean(false), val receivedMsg5: AtomicBoolean = AtomicBoolean(false), val error: AtomicReference<Throwable?> = AtomicReference(null))

    private fun run(plugin: Plugin, leaf: ByteArray = pluginSpki, expectPin: ByteArray? = null, name: String = "Pixel", e: Enrollee = TestCerts.JvmEnrollee()): Pair<Result<Enrolled>, Outcome> {
        val out = Outcome()
        ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()).use { server ->
            val t = Thread {
                try {
                    server.accept().use { s ->
                        val i = s.getInputStream(); val o = s.getOutputStream()
                        val m1 = RelayFraming.read(i)
                        val reply = plugin.firstReply
                        if (reply != null) { RelayFraming.write(o, reply); return@use }
                        val rsp = Responder(secret, cb, RelayCodes.sidFor(lookup), pluginSpki)
                        val m2 = rsp.onMsg1(m1)
                        if (plugin.tamperTb) m2[96] = (m2[96].toInt() xor 1).toByte()
                        RelayFraming.write(o, m2)
                        val m3 = try { RelayFraming.read(i) } catch (_: RelayFraming.FrameException) { return@use } // EOF: client never sent it
                        out.receivedMsg3.set(true)
                        rsp.onMsg3(m3)
                        RelayFraming.write(o, byteArrayOf(4, plugin.status.toByte()))
                        if (plugin.status != 0) return@use
                        val m5 = RelayFraming.read(i, RelayFraming.MAX_ENROLL_FRAME)
                        out.receivedMsg5.set(true)
                        assertEquals(5, m5[0].toInt())
                        val csrB64 = JSONObject(String(m5, 1, m5.size - 1)).getString("csr")
                        RelayFraming.write(o, plugin.finalReply!!(e, B64.decode(csrB64)))
                    }
                } catch (_: Throwable) { /* the client side decides the outcome */ }
            }.apply { isDaemon = true; start() }
            val socket = Socket(java.net.InetAddress.getLoopbackAddress(), server.localPort)
            socket.soTimeout = 5000
            val res = socket.use { runCatching { RelayPairing.exchange(it.getInputStream(), it.getOutputStream(), leaf, cb, secret, lookup, name, e, expectPin) } }
            t.join(3000)
            return res to out
        }
    }

    private fun success(pin: String? = null): (Enrollee, ByteArray) -> ByteArray = { e, csr ->
        assertNotNull(csr)
        val pair = (e as TestCerts.JvmEnrollee).pair
        val cert = TestCerts.selfSigned(pair, "device")
        val body = JSONObject().put("deviceId", "0123456789abcdef0123456789abcdef").put("deviceCert", B64.encode(cert.encoded))
            .put("deviceCaCert", B64.encode(cert.encoded)).put("pluginSpkiSha256", pin ?: RelayPairing.hex(pluginSpki)).put("notAfter", "2027-12-03T00:00:00.000Z")
        byteArrayOf(6) + body.toString().toByteArray()
    }

    private fun code(r: Result<Enrolled>): String = (r.exceptionOrNull() as? RelayError)?.code ?: "no-error:${r.exceptionOrNull()}"

    @Test fun happyPath() {
        val (r, o) = run(Plugin(finalReply = success()))
        val enrolled = r.getOrThrow()
        assertEquals("0123456789abcdef0123456789abcdef", enrolled.deviceId)
        assertEquals(RelayPairing.hex(pluginSpki), enrolled.pinHex)
        assertEquals("2027-12-03T00:00:00.000Z", enrolled.certNotAfter)
        assertTrue(o.receivedMsg3.get() && o.receivedMsg5.get())
    }

    @Test fun tbFailureNeverSendsMsg3() {
        val (r, o) = run(Plugin(tamperTb = true))
        assertEquals("wrong_code", code(r))
        assertFalse(o.receivedMsg3.get())
    }

    @Test fun expectedPinMismatchAbortsBeforeMsg3() {
        val (r, o) = run(Plugin(finalReply = success()), expectPin = ByteArray(32) { 9 })
        assertEquals("pin_mismatch", code(r))
        assertFalse(o.receivedMsg3.get())
    }

    @Test fun matchingExpectedPinProceeds() {
        assertTrue(run(Plugin(finalReply = success()), expectPin = pluginSpki).first.isSuccess)
    }

    @Test fun leafCertThatIsNotThePluginIdentityAbortsBeforeMsg3() {
        val (r, o) = run(Plugin(finalReply = success()), leaf = ByteArray(32) { 1 })
        assertEquals("pin_mismatch", code(r))
        assertFalse(o.receivedMsg3.get())
    }

    @Test fun codeRefusedInPlaceOfMsg2() {
        for ((status, err) in mapOf(1 to "wrong_code", 2 to "code_refused", 3 to "protocol_error", 9 to "protocol_error")) {
            assertEquals(err, code(run(Plugin(firstReply = byteArrayOf(4, status.toByte()))).first))
        }
    }

    @Test fun confirmationStatusErrors() {
        assertEquals("wrong_code", code(run(Plugin(status = 1)).first))
        assertEquals("code_refused", code(run(Plugin(status = 2)).first))
    }

    @Test fun enrolmentErrorsAreMapped() {
        fun err(c: String): (Enrollee, ByteArray) -> ByteArray = { _, _ -> byteArrayOf(7) + JSONObject().put("code", c).put("message", "nope").toString().toByteArray() }
        for (c in listOf("bad_request", "csr_invalid", "csr_key_unsupported", "csr_key_mismatch")) assertEquals(c, code(run(Plugin(finalReply = err(c))).first))
        assertEquals("protocol_error", code(run(Plugin(finalReply = err("weird"))).first))
    }

    @Test fun replyPinThatDiffersFromTheProvenOneIsRejected() {
        assertEquals("pin_mismatch", code(run(Plugin(finalReply = success(pin = "00".repeat(32)))).first))
    }

    @Test fun deviceCertForAnotherKeyIsRejected() {
        val other = TestCerts.JvmEnrollee()
        val reply: (Enrollee, ByteArray) -> ByteArray = { _, _ -> success().invoke(other, ByteArray(0)) }
        assertEquals("protocol_error", code(run(Plugin(finalReply = reply)).first))
    }

    @Test fun oversizedHandshakeFrameIsRejected() {
        val big = ByteArray(300) { 2 }
        val (r, _) = run(Plugin(firstReply = big))
        assertEquals("FrameException", r.exceptionOrNull()?.javaClass?.simpleName)
    }
}
