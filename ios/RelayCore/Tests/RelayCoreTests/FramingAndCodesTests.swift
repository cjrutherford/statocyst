import XCTest
@testable import RelayCore

final class FramingAndCodesTests: XCTestCase {
    func testEncodeBigEndianLength() throws {
        XCTAssertEqual(try RelayFraming.encode([5, 6, 7]), [0, 0, 0, 3, 5, 6, 7])
        XCTAssertEqual(Array(try RelayFraming.encode(Bytes(repeating: 1, count: 16384)).prefix(4)), [0, 0, 0x40, 0])
    }

    func testEncodeRejectsEmptyAndOversize() {
        XCTAssertThrowsError(try RelayFraming.encode([]))
        XCTAssertThrowsError(try RelayFraming.encode(Bytes(repeating: 1, count: 16385)))
    }

    func testCheckedLengthLimits() throws {
        XCTAssertEqual(try RelayFraming.checkedLength([0, 0, 1, 0], max: 256), 256)
        XCTAssertThrowsError(try RelayFraming.checkedLength([0, 0, 0, 0], max: 256))
        XCTAssertThrowsError(try RelayFraming.checkedLength([0, 0, 1, 1], max: 256))
        XCTAssertThrowsError(try RelayFraming.checkedLength([0xff, 0xff, 0xff, 0xff], max: 16384))
        XCTAssertEqual(try RelayFraming.checkedLength([0, 0, 0x40, 0], max: 16384), 16384)
        XCTAssertThrowsError(try RelayFraming.checkedLength([0, 0, 0x40, 1], max: 16384))
    }

    func testReadRejectsOversizeBeforeAwaitingPayload() {
        let ch = MemoryChannel(incoming: [0, 0, 1, 1]) // announces 257 bytes, none follow
        XCTAssertThrowsError(try RelayFraming.read(ch, max: 256))
        XCTAssertEqual(ch.requested, [4]) // only the header was ever requested
    }

    func testReadRoundTrip() throws {
        let ch = MemoryChannel(incoming: try RelayFraming.encode([9, 8, 7]))
        XCTAssertEqual(try RelayFraming.read(ch), [9, 8, 7])
        XCTAssertThrowsError(try RelayFraming.read(ch)) // closed
    }

    func testCodeNormalisation() throws {
        let a = try RelayCodes.normalizePairingCode("k7qd-m2x9pw")
        XCTAssertEqual(a.lookup, "K7QD"); XCTAssertEqual(a.secret, "M2X9PW")
        let b = try RelayCodes.normalizePairingCode(" K7QD M2X9PW ")
        XCTAssertEqual(b.lookup + b.secret, "K7QDM2X9PW")
        let c = try RelayCodes.normalizePairingCode("K7QD-M2XOIL") // O->0, I->1, L->1
        XCTAssertEqual(c.secret, "M2X011")
    }

    func testCodeRejection() {
        for bad in ["", "K7QD-M2X9P", "K7QD-M2X9PWW", "K7QU-M2X9PW", "K7QD-M2X9P!", "    "] {
            XCTAssertThrowsError(try RelayCodes.normalizePairingCode(bad), bad) { e in
                XCTAssertEqual((e as? RelayError)?.code, "invalid_input")
            }
        }
        XCTAssertThrowsError(try RelayCodes.normalizePairingCode(nil))
    }

    func testRelayHost() throws {
        XCTAssertEqual(try RelayCodes.normalizeRelayHost("https://AbCde12345.tunnel.example.net/"), "abcde12345.tunnel.example.net")
        XCTAssertEqual(try RelayCodes.normalizeRelayHost("  a.b "), "a.b")
        for bad in ["", "localhost", "10.0.0.1", "a.b:443", "a.b/path", "-a.b", "a_b.c", "http://a.b", "a..b"] {
            XCTAssertThrowsError(try RelayCodes.normalizeRelayHost(bad), bad)
        }
    }

    func testSid() {
        // SHA-256("statocyst-relay/pair/sid/v1" || "K7QD")[0..<16], pinned by the cross-implementation vector.
        XCTAssertEqual(RelayCodes.sidFor("K7QD").count, 16)
        XCTAssertNotEqual(RelayCodes.sidFor("K7QD"), RelayCodes.sidFor("K7QE"))
    }

    func testRoutingMatchesOnlyHttpsRelayHost() {
        XCTAssertTrue(RelayRouting.matches(relayHost: "r.example.net", url: "https://R.example.net/Audio/1/stream"))
        XCTAssertFalse(RelayRouting.matches(relayHost: "r.example.net", url: "http://r.example.net/x"))
        XCTAssertFalse(RelayRouting.matches(relayHost: "r.example.net", url: "https://evil.example.net/x"))
        XCTAssertFalse(RelayRouting.matches(relayHost: "r.example.net", url: "https://r.example.net.evil.net/x"))
        XCTAssertFalse(RelayRouting.matches(relayHost: nil, url: "https://r.example.net/x"))
    }

    func testRelayDevParse() {
        let d = RelayDev.parse(Data(#"{"caPem":"PEM","resolve":{"A.Test":"10.0.2.2:18443","b.test":"127.0.0.1","c.test":"::1"}}"#.utf8))
        XCTAssertEqual(d.extraCaPem, "PEM")
        XCTAssertEqual(d.target("a.test")?.host, "10.0.2.2"); XCTAssertEqual(d.target("a.test")?.port, 18443)
        XCTAssertNil(d.target("b.test")?.port); XCTAssertEqual(d.target("c.test")?.host, "::1")
        XCTAssertEqual(RelayDev.parse(Data("nope".utf8)), RelayDev.none)
    }
}

/// In-memory RelayChannel. `incoming` is what the peer sends; `requested` records every read size.
final class MemoryChannel: RelayChannel {
    var incoming: Bytes
    var written: [Bytes] = []
    var requested: [Int] = []
    init(incoming: Bytes) { self.incoming = incoming }
    func read(exactly n: Int) throws -> Bytes {
        requested.append(n)
        guard incoming.count >= n else { throw RelayError("protocol_error", "closed") }
        defer { incoming.removeFirst(n) }
        return Array(incoming.prefix(n))
    }
    func write(_ data: Bytes) throws { written.append(data) }
}
