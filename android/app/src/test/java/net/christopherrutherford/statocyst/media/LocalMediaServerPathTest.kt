package net.christopherrutherford.statocyst.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalMediaServerPathTest {
    @Test fun siblingWithSharedPrefixIsRejected() {
        assertFalse(LocalMediaServer.isWithinPath("/data/files", "/data/files2/secret"))
        assertFalse(LocalMediaServer.isWithinPath("/data/files", "/data/files"))
        assertTrue(LocalMediaServer.isWithinPath("/data/files", "/data/files/a/b.png"))
    }

    @Test fun onlyAppOriginsAreEchoed() {
        assertEquals("https://localhost", LocalMediaServer.allowedOrigin("https://localhost"))
        assertNull(LocalMediaServer.allowedOrigin("https://evil.example"))
        assertNull(LocalMediaServer.allowedOrigin(null))
    }
}
