import XCTest
@testable import RelayCore

/// Same vectors as android CpaceTest (draft-irtf-cfrg-cpace-20 Appendix B.1 plus Statocyst cases and negatives).
final class CpaceTests: XCTestCase {
    static func vectors() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("vectors.json")
        return try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    }
    func h(_ s: String) -> Bytes { unhex(s)! }

    func check(_ c: [String: Any], ci: Bytes) throws {
        let name = c["name"] as! String, o = c["out"] as! [String: String]
        let prs = h(c["prs_hex"] as! String), sid = h(c["sid"] as! String)
        let adA = h(c["adA"] as! String), adB = h(c["adB"] as! String), ya = h(c["ya"] as! String), yb = h(c["yb"] as! String)
        XCTAssertEqual(o["gen_str"], hex(Pake.generatorString(prs, ci, sid)), "\(name) gen_str")
        XCTAssertEqual(o["g"], hex(Pake.calculateGenerator(prs, ci, sid)), "\(name) g")
        let yA = try Pake.share(prs, ci, sid, ya), yB = try Pake.share(prs, ci, sid, yb)
        XCTAssertEqual(o["Ya"], hex(yA), "\(name) Ya"); XCTAssertEqual(o["Yb"], hex(yB), "\(name) Yb")
        let a = try Pake.derive(sid, ya, yB, yA, adA, yB, adB), b = try Pake.derive(sid, yb, yA, yA, adA, yB, adB)
        XCTAssertEqual(o["isk"], hex(a.isk), "\(name) isk(a)"); XCTAssertEqual(o["isk"], hex(b.isk), "\(name) isk(b)")
        XCTAssertEqual(o["mac_key"], hex(a.mac), "\(name) mac")
        XCTAssertEqual(o["Ta"], hex(Pake.tag(a.mac, yA, adA)), "\(name) Ta")
        XCTAssertEqual(o["Tb"], hex(Pake.tag(a.mac, yB, adB)), "\(name) Tb")
    }

    func testDraftVector() throws {
        let dv = try Self.vectors()["draft_vector"] as! [String: Any]
        try check(dv, ci: h(dv["ci"] as! String))
    }

    func testStatocystCases() throws {
        let cases = try Self.vectors()["cases"] as! [[String: Any]]
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            XCTAssertEqual(c["ci"] as? String, hex(Pake.ciFor(h(c["cb"] as! String))))
            try check(c, ci: h(c["ci"] as! String))
        }
    }

    func testNegativeScenarios() throws {
        let v = try Self.vectors()
        let base = v["base"] as! [String: Any]
        func pick(_ n: [String: Any], _ who: String, _ k: String) -> String {
            if let m = n[who] as? [String: Any], let s = m[k] as? String, !s.isEmpty { return s }
            return base[k] as! String
        }
        for n in v["negatives"] as! [[String: Any]] {
            let nm = n["name"] as! String, expect = n["expect"] as! String
            let a = n["a"] as? [String: Any] ?? [:]
            let ini = Initiator(secret: pick(n, "a", "prs"), cb: h(pick(n, "a", "cb")), sid: h(pick(n, "a", "sid")), adA: h(pick(n, "a", "device_fp")),
                                expect: (a["expect_plugin"] as? String).map(h), y: h(pick(n, "a", "ya")))
            let rsp = Responder(secret: pick(n, "b", "prs"), cb: h(pick(n, "b", "cb")), sid: h(pick(n, "b", "sid")), adB: h(pick(n, "b", "plugin_id")), y: h(pick(n, "b", "yb")))
            let tamper = n["tamper"] as? [String: Any]
            var m1 = try ini.msg1()
            if let t = tamper?["adA"] as? String { m1 = Array(m1[0..<33]) + h(t) }
            var res: String
            if n["replay"] as? Bool == true {
                let hi = Initiator(secret: base["prs"] as! String, cb: h(base["cb"] as! String), sid: h(base["sid"] as! String), adA: h(base["device_fp"] as! String), expect: nil, y: h(base["ya"] as! String))
                let hr = Responder(secret: base["prs"] as! String, cb: h(base["cb"] as! String), sid: h(base["sid"] as! String), adB: h(base["plugin_id"] as! String), y: h(base["yb"] as! String))
                let rec1 = try hi.msg1(); let rec3 = try hi.onMsg2(try hr.onMsg1(rec1)).msg3; _ = try rsp.onMsg1(rec1)
                do { _ = try rsp.onMsg3(rec3); res = "ok" } catch { res = "responder_rejects_ta" }
            } else {
                var m2 = try rsp.onMsg1(m1)
                if let t = tamper?["adB"] as? String { m2 = Array(m2[0..<33]) + h(t) + Array(m2[65..<97]) }
                do {
                    let m3 = try ini.onMsg2(m2).msg3
                    do { _ = try rsp.onMsg3(m3); res = "ok" } catch { res = "responder_rejects_ta" }
                } catch let e as PakeError {
                    res = e.identity ? "initiator_rejects_identity" : "initiator_rejects_tb"
                }
            }
            XCTAssertEqual(res, expect, "scenario \(nm)")
        }
    }

    func testX25519RejectsLowOrderPoint() {
        XCTAssertThrowsError(try Pake.x25519(Pake.rnd(), Bytes(repeating: 0, count: 32)))
    }

    func testPrependLenAndHex() {
        XCTAssertEqual(Pake.prependLen([1, 2]), [2, 1, 2])
        XCTAssertEqual(Pake.prependLen(Bytes(repeating: 7, count: 200)).prefix(2), [0xc8, 0x01])
        XCTAssertEqual(unhex("00ff"), [0, 255]); XCTAssertNil(unhex("0")); XCTAssertNil(unhex("zz"))
        XCTAssertFalse(constantTimeEquals([1], [1, 2])); XCTAssertTrue(constantTimeEquals([1, 2], [1, 2]))
    }
}
