// CPace-X25519-SHA512 (draft-irtf-cfrg-cpace-20) + Statocyst key confirmation.
// X25519: constant-time Montgomery ladder over the same 16x16-bit limb field code as Elligator2 (no BouncyCastle, so it is
// identical on every Android API level; JCA "XDH" is missing below API 33). Hash/HMAC from JCA. Elligator2 is constant-time (16x16-bit limbs); BigInteger only in the test-only elligator2Ref.
package net.christopherrutherford.statocyst.relay

import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** [identity] is true when the plugin presented a different identity than the pinned one. */
class PakeException(m: String, val identity: Boolean = false) : Exception(m)

object Pake {
    private val P = BigInteger.ONE.shiftLeft(255) - BigInteger.valueOf(19)
    private val DSI = "CPace255".toByteArray()
    fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    fun unhex(s: String) = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
    fun cat(vararg a: ByteArray) = a.fold(ByteArray(0)) { x, y -> x + y }
    fun sha512(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-512").digest(b)

    fun prependLen(d: ByteArray): ByteArray {
        val o = ArrayList<Byte>(); var n = d.size
        while (true) { o.add((if (n < 128) n else (n and 0x7f) + 0x80).toByte()); n = n shr 7; if (n == 0) break }
        return o.toByteArray() + d
    }
    fun lvCat(vararg a: ByteArray) = cat(*a.map { prependLen(it) }.toTypedArray())
    fun generatorString(prs: ByteArray, ci: ByteArray, sid: ByteArray, sIn: Int = 128): ByteArray {
        val zpad = maxOf(0, sIn - prependLen(prs).size - prependLen(DSI).size - 1)
        return lvCat(DSI, prs, ByteArray(zpad), ci, sid)
    }
    // ---- Elligator2, constant-time: pure field expression over tweetnacl-style 16x16-bit Long limbs.
    // No BigInteger, no secret-dependent branches/indices; loops and ifs below depend only on public exponent bit patterns.
    private fun gfInt(n: Long): LongArray { val o = LongArray(16); o[0] = n and 0xffff; o[1] = n shr 16; return o }
    private val GF1 = gfInt(1); private val GFA = gfInt(486662); private val GFA_HALF = gfInt(243331)
    private fun car(o: LongArray) {
        var c = 1L
        for (i in 0 until 16) { val v = o[i] + c + 65535; c = v shr 16; o[i] = v - (c shl 16) }
        o[0] += c - 1 + 37 * (c - 1)
    }
    private fun fadd(a: LongArray, b: LongArray) = LongArray(16) { a[it] + b[it] }
    private fun fsub(a: LongArray, b: LongArray) = LongArray(16) { a[it] - b[it] }
    private fun fmul(a: LongArray, b: LongArray): LongArray {
        val t = LongArray(31)
        for (i in 0 until 16) for (j in 0 until 16) t[i + j] += a[i] * b[j]
        for (i in 0 until 15) t[i] += 38 * t[i + 16]
        val o = t.copyOf(16); car(o); car(o); return o
    }
    private fun fsq(a: LongArray) = fmul(a, a)
    /** x^e for a PUBLIC exponent (bit predicate, top bit index hi); fixed multiply schedule. */
    private fun fpow(x: LongArray, hi: Int, bit: (Int) -> Boolean): LongArray {
        var c = GF1
        for (a in hi downTo 0) { c = fsq(c); if (bit(a)) c = fmul(c, x) }
        return c
    }
    // p-2 = 2^255-21: bits 254..5 set, low five bits 01011.  (p-1)/2 = 2^254-10: bits 253..4 set, low four bits 0110.
    private fun finv0(x: LongArray) = fpow(x, 254) { a -> a >= 5 || a == 3 || a == 1 || a == 0 }   // inv0(0) = 0
    private fun flegendre(x: LongArray) = fpow(x, 253) { a -> a >= 4 || a == 2 || a == 1 }          // 0, 1 or p-1
    private fun unpack(n: ByteArray): LongArray {
        val o = LongArray(16) { (n[2 * it].toLong() and 0xff) + ((n[2 * it + 1].toLong() and 0xff) shl 8) }; o[15] = o[15] and 0x7fff; return o
    }
    private fun packFe(n: LongArray): ByteArray {
        val t = n.copyOf(); car(t); car(t); car(t)
        val m = LongArray(16)
        for (j in 0 until 2) {
            m[0] = t[0] - 0xffed
            for (i in 1 until 15) { m[i] = t[i] - 0xffff - ((m[i - 1] shr 16) and 1); m[i - 1] = m[i - 1] and 0xffff }
            m[15] = t[15] - 0x7fff - ((m[14] shr 16) and 1)
            val b = (m[15] shr 16) and 1; m[14] = m[14] and 0xffff
            val mask = ((1 - b) - 1).inv() // take m when b == 0
            for (i in 0 until 16) { val x = mask and (t[i] xor m[i]); t[i] = t[i] xor x }
        }
        val o = ByteArray(32); for (i in 0 until 16) { o[2 * i] = (t[i] and 0xff).toByte(); o[2 * i + 1] = ((t[i] shr 8) and 0xff).toByte() }
        return o
    }
    /** RFC 9380 / CPace draft A.5, curve25519, Z = 2. r: 32-byte LE hash output (top bit masked). Returns 32-byte LE u. */
    fun elligator2(rBytes: ByteArray): ByteArray {
        val r = unpack(rBytes)
        val t = fadd(fadd(fsq(r), fsq(r)), GF1)                       // 1 + 2 r^2
        val v = fsub(LongArray(16), fmul(GFA, finv0(t)))              // -A * inv0(t)
        val w = fmul(v, fadd(fadd(fsq(v), fmul(GFA, v)), GF1))        // v^3 + A v^2 + v
        val eps = flegendre(w)                                        // 0, 1 or -1, used directly as a field element
        val u = fsub(fmul(eps, v), fmul(fsub(GF1, eps), GFA_HALF))
        return packFe(u)
    }
    // ---- test-only variable-time reference (old BigInteger implementation)
    private fun mod(x: BigInteger) = x.mod(P)
    private fun inv0(x: BigInteger) = mod(x).modPow(P - BigInteger.TWO, P)
    fun elligator2Ref(rBytes: ByteArray): ByteArray {
        val r = BigInteger(1, rBytes.reversedArray()); val a = BigInteger.valueOf(486662)
        val v = mod(a.negate() * inv0(BigInteger.ONE + BigInteger.TWO * r * r))
        val e = mod(v * v * v + a * v * v + v).modPow((P - BigInteger.ONE).shiftRight(1), P)
        val eps = if (e == P - BigInteger.ONE) BigInteger.ONE.negate() else e
        val x = mod(eps * v - (BigInteger.ONE - eps) * a * inv0(BigInteger.TWO))
        val be = x.toByteArray().let { if (it.size > 1 && it[0] == 0.toByte()) it.copyOfRange(1, it.size) else it }
        val o = ByteArray(32); be.reversedArray().copyInto(o); return o
    }
    fun calculateGenerator(prs: ByteArray, ci: ByteArray, sid: ByteArray): ByteArray {
        val h = sha512(generatorString(prs, ci, sid)).copyOf(32); h[31] = (h[31].toInt() and 0x7f).toByte()
        return elligator2(h)
    }
    private fun cswap(p: LongArray, q: LongArray, b: Long) {
        val c = (b - 1).inv()
        for (i in 0 until 16) { val t = c and (p[i] xor q[i]); p[i] = p[i] xor t; q[i] = q[i] xor t }
    }
    private val GF_121665 = gfInt(121665)
    /** RFC 7748 X25519, constant-time ladder (TweetNaCl structure). Throws on an all-zero result. */
    fun x25519(k: ByteArray, u: ByteArray): ByteArray {
        val z = k.copyOf(32); z[31] = ((z[31].toInt() and 127) or 64).toByte(); z[0] = (z[0].toInt() and 248).toByte()
        val x = unpack(u)
        var a = gfInt(1); var b = x.copyOf(); var c = LongArray(16); var d = gfInt(1)
        for (i in 254 downTo 0) {
            val r = ((z[i shr 3].toInt() shr (i and 7)) and 1).toLong()
            cswap(a, b, r); cswap(c, d, r)
            val e = fadd(a, c); a = fsub(a, c); c = fadd(b, d); b = fsub(b, d)
            d = fsq(e); val f = fsq(a); a = fmul(c, a); c = fmul(b, e)
            val e2 = fadd(a, c); a = fsub(a, c); b = fsq(a); c = fsub(d, f)
            a = fmul(c, GF_121665); a = fadd(a, d); c = fmul(c, a); a = fmul(d, f); d = fmul(b, x); b = fsq(e2)
            cswap(a, b, r); cswap(c, d, r)
        }
        val out = packFe(fmul(a, finv0(c)))
        var acc = 0; for (v in out) acc = acc or v.toInt() // constant-time OR-fold
        if (acc == 0) throw PakeException("low-order point")
        return out
    }
    fun ciFor(cb: ByteArray) = lvCat("statocyst-relay/pair/v1".toByteArray(), cb)
    fun share(prs: ByteArray, ci: ByteArray, sid: ByteArray, y: ByteArray) = x25519(y, calculateGenerator(prs, ci, sid))
    fun derive(sid: ByteArray, y: ByteArray, peerY: ByteArray, ya: ByteArray, adA: ByteArray, yb: ByteArray, adB: ByteArray): Pair<ByteArray, ByteArray> {
        val k = x25519(y, peerY)
        val isk = sha512(cat(lvCat(cat(DSI, "_ISK".toByteArray()), sid, k), lvCat(ya, adA), lvCat(yb, adB)))
        return isk to sha512(cat("CPaceMac".toByteArray(), sid, isk))
    }
    fun tag(macKey: ByteArray, y: ByteArray, ad: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(macKey, "HmacSHA256")) }.doFinal(lvCat(y, ad))
    fun eq(a: ByteArray, b: ByteArray) = MessageDigest.isEqual(a, b)
    fun rnd() = ByteArray(32).also { SecureRandom().nextBytes(it) }
}

