package net.christopherrutherford.statocyst.relay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RelayIdentitiesTest {
    private fun id(host: String, alias: String) = RelayIdentity(
        host, "dev-$host", "Pixel", alias, "Y2VydA==", "Y2E=", "ab".repeat(32), "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z",
    )

    @Test fun legacySingleRecordMigratesKeepingItsAlias() {
        val legacy = id("old.tunnel.example.net", "statocyst_relay_legacy").toJson()
        val list = RelayIdentities.parse(null, legacy)
        assertEquals(listOf("old.tunnel.example.net"), list.map { it.relayHost })
        assertEquals("statocyst_relay_legacy", list.single().keyAlias)
    }

    @Test fun listRecordWinsOverLegacyAndKeepsOrder() {
        val saved = RelayIdentities.serialize(listOf(id("b.tunnel.example.net", "k2"), id("a.tunnel.example.net", "k1")))
        val list = RelayIdentities.parse(saved, id("old.tunnel.example.net", "k0").toJson())
        assertEquals(listOf("b.tunnel.example.net", "a.tunnel.example.net"), list.map { it.relayHost })
        assertEquals(listOf("k2", "k1"), list.map { it.keyAlias })
    }

    @Test fun duplicateHostsAndGarbageAreDropped() {
        val saved = RelayIdentities.serialize(listOf(id("a.tunnel.example.net", "k1"), id("A.tunnel.example.net", "k2")))
        assertEquals(listOf("k1"), RelayIdentities.parse(saved, null).map { it.keyAlias })
        assertEquals(emptyList<RelayIdentity>(), RelayIdentities.parse("not json", null))
        assertEquals(emptyList<RelayIdentity>(), RelayIdentities.parse(null, null))
    }

    @Test fun requestsSelectTheIdentityByHost() {
        val hosts = listOf("abcde12345.tunnel.example.net", "fghij67890.tunnel.example.net")
        assertEquals(hosts[1], RelayRouting.selectHost(hosts, "https://FGHIJ67890.tunnel.example.net/Audio/1/stream"))
        assertEquals(hosts[0], RelayRouting.selectHost(hosts, "https://abcde12345.tunnel.example.net:443/x"))
        assertNull(RelayRouting.selectHost(hosts, "https://other.tunnel.example.net/x"))
        assertNull(RelayRouting.selectHost(hosts, "http://abcde12345.tunnel.example.net/x"))
        assertNull(RelayRouting.selectHost(emptyList(), "https://abcde12345.tunnel.example.net/x"))
    }
}
