import Foundation

/// What pairing needs from the device key; lets the exchange run without the Keychain / Secure Enclave.
public protocol Enrollee {
    /// DER SubjectPublicKeyInfo.
    var spki: Bytes { get }
    /// PKCS#10 DER signed by the key (ECDSA P-256, ecdsa-with-SHA256).
    func csr(commonName: String) throws -> Bytes
}

extension Enrollee {
    /// ADa: SHA-256 of the SPKI DER.
    public var spkiSha256: Bytes { Pake.sha256(spki) }
}

/// Minimal DER helpers: PKCS#10 for the pairing CSR, SPKI construction, and SPKI extraction from an X.509 certificate.
public enum Csr {
    /// DER SubjectPublicKeyInfo header for an uncompressed P-256 point: SEQUENCE { SEQUENCE { id-ecPublicKey, prime256v1 }, BIT STRING 0x00 || point }.
    public static let p256SpkiPrefix: Bytes = [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
        0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ]

    /// SPKI DER from a 65-byte X9.63 (0x04 || X || Y) P-256 public key.
    public static func spki(fromX963 point: Bytes) throws -> Bytes {
        guard point.count == 65, point[0] == 0x04 else { throw RelayError("internal_error", "Unexpected public key encoding.") }
        return p256SpkiPrefix + point
    }

    static func derLength(_ n: Int) -> Bytes {
        if n < 128 { return [UInt8(n)] }
        if n < 256 { return [0x81, UInt8(n)] }
        return [0x82, UInt8(n >> 8), UInt8(n & 0xff)]
    }

    static func tlv(_ tag: UInt8, _ content: Bytes...) -> Bytes {
        let body = content.flatMap { $0 }
        return [tag] + derLength(body.count) + body
    }

    /// - Parameters:
    ///   - spki: DER SubjectPublicKeyInfo of the device key
    ///   - sign: signs the DER CertificationRequestInfo, returning an ASN.1 DER ECDSA signature
    public static func build(spki: Bytes, commonName: String, sign: (Bytes) throws -> Bytes) throws -> Bytes {
        let info = tlv(0x30,
            tlv(0x02, [0]),
            tlv(0x30, tlv(0x31, tlv(0x30, tlv(0x06, [0x55, 0x04, 0x03]), tlv(0x0c, Bytes(commonName.utf8))))),
            spki,
            [0xa0, 0x00])
        let signature = try sign(info)
        return tlv(0x30,
            info,
            tlv(0x30, tlv(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])),
            tlv(0x03, [0], signature))
    }
}

public enum X509 {
    /// Reads one DER TLV at `at`; returns the tag, the content range and the index after it.
    static func read(_ d: Bytes, _ at: Int) -> (tag: UInt8, content: Range<Int>, end: Int)? {
        guard at + 2 <= d.count else { return nil }
        let tag = d[at]
        var len = Int(d[at + 1]); var i = at + 2
        if len & 0x80 != 0 {
            let k = len & 0x7f
            guard k >= 1, k <= 3, i + k <= d.count else { return nil }
            len = 0
            for j in 0..<k { len = (len << 8) | Int(d[i + j]) }
            i += k
        }
        guard i + len <= d.count else { return nil }
        return (tag, i..<(i + len), i + len)
    }

    /// The raw DER SubjectPublicKeyInfo TLV (header included) of a certificate, or nil when it cannot be parsed.
    public static func spki(ofCertificate der: Bytes) -> Bytes? {
        guard let cert = read(der, 0), cert.tag == 0x30, let tbs = read(der, cert.content.lowerBound), tbs.tag == 0x30 else { return nil }
        var i = tbs.content.lowerBound
        if let v = read(der, i), v.tag == 0xa0 { i = v.end } // [0] version
        // serial, signature, issuer, validity, subject
        for _ in 0..<5 {
            guard let e = read(der, i) else { return nil }
            i = e.end
        }
        guard let s = read(der, i), s.tag == 0x30 else { return nil }
        return Array(der[i..<s.end])
    }

    /// SHA-256 of the certificate's SPKI: what the pin is compared against.
    public static func spkiSha256(ofCertificate der: Bytes) -> Bytes? {
        spki(ofCertificate: der).map(Pake.sha256)
    }

    /// notAfter of a certificate as ISO 8601 (UTCTime or GeneralizedTime), or nil.
    public static func notAfter(ofCertificate der: Bytes) -> String? {
        guard let cert = read(der, 0), let tbs = read(der, cert.content.lowerBound) else { return nil }
        var i = tbs.content.lowerBound
        if let v = read(der, i), v.tag == 0xa0 { i = v.end }
        for _ in 0..<3 { guard let e = read(der, i) else { return nil }; i = e.end } // serial, sig, issuer
        guard let validity = read(der, i), validity.tag == 0x30, let nb = read(der, validity.content.lowerBound),
              let na = read(der, nb.end) else { return nil }
        let t = String(decoding: der[na.content], as: UTF8.self)
        let digits: String
        if na.tag == 0x17 { // UTCTime YYMMDDHHMMSSZ
            guard t.count >= 12, let yy = Int(t.prefix(2)) else { return nil }
            digits = (yy >= 50 ? "19" : "20") + String(t.prefix(12))
        } else if na.tag == 0x18 { // GeneralizedTime YYYYMMDDHHMMSSZ
            guard t.count >= 14 else { return nil }
            digits = String(t.prefix(14))
        } else { return nil }
        let c = Array(digits)
        guard c.count >= 14, c.prefix(14).allSatisfy({ $0.isNumber }) else { return nil }
        func s(_ a: Int, _ b: Int) -> String { String(c[a..<b]) }
        return "\(s(0, 4))-\(s(4, 6))-\(s(6, 8))T\(s(8, 10)):\(s(10, 12)):\(s(12, 14)).000Z"
    }
}

/// Pin comparison: SHA-256(SPKI of the leaf certificate DER) == pinned hash. Constant time.
public func leafMatchesPin(certificateDer: Bytes, pin: Bytes) -> Bool {
    guard let h = X509.spkiSha256(ofCertificate: certificateDer) else { return false }
    return constantTimeEquals(h, pin)
}
