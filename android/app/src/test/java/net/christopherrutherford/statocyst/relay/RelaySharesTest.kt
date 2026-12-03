package net.christopherrutherford.statocyst.relay

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException

class RelaySharesTest {
    private fun code(r: JSONObject) = r.getJSONObject("error").getString("code")
    private val row = """{"id":"a","itemId":"i","title":"T","artist":"A","createdAt":"c","expiresAt":"e","consumedAt":null,"status":"active"}"""

    @Test fun relayBaseOnlyForPairedHost() {
        assertEquals("https://h.example", RelayShares.relayBase("h.example", "https://h.example/"))
        assertEquals("https://h.example:8443", RelayShares.relayBase("h.example", "https://h.example:8443/x"))
        assertNull(RelayShares.relayBase("h.example", "https://jelly.lan"))
        assertNull(RelayShares.relayBase("h.example", "http://h.example"))
        assertNull(RelayShares.relayBase(null, "https://h.example"))
    }

    @Test fun createBodyValidation() {
        assertEquals("""{"itemId":"abc"}""", RelayShares.createBody("abc", null))
        assertEquals(24, JSONObject(RelayShares.createBody("abc", 24)!!).getInt("expiresInHours"))
        assertNull(RelayShares.createBody("abc", 0))
        assertNull(RelayShares.createBody("abc", 721))
        assertNull(RelayShares.createBody("../x", null))
        assertNull(RelayShares.createBody(null, null))
        assertTrue(RelayShares.validShareId("ab_c-1"))
        assertTrue(!RelayShares.validShareId("a/b"))
    }

    @Test fun mapsErrors() {
        assertEquals("missing_token", code(RelayShares.interpret("list", 401, """{"error":"missing_token"}""")))
        assertEquals("sharing_disabled", code(RelayShares.interpret("create", 403, """{"error":"sharing_disabled"}""")))
        assertEquals("forbidden", code(RelayShares.interpret("create", 403, """{"error":"forbidden"}""")))
        assertEquals("rate_limited", code(RelayShares.interpret("create", 429, """{"error":"rate_limited"}""")))
        assertEquals("jellyfin_unavailable", code(RelayShares.interpret("list", 502, null)))
        assertEquals("not_found", code(RelayShares.interpret("delete", 404, "")))
        assertEquals("bad_request", code(RelayShares.interpret("create", 400, "{}")))
        assertEquals("protocol_error", code(RelayShares.interpret("list", 500, "<html>")))
        // A 200 where 201 is required is not success.
        assertEquals("protocol_error", code(RelayShares.interpret("create", 200, "{}")))
    }

    @Test fun parsesCreateStrictly() {
        val ok = RelayShares.interpret("create", 201, """{"id":"s","url":"https://x/s/t","expiresAt":"e"}""")
        assertTrue(ok.getBoolean("ok"))
        assertEquals("https://x/s/t", ok.getJSONObject("value").getString("url"))
        for (bad in listOf("""{"id":"s","url":"http://x/s/t","expiresAt":"e"}""", """{"id":"s","expiresAt":"e"}""", "nope", """{"id":5,"url":"https://x","expiresAt":"e"}""")) {
            assertEquals(bad, "protocol_error", code(RelayShares.interpret("create", 201, bad)))
        }
    }

    @Test fun parsesListStrictly() {
        val ok = RelayShares.interpret("list", 200, "[$row,${row.replace("\"consumedAt\":null", "\"consumedAt\":\"x\"").replace("active", "played")}]")
        val arr = ok.getJSONArray("value")
        assertEquals(2, arr.length())
        assertTrue(arr.getJSONObject(0).isNull("consumedAt"))
        assertEquals("played", arr.getJSONObject(1).getString("status"))
        val nulls = RelayShares.interpret("list", 200, "[${row.replace("\"artist\":\"A\"", "\"artist\":null")}]")
        assertEquals("", nulls.getJSONArray("value").getJSONObject(0).getString("artist"))
        assertEquals(0, RelayShares.interpret("list", 200, "[]").getJSONArray("value").length())
        for (bad in listOf("{}", "[${row.replace("active", "weird")}]", "[${row.replace("\"id\":\"a\"", "\"id\":5")}]", "[1]")) {
            assertEquals(bad, "protocol_error", code(RelayShares.interpret("list", 200, bad)))
        }
    }

    @Test fun deleteAndTransport() {
        val ok = RelayShares.interpret("delete", 204, null)
        assertTrue(ok.getBoolean("ok")); assertTrue(ok.isNull("value"))
        assertEquals("pin_mismatch", code(RelayShares.transportError(RelayError("pin_mismatch", "pin"))))
        assertEquals("timeout", code(RelayShares.transportError(SocketTimeoutException())))
        assertEquals("unreachable", code(RelayShares.transportError(java.io.IOException("x"))))
        assertEquals("tls_failed", code(RelayShares.transportError(java.io.IOException("w", RelayError("tls_failed", "t")))))
    }

    @Test fun directBaseOnlyForPublicHttps() {
        assertEquals("https://jelly.example.com", RelayShares.directBase("https://Jelly.Example.com/"))
        assertEquals("https://jelly.example.com:8920/jf", RelayShares.directBase("https://jelly.example.com:8920/jf/"))
        for (bad in listOf("http://jelly.example.com", "https://192.168.1.5", "https://nas.local", "https://jellyfin", "https://localhost:8096", "https://1.2.3.4.5", "https://a_b.example.com")) {
            assertNull(bad, RelayShares.directBase(bad))
        }
        assertNull(RelayShares.directBase(null))
    }

    @Test fun directErrorsAndInfo() {
        assertEquals("no_public_url", code(RelayShares.interpret("create", 409, """{"error":"no_public_url"}""", true)))
        assertEquals("plugin_missing", code(RelayShares.interpret("info", 404, "", true)))
        assertEquals("not_found", code(RelayShares.interpret("delete", 404, """{"error":"not_found"}""", true)))
        assertEquals("not_found", code(RelayShares.interpret("delete", 404, "", false)))
        val info = RelayShares.interpret("info", 200, """{"enabled":true,"baseUrl":"https://j.example.com","reason":null}""", true).getJSONObject("value")
        assertTrue(info.getBoolean("enabled")); assertEquals("https://j.example.com", info.getString("baseUrl")); assertTrue(info.isNull("reason"))
        assertEquals("protocol_error", code(RelayShares.interpret("info", 200, """{"enabled":"yes"}""", true)))
    }
}
