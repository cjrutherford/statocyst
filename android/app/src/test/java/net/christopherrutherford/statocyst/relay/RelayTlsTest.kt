package net.christopherrutherford.statocyst.relay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.X509TrustManager

class RelayTlsTest {
    private class Accepting : X509TrustManager {
        var calls = 0
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) { calls++ }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    private class Rejecting : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) { throw CertificateException("untrusted") }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    @Test fun pinMatchPasses() {
        val cert = TestCerts.selfSigned(TestCerts.ecKey(), "plugin", "relay.example.net")
        val inner = Accepting()
        RelayTls.PinTrustManager(inner, RelayTls.spkiSha256(cert)).checkServerTrusted(arrayOf(cert), "ECDSA")
        assertEquals(1, inner.calls)
    }

    @Test fun pinMismatchRejectedEvenWhenChainIsTrusted() {
        val cert = TestCerts.selfSigned(TestCerts.ecKey(), "attacker", "relay.example.net")
        val other = TestCerts.selfSigned(TestCerts.ecKey(), "plugin", "relay.example.net")
        try {
            RelayTls.PinTrustManager(Accepting(), RelayTls.spkiSha256(other)).checkServerTrusted(arrayOf(cert), "ECDSA")
            fail("mismatching pin accepted")
        } catch (e: CertificateException) {
            assertTrue(e.message!!.contains("pinned"))
        }
    }

    @Test fun untrustedChainRejectedEvenWithMatchingPin() {
        val cert = TestCerts.selfSigned(TestCerts.ecKey())
        try {
            RelayTls.PinTrustManager(Rejecting(), RelayTls.spkiSha256(cert)).checkServerTrusted(arrayOf(cert), "ECDSA")
            fail("untrusted chain accepted")
        } catch (_: CertificateException) {}
    }

    @Test fun badPinLengthAndEmptyChainRejected() {
        val cert = TestCerts.selfSigned(TestCerts.ecKey())
        for ((chain, pin) in listOf(arrayOf(cert) to ByteArray(31), emptyArray<X509Certificate>() to RelayTls.spkiSha256(cert))) {
            try { RelayTls.PinTrustManager(Accepting(), pin).checkServerTrusted(chain, "ECDSA"); fail() } catch (_: CertificateException) {}
        }
    }

    @Test fun hostnameMatching() {
        val exact = TestCerts.selfSigned(TestCerts.ecKey(), "x", "abcde12345.tunnel.example.net")
        assertTrue(RelayTls.hostMatches("abcde12345.tunnel.example.net", exact))
        assertTrue(RelayTls.hostMatches("ABCDE12345.tunnel.example.net.", exact))
        assertFalse(RelayTls.hostMatches("other.tunnel.example.net", exact))
        val wild = TestCerts.selfSigned(TestCerts.ecKey(), "x", "*.tunnel.example.net")
        assertTrue(RelayTls.hostMatches("abcde12345.tunnel.example.net", wild))
        assertFalse(RelayTls.hostMatches("a.b.tunnel.example.net", wild))
        assertFalse(RelayTls.hostMatches("tunnel.example.net", wild))
        // no CN fallback
        assertFalse(RelayTls.hostMatches("cn.example.net", TestCerts.selfSigned(TestCerts.ecKey(), "cn.example.net")))
    }

    @Test fun routingMatchesOnlyHttpsRelayHost() {
        val h = "abcde12345.tunnel.example.net"
        assertTrue(RelayRouting.matches(h, "https://$h/Users/AuthenticateByName"))
        assertTrue(RelayRouting.matches(h, "HTTPS://ABCDE12345.tunnel.example.net:443/x"))
        assertFalse(RelayRouting.matches(h, "http://$h/x"))
        assertFalse(RelayRouting.matches(h, "https://evil.example.net/x"))
        assertFalse(RelayRouting.matches(h, "https://$h.evil.net/x"))
        assertFalse(RelayRouting.matches(h, "https://evil.net/$h"))
        assertFalse(RelayRouting.matches(h, "https://user@evil.net@$h/"))
        assertFalse(RelayRouting.matches(null, "https://$h/x"))
        assertFalse(RelayRouting.matches(h, null))
        assertFalse(RelayRouting.matches(h, "not a url"))
    }

    @Test fun devOverridesParse() {
        val d = RelayDev.parse("""{"caPem":"PEM","resolve":{"Relay.Test":"10.0.2.2:18443","b.test":"10.0.2.2"}}""")
        assertEquals("PEM", d.extraCaPem)
        assertEquals("10.0.2.2" to 18443, d.target("relay.test"))
        assertEquals("10.0.2.2" to null, d.target("b.test"))
        assertNull(d.target("c.test"))
        assertNotNull(RelayDev.parse("garbage"))
        assertNull(RelayDev.parse("garbage").extraCaPem)
    }
}
