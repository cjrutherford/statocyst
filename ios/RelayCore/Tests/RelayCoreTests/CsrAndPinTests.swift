import XCTest
@testable import RelayCore
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// A software P-256 key standing in for the Secure Enclave key.
struct TestEnrollee: Enrollee {
    let key = P256.Signing.PrivateKey()
    var spki: Bytes { Bytes(key.publicKey.derRepresentation) }
    func csr(commonName: String) throws -> Bytes {
        try Csr.build(spki: spki, commonName: commonName) { Bytes(try key.signature(for: Data($0)).derRepresentation) }
    }
}

/// Minimal certificate builder (signature is junk: the app never verifies it, the relay did).
func testCertificate(spki: Bytes, notAfter: String = "271231235959Z") -> Bytes {
    let name = Csr.tlv(0x30, Csr.tlv(0x31, Csr.tlv(0x30, Csr.tlv(0x06, [0x55, 0x04, 0x03]), Csr.tlv(0x0c, Bytes("dev".utf8)))))
    let alg = Csr.tlv(0x30, Csr.tlv(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]))
    let validity = Csr.tlv(0x30, Csr.tlv(0x17, Bytes("260101000000Z".utf8)), Csr.tlv(0x17, Bytes(notAfter.utf8)))
    let tbs = Csr.tlv(0x30, Csr.tlv(0xa0, Csr.tlv(0x02, [2])), Csr.tlv(0x02, [1, 2, 3]), alg, name, validity, name, spki)
    return Csr.tlv(0x30, tbs, alg, Csr.tlv(0x03, [0, 1, 2, 3]))
}

final class CsrAndPinTests: XCTestCase {
    // Real self-signed P-256 certificate made with openssl; the pin is SHA-256 of `openssl pkey -pubin -outform DER`.
    static let opensslCertB64 = "MIIBhTCCASugAwIBAgIUY7JYgv5vJmR1pFdfBAivQAAhnf8wCgYIKoZIzj0EAwIwGDEWMBQGA1UEAwwNcmVsYXkuZXhhbXBsZTAeFw0yNjEyMDMwNzQ3MDJaFw0yNzAxMDIwNzQ3MDJaMBgxFjAUBgNVBAMMDXJlbGF5LmV4YW1wbGUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASF7JBHa/ZpLzTsG40AE7dIXKLPDucCIj4hYwpS3RmkV70zHCJqcyceZlYFsLrMMrExpGzY92dfb29ao3FlJNZ5o1MwUTAdBgNVHQ4EFgQU8ComkEhQIherbXL0NynKr3RwqGkwHwYDVR0jBBgwFoAU8ComkEhQIherbXL0NynKr3RwqGkwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiEApKyLfdKMfoBbMSQiTAI1DX1KCZiJw5Uwr26teb6p3DwCIBuNFbQ00cTjpHhPvkNE4SJakJYOfwxlWwqsVXKU9ysv"
    static let opensslPin = "dbff829e233de806d3fa02b058ed2a80d5d224db40dea922022cfa1a439a8dd9"

    func testSpkiPrefixMatchesCryptoKitEncoding() throws {
        let k = P256.Signing.PrivateKey()
        let x963 = Bytes(k.publicKey.x963Representation)
        XCTAssertEqual(try Csr.spki(fromX963: x963), Bytes(k.publicKey.derRepresentation))
        XCTAssertEqual(Csr.p256SpkiPrefix.count + 65, 91)
        XCTAssertThrowsError(try Csr.spki(fromX963: [4, 1, 2]))
        var compressed = x963; compressed[0] = 3
        XCTAssertThrowsError(try Csr.spki(fromX963: compressed))
    }

    func testAdaIsSha256OfSpki() {
        let e = TestEnrollee()
        XCTAssertEqual(e.spkiSha256, Pake.sha256(e.spki))
        XCTAssertEqual(e.spkiSha256.count, 32)
    }

