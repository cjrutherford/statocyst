// CPace-X25519-SHA512 (draft-irtf-cfrg-cpace-20) + Statocyst key confirmation. Mirrors android Cpace.kt and the desktop client.
// X25519 comes from CryptoKit (constant time). Elligator2 below is a constant-time pure field expression over
// 16x16-bit limbs (same structure as desktop fieldct.ts): no BigInt, no secret-dependent branches or indices;
// the loops and ifs depend only on public exponent bit patterns.
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public typealias Bytes = [UInt8]

public struct PakeError: Error {
    public let message: String
    /// True when the plugin presented a different identity than the pinned one.
    public let identity: Bool
    public init(_ message: String, identity: Bool = false) { self.message = message; self.identity = identity }
}

public func hex(_ b: Bytes) -> String {
    let digits = Array("0123456789abcdef".utf8)
    var o = [UInt8](); o.reserveCapacity(b.count * 2)
    for x in b { o.append(digits[Int(x >> 4)]); o.append(digits[Int(x & 15)]) }
    return String(decoding: o, as: UTF8.self)
}

/// Returns nil for odd length or non-hex characters.
public func unhex(_ s: String) -> Bytes? {
    let u = Array(s.utf8)
    guard u.count % 2 == 0 else { return nil }
    func nib(_ c: UInt8) -> UInt8? {
        switch c {
        case 48...57: return c - 48
        case 97...102: return c - 87
        case 65...70: return c - 55
        default: return nil
        }
    }
    var o = Bytes(); o.reserveCapacity(u.count / 2)
    var i = 0
    while i < u.count {
        guard let h = nib(u[i]), let l = nib(u[i + 1]) else { return nil }
        o.append(h << 4 | l); i += 2
    }
    return o
}

/// Constant-time equality for equal-length inputs; false for different lengths.
public func constantTimeEquals(_ a: Bytes, _ b: Bytes) -> Bool {
    guard a.count == b.count else { return false }
    var acc: UInt8 = 0
    for i in 0..<a.count { acc |= a[i] ^ b[i] }
    return acc == 0
}

public enum Pake {
    static let DSI = Bytes("CPace255".utf8)
    public static func sha512(_ b: Bytes) -> Bytes { Bytes(SHA512.hash(data: b)) }
    public static func sha256(_ b: Bytes) -> Bytes { Bytes(SHA256.hash(data: b)) }

    public static func prependLen(_ d: Bytes) -> Bytes {
        var o = Bytes(); var n = d.count
        while true { o.append(UInt8(n < 128 ? n : (n & 0x7f) + 0x80)); n >>= 7; if n == 0 { break } }
        return o + d
    }
    public static func lvCat(_ a: Bytes...) -> Bytes { a.flatMap(prependLen) }
    public static func generatorString(_ prs: Bytes, _ ci: Bytes, _ sid: Bytes, sIn: Int = 128) -> Bytes {
        let zpad = max(0, sIn - prependLen(prs).count - prependLen(DSI).count - 1)
        return lvCat(DSI, prs, Bytes(repeating: 0, count: zpad), ci, sid)
    }

