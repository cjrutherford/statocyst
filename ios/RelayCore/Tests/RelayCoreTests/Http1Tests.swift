import XCTest
@testable import RelayCore

final class Http1Tests: XCTestCase {
    private func b(_ s: String) -> Bytes { Bytes(s.utf8) }
    private func str(_ x: Bytes) -> String { String(decoding: x, as: UTF8.self) }

    func testSerializeGet() {
        let req = Http1.serialize(method: "get", target: "/Audio/1/stream?static=true", hostHeader: "a.tunnel.test:8443",
                                  headers: [("Accept", "*/*"), ("Host", "evil"), ("Connection", "keep-alive"), ("Range", "bytes=100-199")])
        XCTAssertEqual(str(req), "GET /Audio/1/stream?static=true HTTP/1.1\r\nHost: a.tunnel.test:8443\r\nAccept: */*\r\nRange: bytes=100-199\r\nConnection: close\r\n\r\n")
    }

    func testSerializePostAndInjection() {
        let req = Http1.serialize(method: "POST", target: "/x", hostHeader: "h", headers: [("X-A", "ok\r\nEvil: 1"), ("Content-Type", "application/json")], body: b("{}"))
        XCTAssertEqual(str(req), "POST /x HTTP/1.1\r\nHost: h\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
    }

    func testRangeSanitizing() {
        XCTAssertEqual(Http1.sanitizedRange("bytes=0-"), "bytes=0-")
        XCTAssertEqual(Http1.sanitizedRange("bytes=-500"), "bytes=-500")
        XCTAssertEqual(Http1.sanitizedRange("bytes=0-1, 5-9"), "bytes=0-1,5-9")
        XCTAssertNil(Http1.sanitizedRange("bytes=9-1"))
        XCTAssertNil(Http1.sanitizedRange("bytes=-"))
        XCTAssertNil(Http1.sanitizedRange("items=0-1"))
        XCTAssertNil(Http1.sanitizedRange("bytes=a-b"))
        XCTAssertNil(Http1.sanitizedRange(nil))
        let req = Http1.serialize(method: "GET", target: "/", hostHeader: "h", headers: [("Range", "bytes=oops")])
        XCTAssertFalse(str(req).contains("Range"))
    }

    func testParseHead() throws {
        let raw = b("HTTP/1.1 206 Partial Content\r\nContent-Type: audio/mpeg\r\nContent-Range: bytes 0-3/10\r\nContent-Length: 4\r\n\r\nabcd")
        guard case .head(let h, let consumed) = try Http1.parseHead(raw) else { return XCTFail() }
        XCTAssertEqual(h.status, 206)
        XCTAssertEqual(h.reason, "Partial Content")
        XCTAssertEqual(h.value("content-range"), "bytes 0-3/10")
        XCTAssertEqual(str(Array(raw[consumed...])), "abcd")
    }

    func testParseHeadNeedMoreMalformedAndInterim() throws {
        XCTAssertEqual(try Http1.parseHead(b("HTTP/1.1 200 OK\r\nA: b\r\n")), .needMore)
        XCTAssertThrowsError(try Http1.parseHead(b("garbage\r\n\r\n")))
        XCTAssertThrowsError(try Http1.parseHead(b("HTTP/1.1 200 OK\r\nno colon\r\n\r\n")))
        XCTAssertThrowsError(try Http1.parseHead(Bytes(repeating: 65, count: Http1.maxHeadBytes + 10)))
        guard case .head(let h, _) = try Http1.parseHead(b("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n")) else { return XCTFail() }
        XCTAssertEqual(h.status, 204)
    }

    func testFieldsForResponseDropsFraming() throws {
        guard case .head(let h, _) = try Http1.parseHead(b("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nSet-Cookie: a\r\nset-cookie: b\r\nConnection: close\r\n\r\n")) else { return XCTFail() }
        XCTAssertEqual(h.fieldsForResponse, ["Set-Cookie": "a, b"])
    }

    private func head(_ status: Int, _ fields: [(String, String)]) -> Http1Head { Http1Head(status: status, reason: "", headers: fields.map { ($0.0, $0.1) }) }

    func testModeSelection() throws {
        XCTAssertEqual(try Http1Body.mode(method: "HEAD", head: head(200, [("Content-Length", "5")])), .none)
        XCTAssertEqual(try Http1Body.mode(method: "GET", head: head(304, [])), .none)
        XCTAssertEqual(try Http1Body.mode(method: "GET", head: head(200, [("Content-Length", "5")])), .length(5))
        XCTAssertEqual(try Http1Body.mode(method: "GET", head: head(200, [("Transfer-Encoding", "chunked"), ("Content-Length", "5")])), .chunked)
        XCTAssertEqual(try Http1Body.mode(method: "GET", head: head(200, [])), .untilClose)
        XCTAssertThrowsError(try Http1Body.mode(method: "GET", head: head(200, [("Content-Length", "5"), ("Content-Length", "6")])))
        XCTAssertThrowsError(try Http1Body.mode(method: "GET", head: head(200, [("Content-Length", "-1")])))
        XCTAssertThrowsError(try Http1Body.mode(method: "GET", head: head(200, [("Transfer-Encoding", "gzip")])))
    }

    func testContentLengthBodyAcrossFeeds() throws {
        var d = Http1Body(mode: .length(6))
        XCTAssertEqual(str(try d.feed(b("abc"))), "abc")
        XCTAssertFalse(d.isComplete)
        XCTAssertEqual(str(try d.feed(b("defEXTRA"))), "def")
        XCTAssertTrue(d.isComplete)
        try d.finish()
        var t = Http1Body(mode: .length(4))
        _ = try t.feed(b("ab"))
        XCTAssertThrowsError(try t.finish())
    }

    func testChunkedBodySplitAtEveryByte() throws {
        let wire = b("4\r\nWiki\r\n5;ext=1\r\npedia\r\nE\r\n in\r\n\r\nchunks.\r\n0\r\nTrailer: x\r\n\r\n")
        var d = Http1Body(mode: .chunked)
        var out = Bytes()
        for byte in wire { out += try d.feed([byte]) }
        XCTAssertEqual(str(out), "Wikipedia in\r\n\r\nchunks.")
        XCTAssertTrue(d.isComplete)
        var whole = Http1Body(mode: .chunked)
        XCTAssertEqual(str(try whole.feed(wire)), "Wikipedia in\r\n\r\nchunks.")
        XCTAssertTrue(whole.isComplete)
    }

    func testChunkedMalformedAndTruncated() throws {
        var bad = Http1Body(mode: .chunked)
        XCTAssertThrowsError(try bad.feed(b("zz\r\n")))
        var badEnd = Http1Body(mode: .chunked)
        XCTAssertThrowsError(try badEnd.feed(b("1\r\nabXX")))
        var cut = Http1Body(mode: .chunked)
        _ = try cut.feed(b("5\r\nhel"))
        XCTAssertThrowsError(try cut.finish())
    }

    func testCloseDelimitedAndNone() throws {
        var d = Http1Body(mode: .untilClose)
        XCTAssertEqual(str(try d.feed(b("all of it"))), "all of it")
        XCTAssertFalse(d.isComplete)
        try d.finish()
        XCTAssertTrue(d.isComplete)
        let n = Http1Body(mode: .none)
        XCTAssertTrue(n.isComplete)
    }
}