    func testCsrStructureAndSignature() throws {
        let e = TestEnrollee()
        let der = try e.csr(commonName: "Pixel 9")
        // CertificationRequest ::= SEQUENCE { info SEQUENCE, sigAlg SEQUENCE { OID ecdsa-with-SHA256 }, BIT STRING }
        let top = X509.read(der, 0)!
        XCTAssertEqual(top.tag, 0x30); XCTAssertEqual(top.end, der.count)
        let info = X509.read(der, top.content.lowerBound)!
        XCTAssertEqual(info.tag, 0x30)
        let alg = X509.read(der, info.end)!
        XCTAssertEqual(Array(der[alg.content]), [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])
        let sig = X509.read(der, alg.end)!
        XCTAssertEqual(sig.tag, 0x03); XCTAssertEqual(sig.end, der.count)
        XCTAssertEqual(der[sig.content.lowerBound], 0) // no unused bits

        // info: version 0, subject CN, spki, empty attributes [0]
        var i = info.content.lowerBound
        let version = X509.read(der, i)!; XCTAssertEqual(Array(der[version.content]), [0]); i = version.end
        let subject = X509.read(der, i)!; i = subject.end
        XCTAssertTrue(Bytes(der[subject.content]).containsSubsequence(Bytes("Pixel 9".utf8)))
        let spkiTlv = X509.read(der, i)!
        XCTAssertEqual(Array(der[i..<spkiTlv.end]), e.spki); i = spkiTlv.end
        XCTAssertEqual(Array(der[i..<info.end]), [0xa0, 0x00])

        // proof of possession verifies under the device key over the exact CertificationRequestInfo bytes
        let signature = try P256.Signing.ECDSASignature(derRepresentation: Data(der[(sig.content.lowerBound + 1)..<sig.content.upperBound]))
        let infoBytes = Data(der[top.content.lowerBound..<info.end])
        XCTAssertTrue(e.key.publicKey.isValidSignature(signature, for: infoBytes))
        XCTAssertFalse(e.key.publicKey.isValidSignature(signature, for: Data([1, 2, 3])))
    }

    func testLongCommonNameUsesLongFormLength() throws {
        let der = try TestEnrollee().csr(commonName: String(repeating: "x", count: 64))
        XCTAssertEqual(der[0], 0x30); XCTAssertEqual(der[1], 0x82) // two length bytes follow (total > 255 bytes)
        let top = X509.read(der, 0)!
        XCTAssertEqual(top.end, der.count)
    }

    func testX509SpkiExtractionMatchesOpenssl() throws {
        let der = Bytes(Data(base64Encoded: Self.opensslCertB64)!)
        XCTAssertEqual(hex(X509.spkiSha256(ofCertificate: der)!), Self.opensslPin)
        XCTAssertEqual(X509.notAfter(ofCertificate: der), "2027-01-02T07:47:02.000Z")
    }

    func testPinCompare() throws {
        let der = Bytes(Data(base64Encoded: Self.opensslCertB64)!)
        let pin = unhex(Self.opensslPin)!
        XCTAssertTrue(leafMatchesPin(certificateDer: der, pin: pin))
        var wrong = pin; wrong[31] ^= 1
        XCTAssertFalse(leafMatchesPin(certificateDer: der, pin: wrong))
        XCTAssertFalse(leafMatchesPin(certificateDer: der, pin: Array(pin.prefix(31))))
        XCTAssertFalse(leafMatchesPin(certificateDer: [0x30, 0x03, 1, 2, 3], pin: pin))
        XCTAssertNil(X509.spki(ofCertificate: []))
        XCTAssertNil(X509.spki(ofCertificate: Array(der.prefix(40)))) // truncated
    }

    func testSyntheticCertificateSpkiAndNotAfter() {
        let e = TestEnrollee()
        let der = testCertificate(spki: e.spki)
        XCTAssertEqual(X509.spki(ofCertificate: der), e.spki)
        XCTAssertEqual(X509.notAfter(ofCertificate: der), "2027-12-31T23:59:59.000Z")
    }
}

extension Array where Element == UInt8 {
    func containsSubsequence(_ s: [UInt8]) -> Bool {
        guard s.count <= count else { return false }
        for i in 0...(count - s.count) where Array(self[i..<(i + s.count)]) == s { return true }
        return false
    }
}