    // ---- Elligator2, constant-time (tweetnacl-style 16x16-bit Int64 limbs)
    typealias GF = [Int64]
    static func gfInt(_ n: Int64) -> GF { var o = GF(repeating: 0, count: 16); o[0] = n & 0xffff; o[1] = n >> 16; return o }
    static let GF1 = gfInt(1), GFA = gfInt(486662), GFA_HALF = gfInt(243331)
    static func car(_ o: inout GF) {
        var c: Int64 = 1
        for i in 0..<16 { let v = o[i] + c + 65535; c = v >> 16; o[i] = v - (c << 16) }
        o[0] += c - 1 + 37 * (c - 1)
    }
    static func fadd(_ a: GF, _ b: GF) -> GF { (0..<16).map { a[$0] + b[$0] } }
    static func fsub(_ a: GF, _ b: GF) -> GF { (0..<16).map { a[$0] - b[$0] } }
    static func fmul(_ a: GF, _ b: GF) -> GF {
        var t = GF(repeating: 0, count: 31)
        for i in 0..<16 { for j in 0..<16 { t[i + j] += a[i] * b[j] } }
        for i in 0..<15 { t[i] += 38 * t[i + 16] }
        var o = Array(t[0..<16]); car(&o); car(&o); return o
    }
    static func fsq(_ a: GF) -> GF { fmul(a, a) }
    /// x^e for a PUBLIC exponent (bit predicate, top bit index hi); fixed multiply schedule.
    static func fpow(_ x: GF, _ hi: Int, _ bit: (Int) -> Bool) -> GF {
        var c = GF1
        for a in stride(from: hi, through: 0, by: -1) { c = fsq(c); if bit(a) { c = fmul(c, x) } }
        return c
    }
    // p-2 = 2^255-21: bits 254..5 set, low five bits 01011.  (p-1)/2 = 2^254-10: bits 253..4 set, low four bits 0110.
    static func finv0(_ x: GF) -> GF { fpow(x, 254) { $0 >= 5 || $0 == 3 || $0 == 1 || $0 == 0 } }   // inv0(0) = 0
    static func flegendre(_ x: GF) -> GF { fpow(x, 253) { $0 >= 4 || $0 == 2 || $0 == 1 } }          // 0, 1 or p-1
    static func unpack(_ n: Bytes) -> GF {
        var o = (0..<16).map { Int64(n[2 * $0]) + (Int64(n[2 * $0 + 1]) << 8) }; o[15] &= 0x7fff; return o
    }
    static func packFe(_ n: GF) -> Bytes {
        var t = n; car(&t); car(&t); car(&t)
        var m = GF(repeating: 0, count: 16)
        for _ in 0..<2 {
            m[0] = t[0] - 0xffed
            for i in 1..<15 { m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1); m[i - 1] &= 0xffff }
            m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1)
            let b = (m[15] >> 16) & 1; m[14] &= 0xffff
            let mask = ~((1 - b) - 1) // take m when b == 0
            for i in 0..<16 { let x = mask & (t[i] ^ m[i]); t[i] ^= x }
        }
        var o = Bytes(repeating: 0, count: 32)
        for i in 0..<16 { o[2 * i] = UInt8(t[i] & 0xff); o[2 * i + 1] = UInt8((t[i] >> 8) & 0xff) }
        return o
    }
    /// RFC 9380 / CPace draft A.5, curve25519, Z = 2. r: 32-byte LE hash output (top bit masked). Returns 32-byte LE u.
    public static func elligator2(_ rBytes: Bytes) -> Bytes {
        let r = unpack(rBytes)
        let t = fadd(fadd(fsq(r), fsq(r)), GF1)                        // 1 + 2 r^2
        let v = fsub(GF(repeating: 0, count: 16), fmul(GFA, finv0(t))) // -A * inv0(t)
        let w = fmul(v, fadd(fadd(fsq(v), fmul(GFA, v)), GF1))         // v^3 + A v^2 + v
        let eps = flegendre(w)                                         // 0, 1 or -1, used directly as a field element
        let u = fsub(fmul(eps, v), fmul(fsub(GF1, eps), GFA_HALF))
        return packFe(u)
    }
    public static func calculateGenerator(_ prs: Bytes, _ ci: Bytes, _ sid: Bytes) -> Bytes {
        var h = Array(sha512(generatorString(prs, ci, sid)).prefix(32)); h[31] &= 0x7f
        return elligator2(h)
    }
    public static func x25519(_ k: Bytes, _ u: Bytes) throws -> Bytes {
        guard k.count == 32, u.count == 32 else { throw PakeError("bad x25519 input length") }
        let priv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: k)
        let pub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: u)
        let s = try priv.sharedSecretFromKeyAgreement(with: pub)
        let out = s.withUnsafeBytes { Bytes($0) }
        var acc: UInt8 = 0; for v in out { acc |= v } // constant-time OR-fold
        if acc == 0 { throw PakeError("low-order point") }
        return out
    }
    public static func ciFor(_ cb: Bytes) -> Bytes { lvCat(Bytes("statocyst-relay/pair/v1".utf8), cb) }
    public static func share(_ prs: Bytes, _ ci: Bytes, _ sid: Bytes, _ y: Bytes) throws -> Bytes { try x25519(y, calculateGenerator(prs, ci, sid)) }
    public static func derive(_ sid: Bytes, _ y: Bytes, _ peer: Bytes, _ ya: Bytes, _ adA: Bytes, _ yb: Bytes, _ adB: Bytes) throws -> (isk: Bytes, mac: Bytes) {
        let k = try x25519(y, peer)
        let isk = sha512(lvCat(DSI + Bytes("_ISK".utf8), sid, k) + lvCat(ya, adA) + lvCat(yb, adB))
        return (isk, sha512(Bytes("CPaceMac".utf8) + sid + isk))
    }
    public static func tag(_ mk: Bytes, _ y: Bytes, _ ad: Bytes) -> Bytes {
        Bytes(HMAC<SHA256>.authenticationCode(for: lvCat(y, ad), using: SymmetricKey(data: mk)))
    }
    public static func eq(_ a: Bytes, _ b: Bytes) -> Bool { constantTimeEquals(a, b) }
    public static func rnd() -> Bytes {
        var g = SystemRandomNumberGenerator()
        return (0..<32).map { _ in UInt8.random(in: 0...255, using: &g) }
    }
}

