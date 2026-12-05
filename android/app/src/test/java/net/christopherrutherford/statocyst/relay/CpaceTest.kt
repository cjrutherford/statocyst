package net.christopherrutherford.statocyst.relay

import net.christopherrutherford.statocyst.relay.Pake.cat
import net.christopherrutherford.statocyst.relay.Pake.hex
import net.christopherrutherford.statocyst.relay.Pake.unhex
import org.bouncycastle.math.ec.rfc7748.X25519
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.security.SecureRandom

class CpaceTest {
    private val vectors = JSONObject(javaClass.getResource("/relay/vectors.json")!!.readText())

    private fun check(c: JSONObject, ci: ByteArray) {
        val name = c.getString("name"); val o = c.getJSONObject("out")
        val prs = unhex(c.getString("prs_hex")); val sid = unhex(c.getString("sid"))
        val adA = unhex(c.getString("adA")); val adB = unhex(c.getString("adB")); val ya = unhex(c.getString("ya")); val yb = unhex(c.getString("yb"))
        assertEquals("$name gen_str", o.getString("gen_str"), hex(Pake.generatorString(prs, ci, sid)))
        assertEquals("$name g", o.getString("g"), hex(Pake.calculateGenerator(prs, ci, sid)))
        val yA = Pake.share(prs, ci, sid, ya); val yB = Pake.share(prs, ci, sid, yb)
        assertEquals("$name Ya", o.getString("Ya"), hex(yA)); assertEquals("$name Yb", o.getString("Yb"), hex(yB))
        val a = Pake.derive(sid, ya, yB, yA, adA, yB, adB); val b = Pake.derive(sid, yb, yA, yA, adA, yB, adB)
        assertEquals("$name isk(a)", o.getString("isk"), hex(a.first)); assertEquals("$name isk(b)", o.getString("isk"), hex(b.first))
        assertEquals("$name mac", o.getString("mac_key"), hex(a.second))
        assertEquals("$name Ta", o.getString("Ta"), hex(Pake.tag(a.second, yA, adA)))
        assertEquals("$name Tb", o.getString("Tb"), hex(Pake.tag(a.second, yB, adB)))
    }

    @Test fun draftVector() {
        val dv = vectors.getJSONObject("draft_vector")
        check(dv, unhex(dv.getString("ci")))
    }

    @Test fun statocystCases() {
        val cases = vectors.getJSONArray("cases")
        assertTrue(cases.length() > 0)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals("ci", c.getString("ci"), hex(Pake.ciFor(unhex(c.getString("cb")))))
            check(c, unhex(c.getString("ci")))
        }
    }

    private fun pick(n: JSONObject, who: String, k: String): String =
        n.optJSONObject(who)?.optString(k)?.takeIf { it.isNotEmpty() } ?: vectors.getJSONObject("base").getString(k)

    @Test fun negativeScenarios() {
        val base = vectors.getJSONObject("base")
        val negs: JSONArray = vectors.getJSONArray("negatives")
        for (idx in 0 until negs.length()) {
            val n = negs.getJSONObject(idx); val nm = n.getString("name"); val expect = n.getString("expect")
            val ini = Initiator(pick(n, "a", "prs"), unhex(pick(n, "a", "cb")), unhex(pick(n, "a", "sid")), unhex(pick(n, "a", "device_fp")),
                n.optJSONObject("a")?.optString("expect_plugin")?.takeIf { it.isNotEmpty() }?.let { unhex(it) }, unhex(pick(n, "a", "ya")))
            val rsp = Responder(pick(n, "b", "prs"), unhex(pick(n, "b", "cb")), unhex(pick(n, "b", "sid")), unhex(pick(n, "b", "plugin_id")), unhex(pick(n, "b", "yb")))
            val tamper = n.optJSONObject("tamper")
            var m1 = ini.msg1(); tamper?.optString("adA")?.takeIf { it.isNotEmpty() }?.let { m1 = cat(m1.copyOfRange(0, 33), unhex(it)) }
            val res: String
            if (n.optBoolean("replay")) {
                val h = Initiator(base.getString("prs"), unhex(base.getString("cb")), unhex(base.getString("sid")), unhex(base.getString("device_fp")), null, unhex(base.getString("ya")))
                val hr = Responder(base.getString("prs"), unhex(base.getString("cb")), unhex(base.getString("sid")), unhex(base.getString("plugin_id")), unhex(base.getString("yb")))
                val rec1 = h.msg1(); val rec3 = h.onMsg2(hr.onMsg1(rec1)).first; rsp.onMsg1(rec1)
                res = try { rsp.onMsg3(rec3); "ok" } catch (e: PakeException) { "responder_rejects_ta" }
            } else {
                var m2 = rsp.onMsg1(m1); tamper?.optString("adB")?.takeIf { it.isNotEmpty() }?.let { m2 = cat(m2.copyOfRange(0, 33), unhex(it), m2.copyOfRange(65, 97)) }
                res = try {
                    val m3 = ini.onMsg2(m2).first
                    try { rsp.onMsg3(m3); "ok" } catch (e: PakeException) { "responder_rejects_ta" }
                } catch (e: PakeException) {
                    if (e.identity) "initiator_rejects_identity" else "initiator_rejects_tb"
                }
            }
            assertEquals("scenario $nm", expect, res)
        }
    }

    @Test fun elligator2MatchesReference() {
        val rng = SecureRandom()
        val edges = listOf(ByteArray(32), ByteArray(32) { 0xff.toByte() }.also { it[31] = 0x7f }, unhex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"))
        for (i in 0 until 600 + edges.size) {
            val r = if (i < edges.size) edges[i] else ByteArray(32).also { rng.nextBytes(it); it[31] = (it[31].toInt() and 0x7f).toByte() }
            assertArrayEquals(hex(r), Pake.elligator2Ref(r), Pake.elligator2(r))
        }
    }

    @Test fun x25519Rfc7748Vector() {
        val k = unhex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4")
        val u = unhex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c")
        assertEquals("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552", hex(Pake.x25519(k, u)))
    }

    @Test fun x25519MatchesBouncyCastle() {
        val rng = SecureRandom()
        repeat(300) {
            val k = ByteArray(32).also(rng::nextBytes); val u = ByteArray(32).also(rng::nextBytes)
            val expected = ByteArray(32); X25519.scalarMult(k, 0, u, 0, expected, 0)
            if (expected.all { it == 0.toByte() }) return@repeat
            assertArrayEquals(hex(k) + "/" + hex(u), expected, Pake.x25519(k, u))
        }
    }

    @Test fun x25519RejectsLowOrderPoint() {
        try { Pake.x25519(ByteArray(32) { 7 }, ByteArray(32)); fail("zero point accepted") } catch (_: PakeException) {}
    }
}
