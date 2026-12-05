package net.christopherrutherford.statocyst.relay

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

class RelayFramingTest {
    private fun header(n: Long) = byteArrayOf((n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte())
    private fun rejects(block: () -> Unit) = try { block(); fail("expected FrameException") } catch (_: RelayFraming.FrameException) {}

    @Test fun roundTrip() {
        val payload = ByteArray(65) { it.toByte() }
        val out = ByteArrayOutputStream(); RelayFraming.write(out, payload)
        assertEquals(69, out.size())
        assertArrayEquals(payload, RelayFraming.read(ByteArrayInputStream(out.toByteArray())))
    }

    @Test fun lengthLimitsHandshake() {
        assertEquals(1, RelayFraming.checkedLength(header(1), 256))
        assertEquals(256, RelayFraming.checkedLength(header(256), 256))
        rejects { RelayFraming.checkedLength(header(0), 256) }
        rejects { RelayFraming.checkedLength(header(257), 256) }
        rejects { RelayFraming.checkedLength(header(0xffffffffL), 256) }
    }

    @Test fun lengthLimitsEnroll() {
        assertEquals(16384, RelayFraming.checkedLength(header(16384), RelayFraming.MAX_ENROLL_FRAME))
        rejects { RelayFraming.checkedLength(header(16385), RelayFraming.MAX_ENROLL_FRAME) }
    }

    @Test fun oversizeRejectedBeforePayloadIsRead() {
        // Only the header is present; a reader that awaited the payload would hit EOF instead of a length error.
        rejects { RelayFraming.read(ByteArrayInputStream(header(300)), 256) }
    }

    @Test fun truncatedAndEncodeBounds() {
        rejects { RelayFraming.read(ByteArrayInputStream(header(10) + ByteArray(3))) }
        rejects { RelayFraming.encode(ByteArray(0)) }
        rejects { RelayFraming.encode(ByteArray(16385)) }
    }

    @Test fun codeNormalisation() {
        assertEquals("K7QD" to "M2X9PW", RelayCodes.normalizePairingCode("k7qd-m2x9pw"))
        assertEquals("K7QD" to "M2X9PW", RelayCodes.normalizePairingCode(" K7QD M2X9PW "))
        assertEquals("0011" to "110011", RelayCodes.normalizePairingCode("OOII-LL0011"))
        for (bad in listOf("", "K7QD-M2X9P", "K7QD-M2X9PWW", "K7QD-M2X9PU", "K7QD_M2X9PW")) {
            try { RelayCodes.normalizePairingCode(bad); fail(bad) } catch (e: RelayError) { assertEquals("invalid_input", e.code) }
        }
    }

    @Test fun hostNormalisation() {
        assertEquals("abcde12345.tunnel.example.net", RelayCodes.normalizeRelayHost("https://ABCDE12345.tunnel.example.net/"))
        for (bad in listOf("", "localhost", "10.0.0.1", "host.example:8443", "a.b/c", "-a.example.com")) {
            try { RelayCodes.normalizeRelayHost(bad); fail(bad) } catch (e: RelayError) { assertEquals("invalid_input", e.code) }
        }
    }

    @Test fun sidMatchesSpec() {
        val sid = RelayCodes.sidFor("K7QD")
        assertEquals(16, sid.size)
        val expect = java.security.MessageDigest.getInstance("SHA-256").digest("statocyst-relay/pair/sid/v1K7QD".toByteArray()).copyOf(16)
        assertArrayEquals(expect, sid)
    }

    @Test fun base64() {
        for (n in 0..40) {
            val d = ByteArray(n) { (it * 7 + 3).toByte() }
            assertEquals(java.util.Base64.getEncoder().encodeToString(d), B64.encode(d))
            assertArrayEquals(d, B64.decode(B64.encode(d)))
        }
        try { B64.decode("a*bc"); fail() } catch (_: IllegalArgumentException) {}
    }
}
