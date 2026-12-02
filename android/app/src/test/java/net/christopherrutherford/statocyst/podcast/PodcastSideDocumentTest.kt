package net.christopherrutherford.statocyst.podcast

import net.christopherrutherford.statocyst.jellyfin.FakeHttpServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class PodcastSideDocumentTest {
    private val transport = PodcastTransport("Statocyst-test")

    @Test
    fun fetchesBodyWithinTheCap() {
        FakeHttpServer { FakeHttpServer.Response(contentType = "text/vtt", body = "WEBVTT".toByteArray()) }.use { server ->
            val result = transport.fetchSideDocument("${server.url}/t.vtt", true, 1024)
            assertEquals("WEBVTT", result.body)
            assertEquals("text/vtt", result.contentType)
        }
    }

    @Test
    fun rejectsLoopbackUnlessLocalNetworkIsAllowed() {
        FakeHttpServer { FakeHttpServer.Response(body = "x".toByteArray()) }.use { server ->
            try {
                transport.fetchSideDocument("${server.url}/c.json", false, 1024)
                fail("loopback must be blocked")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message!!.contains("not allowed"))
            }
        }
    }

    @Test
    fun rejectsOversizedAndNon2xxResponses() {
        FakeHttpServer { FakeHttpServer.Response(body = ByteArray(2048)) }.use { server ->
            try {
                transport.fetchSideDocument("${server.url}/big", true, 1024)
                fail("expected size cap")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message!!.contains("larger than"))
            }
        }
        FakeHttpServer { FakeHttpServer.Response(status = 404) }.use { server ->
            try {
                transport.fetchSideDocument("${server.url}/missing", true, 1024)
                fail("expected HTTP error")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message!!.contains("404"))
            }
        }
    }
}
