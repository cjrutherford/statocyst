import XCTest
@testable import RelayCore

/// Runs the real initiator against a scripted in-process plugin (lockstep: each client write produces the plugin's reply).
final class PairingExchangeTests: XCTestCase {
    let secret = "M2X9PW", lookup = "K7QD"
    let cb = Bytes((0..<32).map { UInt8($0) })
    let pluginSpki = Bytes((0..<32).map { UInt8($0 * 3 & 0xff) })

    final class Plugin: RelayChannel {
        var incoming = Bytes()
        var gotMsg3 = false, gotMsg5 = false
        var tamperTb = false
        var firstReply: Bytes?
        var status: UInt8 = 0
        var pinInReply: String?
        var finalReply: ((Enrollee, Bytes) -> Bytes)?
        var responder: Responder
        let enrollee: Enrollee
        var step = 0
        init(responder: Responder, enrollee: Enrollee) { self.responder = responder; self.enrollee = enrollee }

        func read(exactly n: Int) throws -> Bytes {
            guard incoming.count >= n else { throw RelayError("protocol_error", "closed") }
            defer { incoming.removeFirst(n) }
            return Array(incoming.prefix(n))
        }
        func reply(_ p: Bytes) { incoming += try! RelayFraming.encode(p) }
        func write(_ data: Bytes) throws {
            let payload = Array(data.dropFirst(4))
            step += 1
            switch step {
            case 1:
                if let r = firstReply { reply(r); return }
                var m2 = try! responder.onMsg1(payload)
                if tamperTb { m2[96] ^= 1 }
                reply(m2)
            case 2:
                gotMsg3 = true
                _ = try? responder.onMsg3(payload)
                reply([4, status])
            case 3:
                gotMsg5 = true
                let json = try! JSONSerialization.jsonObject(with: Data(payload.dropFirst())) as! [String: Any]
                let csr = Bytes(Data(base64Encoded: json["csr"] as! String)!)
                reply(finalReply!(enrollee, csr))
            default: break
            }
        }
    }

    func success(_ e: Enrollee, _ csr: Bytes, pin: String? = nil, cert: Bytes? = nil) -> Bytes {
        let der = cert ?? testCertificate(spki: e.spki)
        let o: [String: Any] = ["deviceId": String(repeating: "ab", count: 16), "deviceCert": Data(der).base64EncodedString(),
                                "deviceCaCert": Data([1, 2, 3]).base64EncodedString(),
                                "pluginSpkiSha256": pin ?? hex(pluginSpki), "notAfter": "2027-12-03T00:00:00.000Z"]
        return [6] + Bytes(try! JSONSerialization.data(withJSONObject: o))
    }

    func run(_ configure: (Plugin) -> Void = { _ in }, leaf: Bytes? = nil, expectPin: Bytes? = nil, enrollee: TestEnrollee = TestEnrollee()) -> (Result<Enrolled, Error>, Plugin) {
        let p = Plugin(responder: Responder(secret: secret, cb: cb, sid: RelayCodes.sidFor(lookup), adB: pluginSpki), enrollee: enrollee)
        p.finalReply = { e, csr in self.success(e, csr) }
        configure(p)
        let r = Result { try RelayPairingExchange.exchange(channel: p, leafSpkiSha256: leaf ?? pluginSpki, cb: cb, secret: secret, lookup: lookup,
                                                           deviceName: "Phone", key: enrollee, expectPin: expectPin) }
        return (r, p)
    }

    func code(_ r: Result<Enrolled, Error>) -> String? {
        if case .failure(let e) = r { return (e as? RelayError)?.code }
        return nil
    }

    func testHappyPath() throws {
        let (r, p) = run()
        let e = try r.get()
        XCTAssertEqual(e.pinHex, hex(pluginSpki)); XCTAssertEqual(e.deviceId.count, 32)
        XCTAssertEqual(e.certNotAfter, "2027-12-03T00:00:00.000Z")
        XCTAssertTrue(p.gotMsg3); XCTAssertTrue(p.gotMsg5)
    }

    func testTamperedTbNeverSendsMsg3() {
        let (r, p) = run { $0.tamperTb = true }
        XCTAssertEqual(code(r), "wrong_code")
        XCTAssertFalse(p.gotMsg3); XCTAssertFalse(p.gotMsg5)
    }

    func testLeafDifferentFromAuthenticatedIdentityNeverSendsMsg3() {
        let (r, p) = run(leaf: Bytes(repeating: 9, count: 32))
        XCTAssertEqual(code(r), "pin_mismatch"); XCTAssertFalse(p.gotMsg3)
    }

    func testExpectPinMismatchNeverSendsMsg3() {
        let (r, p) = run(expectPin: Bytes(repeating: 1, count: 32))
        XCTAssertEqual(code(r), "pin_mismatch"); XCTAssertFalse(p.gotMsg3)
    }

    func testExpectPinMatchSucceeds() throws {
        _ = try run(expectPin: pluginSpki).0.get()
    }

    func testStatusReplies() {
        XCTAssertEqual(code(run { $0.status = 1 }.0), "wrong_code")
        XCTAssertEqual(code(run { $0.status = 2 }.0), "code_refused")
        XCTAssertEqual(code(run { $0.status = 3 }.0), "protocol_error")
        XCTAssertEqual(code(run { $0.status = 9 }.0), "protocol_error")
    }

    func testStatusInsteadOfMsg2() {
        XCTAssertEqual(code(run { $0.firstReply = [4, 2] }.0), "code_refused")
        XCTAssertEqual(code(run { $0.firstReply = [4, 3] }.0), "protocol_error")
    }

    func testOversizeHandshakeFrameRejected() {
        let (r, _) = run { $0.firstReply = Bytes(repeating: 2, count: 257) }
        if case .success = r { XCTFail("accepted an oversize frame") }
    }

    func testEnrolErrors() {
        for c in ["csr_invalid", "csr_key_unsupported", "csr_key_mismatch", "bad_request"] {
            let (r, _) = run { $0.finalReply = { _, _ in [7] + Bytes(#"{"code":"\#(c)","message":"nope"}"#.utf8) } }
            XCTAssertEqual(code(r), c)
        }
        XCTAssertEqual(code(run { $0.finalReply = { _, _ in [7] + Bytes(#"{"code":"weird"}"#.utf8) } }.0), "protocol_error")
        XCTAssertEqual(code(run { $0.finalReply = { _, _ in [6] + Bytes("not json".utf8) } }.0), "protocol_error")
    }

    func testReplyPinDifferentFromProvenIsRejected() {
        let (r, _) = run { p in p.finalReply = { e, csr in self.success(e, csr, pin: hex(Bytes(repeating: 5, count: 32))) } }
        XCTAssertEqual(code(r), "pin_mismatch")
    }

    func testCertForAnotherKeyIsRejected() {
        let other = TestEnrollee()
        let (r, _) = run { p in p.finalReply = { e, csr in self.success(e, csr, cert: testCertificate(spki: other.spki)) } }
        XCTAssertEqual(code(r), "protocol_error")
    }

    func testMsg5CarriesNameAndCsr() throws {
        var captured: Bytes?
        let (r, _) = run { p in p.finalReply = { e, csr in captured = csr; return self.success(e, csr) } }
        _ = try r.get()
        XCTAssertEqual(captured?.first, 0x30)
    }
}
