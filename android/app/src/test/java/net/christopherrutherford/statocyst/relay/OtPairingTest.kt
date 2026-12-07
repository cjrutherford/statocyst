package net.christopherrutherford.statocyst.relay

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class OtPairingTest {
    private fun code(block: () -> Unit): String = try { block(); fail("expected RelayError"); "" } catch (e: RelayError) { e.code }

    @Test fun encodesTheOtRequestFrame() {
        val enrol = JSONObject().put("name", "Pixel").put("csr", "QUJD").toString().toByteArray()
        val frame = OtWire.encodeAuth("a.b.c", enrol)
        assertEquals(0x10, frame[0].toInt())
        val body = JSONObject(String(frame, 1, frame.size - 1, Charsets.UTF_8))
        assertEquals("a.b.c", body.getString("assertion"))
        assertEquals("Pixel", body.getString("name"))
        assertEquals("QUJD", body.getString("csr"))
        assertEquals(3, body.length())
    }

    @Test fun refusesAnOversizedRequest() {
        val enrol = JSONObject().put("name", "x").put("csr", "A".repeat(20_000)).toString().toByteArray()
        assertEquals("protocol_error", code { OtWire.encodeAuth("jwt", enrol) })
    }

    @Test fun grantBodyCarriesTheBindingAndConnector() {
        val body = OtPairing.grantBody("rt value", "abc123", "Yg-_")
        val fields = body.split("&").associate { it.substringBefore("=") to java.net.URLDecoder.decode(it.substringAfter("="), "UTF-8") }
        assertEquals(OtPairing.PAIRING_GRANT, fields["grant_type"])
        assertEquals("rt value", fields["refresh_token"])
        assertEquals("statocyst", fields["client_id"])
        assertEquals("abc123", fields["connector_id"])
        assertEquals("Yg-_", fields["channel_binding"])
    }

    @Test fun base64UrlHasNoPadding() {
        assertEquals("-_8", OtPairing.base64Url(byteArrayOf(0xfb.toByte(), 0xff.toByte())))
    }

    @Test fun parsesAGrant() {
        val g = OtPairing.parseGrant(200, """{"pairing_assertion":"jwt","refresh_token":"rt2"}""")
        assertEquals("jwt", g.pairingAssertion); assertEquals("rt2", g.refreshToken)
    }

    @Test fun mapsGrantFailures() {
        assertEquals("ot_grant_failed", code { OtPairing.parseGrant(400, """{"error":"invalid_grant"}""") })
        assertEquals("ot_grant_failed", code { OtPairing.parseGrant(200, "{}") })
        assertEquals("ot_unavailable", code { OtPairing.parseGrant(503, "") })
    }

    @Test fun requestGrantPostsToTheTokenEndpoint() {
        var url = ""; var sent = ""
        val g = OtPairing.requestGrant("https://ot.example/api/oauth", "rt", "abc", "bind") { u, b ->
            url = u; sent = b; 200 to """{"pairing_assertion":"jwt","refresh_token":"rt2"}"""
        }
        assertEquals("https://ot.example/api/oauth/token", url)
        assertTrue(sent.contains("connector_id=abc"))
        assertEquals("rt2", g.refreshToken)
    }

    @Test fun networkErrorIsUnavailable() {
        assertEquals("ot_unavailable", code { OtPairing.requestGrant("https://x", "rt", "abc", "b") { _, _ -> throw java.io.IOException("down") } })
    }
}
