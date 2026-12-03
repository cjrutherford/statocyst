import XCTest
@testable import RelayCore

final class SharesAndIdentityTests: XCTestCase {
    func testPluginErrorCodePassesThrough() {
        for (status, code) in [(401, "missing_token"), (403, "forbidden"), (403, "sharing_disabled"), (400, "bad_request"),
                               (429, "rate_limited"), (502, "jellyfin_unavailable")] {
            let body = Data(#"{"error":"\#(code)","message":"m"}"#.utf8)
            let e = RelayShares.errorFor(status: status, body: body)
            XCTAssertEqual(e.code, code); XCTAssertEqual(e.message, "m")
        }
    }

    func test404IsNotFound() {
        XCTAssertEqual(RelayShares.errorFor(status: 404, body: Data()).code, "not_found")
        XCTAssertEqual(RelayShares.errorFor(status: 404, body: Data(#"{"error":"x"}"#.utf8)).code, "not_found")
    }

    func testStatusFallbackWhenBodyIsNotJson() {
        XCTAssertEqual(RelayShares.errorFor(status: 429, body: Data("slow down".utf8)).code, "rate_limited")
        XCTAssertEqual(RelayShares.errorFor(status: 401, body: Data()).code, "missing_token")
        XCTAssertEqual(RelayShares.errorFor(status: 500, body: Data()).code, "network")
    }

    func testCreateBody() throws {
        let a = try JSONSerialization.jsonObject(with: RelayShares.createBody(itemId: "abc", expiresInHours: 24)) as! [String: Any]
        XCTAssertEqual(a["itemId"] as? String, "abc"); XCTAssertEqual(a["expiresInHours"] as? Int, 24)
        let b = try JSONSerialization.jsonObject(with: RelayShares.createBody(itemId: "abc", expiresInHours: nil)) as! [String: Any]
        XCTAssertNil(b["expiresInHours"])
    }

    func testNormalizeCreatedAndList() {
        let c = RelayShares.normalizeCreated(Data(#"{"id":"i","url":"https://x/s/t","expiresAt":"2027-01-01T00:00:00Z","extra":1}"#.utf8))
        XCTAssertEqual(c?["id"] as? String, "i"); XCTAssertNil(c?["extra"])
        XCTAssertNil(RelayShares.normalizeCreated(Data(#"{"id":"i"}"#.utf8)))
        let l = RelayShares.normalizeList(Data(#"[{"id":"i","itemId":"a","title":"T","artist":"A","createdAt":"c","expiresAt":"e","consumedAt":null,"status":"active"}]"#.utf8))
        XCTAssertEqual(l?.count, 1); XCTAssertEqual(l?[0]["status"] as? String, "active"); XCTAssertTrue(l?[0]["consumedAt"] is NSNull)
        XCTAssertNil(RelayShares.normalizeList(Data(#"{"nope":1}"#.utf8)))
    }

    func testIdentityJsonRoundTripAndFailClosed() throws {
        let id = RelayIdentity(relayHost: "a.b", deviceId: String(repeating: "a", count: 32), deviceName: "P", keyAlias: "k", deviceCert: "AAAA",
                               deviceCaCert: "BBBB", pluginSpkiSha256: String(repeating: "c", count: 64), pairedAt: "t", certNotAfter: "t2")
        let back = RelayIdentity.fromJson(id.toJson()!)
        XCTAssertEqual(back, id)
        XCTAssertNil(RelayIdentity.fromJson(Data("{}".utf8)))
        var short = id; short.pluginSpkiSha256 = "abc"
        XCTAssertNil(RelayIdentity.fromJson(short.toJson()!))
        let st = RelayIdentity.statusDictionary(nil)
        XCTAssertEqual(st["paired"] as? Bool, false); XCTAssertTrue(st["relayHost"] is NSNull)
        XCTAssertEqual(RelayIdentity.statusDictionary(id)["relayHost"] as? String, "a.b")
    }
}
