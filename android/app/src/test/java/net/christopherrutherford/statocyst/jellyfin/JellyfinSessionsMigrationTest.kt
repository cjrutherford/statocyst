package net.christopherrutherford.statocyst.jellyfin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class JellyfinSessionsMigrationTest {
    private class MapVault(val map: MutableMap<String, String> = mutableMapOf(), val failPut: Boolean = false) :
        JellyfinSessions.Vault {
        override fun get(key: String) = map[key]
        override fun put(key: String, value: String) {
            if (failPut) throw IllegalStateException("keystore down")
            map[key] = value
        }
        override fun remove(vararg keys: String) { keys.forEach { map.remove(it) } }
    }

    private val array = """[{"serverId":"s1","url":"http://j","userId":"u","token":"tok"}]"""

    @Test fun movesSessionArrayAndDeletesPlaintext() {
        val legacy = MapVault(mutableMapOf("jellyfin_sessions" to array))
        val secure = MapVault()
        JellyfinSessions.migrate(legacy, secure)
        assertEquals(array, secure.map["jellyfin_sessions"])
        assertTrue(legacy.map.isEmpty())
    }

    @Test fun adoptsPreMultiServerKeys() {
        val legacy = MapVault(
            mutableMapOf("jellyfin_url" to "http://j", "jellyfin_token" to "tok", "jellyfin_user_id" to "u"),
        )
        val secure = MapVault()
        JellyfinSessions.migrate(legacy, secure)
        val stored = secure.map["jellyfin_sessions"]
        assertNotNull(stored)
        assertTrue(stored!!.contains("\"token\":\"tok\""))
        assertTrue(stored.contains("\"serverId\":\"http://j\""))
        assertTrue(legacy.map.isEmpty())
    }

    @Test fun existingSecureWinsAndLegacyStillDeleted() {
        val legacy = MapVault(mutableMapOf("jellyfin_sessions" to array, "jellyfin_token" to "old"))
        val secure = MapVault(mutableMapOf("jellyfin_sessions" to "[]"))
        JellyfinSessions.migrate(legacy, secure)
        assertEquals("[]", secure.map["jellyfin_sessions"])
        assertTrue(legacy.map.isEmpty())
    }

    @Test fun failedSecureWriteKeepsLegacy() {
        val legacy = MapVault(mutableMapOf("jellyfin_sessions" to array))
        try {
            JellyfinSessions.migrate(legacy, MapVault(failPut = true))
            fail("expected failure")
        } catch (_: IllegalStateException) {
        }
        assertEquals(array, legacy.map["jellyfin_sessions"])
    }

    @Test fun nothingToMigrateWritesNothing() {
        val secure = MapVault()
        JellyfinSessions.migrate(MapVault(), secure)
        assertNull(secure.map["jellyfin_sessions"])
    }
}