class Initiator(secret: String, cb: ByteArray, private val sid: ByteArray, private val adA: ByteArray,
                private val expect: ByteArray? = null, private val y: ByteArray = Pake.rnd()) {
    private val prs = secret.toByteArray(); private val ci = Pake.ciFor(cb); lateinit var ya: ByteArray
    fun msg1(): ByteArray { ya = Pake.share(prs, ci, sid, y); return Pake.cat(byteArrayOf(1), ya, adA) }
    /** returns msg3 to send and the pin (authenticated plugin identity hash) */
    fun onMsg2(m: ByteArray): Pair<ByteArray, ByteArray> {
        if (m.size != 97 || m[0] != 2.toByte()) throw PakeException("bad msg2")
        val yb = m.copyOfRange(1, 33); val adB = m.copyOfRange(33, 65); val tb = m.copyOfRange(65, 97)
        if (expect != null && !Pake.eq(adB, expect)) throw PakeException("identity mismatch", identity = true)
        val mk = Pake.derive(sid, y, yb, ya, adA, yb, adB).second
        if (!Pake.eq(Pake.tag(mk, yb, adB), tb)) throw PakeException("responder confirmation failed")
        return Pake.cat(byteArrayOf(3), Pake.tag(mk, ya, adA)) to adB
    }
}

class Responder(secret: String, cb: ByteArray, private val sid: ByteArray, private val adB: ByteArray, private val y: ByteArray = Pake.rnd()) {
    private val prs = secret.toByteArray(); private val ci = Pake.ciFor(cb)
    private lateinit var ya: ByteArray; private lateinit var adA: ByteArray; private lateinit var mk: ByteArray
    fun onMsg1(m: ByteArray): ByteArray {
        if (m.size != 65 || m[0] != 1.toByte()) throw PakeException("bad msg1")
        ya = m.copyOfRange(1, 33); adA = m.copyOfRange(33, 65)
        val yb = Pake.share(prs, ci, sid, y)
        mk = Pake.derive(sid, y, ya, ya, adA, yb, adB).second
        return Pake.cat(byteArrayOf(2), yb, adB, Pake.tag(mk, yb, adB))
    }
    fun onMsg3(m: ByteArray): ByteArray {
        if (m.size != 33 || m[0] != 3.toByte()) throw PakeException("bad msg3")
        if (!Pake.eq(Pake.tag(mk, ya, adA), m.copyOfRange(1, 33))) throw PakeException("initiator confirmation failed")
        return adA
    }
}