public final class Initiator {
    let prs: Bytes, ci: Bytes, sid: Bytes, adA: Bytes, expect: Bytes?, y: Bytes
    public private(set) var ya = Bytes()
    public init(secret: String, cb: Bytes, sid: Bytes, adA: Bytes, expect: Bytes? = nil, y: Bytes = Pake.rnd()) {
        prs = Bytes(secret.utf8); ci = Pake.ciFor(cb); self.sid = sid; self.adA = adA; self.expect = expect; self.y = y
    }
    public func msg1() throws -> Bytes { ya = try Pake.share(prs, ci, sid, y); return [1] + ya + adA }
    /// Returns msg3 to send and the pin (the authenticated plugin identity hash). Throws, so msg3 is never produced, when Tb does not verify.
    public func onMsg2(_ m: Bytes) throws -> (msg3: Bytes, pin: Bytes) {
        guard m.count == 97, m[0] == 2 else { throw PakeError("bad msg2") }
        let yb = Array(m[1..<33]), adB = Array(m[33..<65]), tb = Array(m[65..<97])
        if let e = expect, !Pake.eq(adB, e) { throw PakeError("identity mismatch", identity: true) }
        let mk = try Pake.derive(sid, y, yb, ya, adA, yb, adB).mac
        guard Pake.eq(Pake.tag(mk, yb, adB), tb) else { throw PakeError("responder confirmation failed") }
        return ([3] + Pake.tag(mk, ya, adA), adB)
    }
}

/// Test-side plugin model (the real responder is the Jellyfin plugin).
public final class Responder {
    let prs: Bytes, ci: Bytes, sid: Bytes, adB: Bytes, y: Bytes
    var ya = Bytes(), adA = Bytes(), mk = Bytes()
    public init(secret: String, cb: Bytes, sid: Bytes, adB: Bytes, y: Bytes = Pake.rnd()) {
        prs = Bytes(secret.utf8); ci = Pake.ciFor(cb); self.sid = sid; self.adB = adB; self.y = y
    }
    public func onMsg1(_ m: Bytes) throws -> Bytes {
        guard m.count == 65, m[0] == 1 else { throw PakeError("bad msg1") }
        ya = Array(m[1..<33]); adA = Array(m[33..<65])
        let yb = try Pake.share(prs, ci, sid, y)
        mk = try Pake.derive(sid, y, ya, ya, adA, yb, adB).mac
        return [2] + yb + adB + Pake.tag(mk, yb, adB)
    }
    public func onMsg3(_ m: Bytes) throws -> Bytes {
        guard m.count == 33, m[0] == 3 else { throw PakeError("bad msg3") }
        guard Pake.eq(Pake.tag(mk, ya, adA), Array(m[1..<33])) else { throw PakeError("initiator confirmation failed") }
        return adA
    }
}
