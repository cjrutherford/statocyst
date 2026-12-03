import Foundation

/// Minimal HTTP/1.1 framing for the DEBUG-only relay dev transport (a hand-rolled client over NWConnection, so the TLS
/// SNI stays on the relay hostname while the TCP target is a dev address). Platform independent and unit tested; the app
/// compiles this file directly. Never used by release builds.
public struct Http1Head: Equatable {
    public var status: Int
    public var reason: String
    /// Header fields in wire order, names as received.
    public var headers: [(name: String, value: String)]

    public init(status: Int, reason: String, headers: [(name: String, value: String)]) {
        self.status = status; self.reason = reason; self.headers = headers
    }

    public static func == (a: Http1Head, b: Http1Head) -> Bool {
        a.status == b.status && a.reason == b.reason && a.headers.count == b.headers.count
            && zip(a.headers, b.headers).allSatisfy { $0.name == $1.name && $0.value == $1.value }
    }

    public func value(_ name: String) -> String? {
        headers.first { $0.name.lowercased() == name.lowercased() }?.value
    }

    /// Header fields as a dictionary, repeated names joined with ", ". Framing headers are dropped because the body is
    /// delivered already decoded.
    public var fieldsForResponse: [String: String] {
        var out: [String: String] = [:]
        for (n, v) in headers {
            let l = n.lowercased()
            if l == "transfer-encoding" || l == "connection" || l == "keep-alive" { continue }
            if let key = out.keys.first(where: { $0.lowercased() == l }) { out[key] = out[key]! + ", " + v } else { out[n] = v }
        }
        return out
    }
}

public enum Http1Error: Error, Equatable {
    case malformedHead
    case malformedBody
    case truncatedBody
    case headTooLarge
}

public enum Http1 {
    public static let maxHeadBytes = 64 * 1024

    private static let reserved: Set<String> = ["host", "connection", "content-length", "transfer-encoding", "proxy-connection", "keep-alive", "upgrade", "te"]

    /// `bytes=a-b`, `bytes=a-`, `bytes=-n`, or a comma list of those. Anything else is dropped rather than forwarded.
    public static func sanitizedRange(_ value: String?) -> String? {
        guard let v = value?.trimmingCharacters(in: .whitespaces), v.lowercased().hasPrefix("bytes=") else { return nil }
        let spec = v.dropFirst(6)
        let parts = spec.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        guard !parts.isEmpty, parts.count <= 8 else { return nil }
        for p in parts {
            let ends = p.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            guard ends.count == 2, !(ends[0].isEmpty && ends[1].isEmpty),
                  ends.allSatisfy({ $0.isEmpty || ($0.count <= 15 && $0.allSatisfy { $0.isASCII && $0.isNumber }) }) else { return nil }
            if let a = Int(ends[0]), let b = Int(ends[1]), a > b { return nil }
        }
        return "bytes=" + parts.joined(separator: ",")
    }

    private static func clean(_ s: String) -> Bool { !s.contains("\r") && !s.contains("\n") && !s.contains("\0") }

    /// Serialises one request with `Connection: close`. Host, framing and hop-by-hop headers from the caller are ignored;
    /// a `Range` header is passed through only when it is well formed; `Content-Length` is set from the body.
    public static func serialize(method: String, target: String, hostHeader: String, headers: [(name: String, value: String)],
                                 body: Bytes = []) -> Bytes {
        var s = "\(method.uppercased()) \(target.isEmpty ? "/" : target) HTTP/1.1\r\nHost: \(hostHeader)\r\n"
        for (n, v) in headers {
            let l = n.lowercased()
            guard clean(n), clean(v), !n.isEmpty, !n.contains(":"), !reserved.contains(l) else { continue }
            if l == "range" {
                if let r = sanitizedRange(v) { s += "Range: \(r)\r\n" }
                continue
            }
            s += "\(n): \(v)\r\n"
        }
        if !body.isEmpty || ["POST", "PUT", "PATCH"].contains(method.uppercased()) { s += "Content-Length: \(body.count)\r\n" }
        s += "Connection: close\r\n\r\n"
        return Bytes(s.utf8) + body
    }

    public enum HeadResult: Equatable {
        case needMore
        /// `consumed` bytes of the buffer belong to the head; the rest is body.
        case head(Http1Head, consumed: Int)
    }

    /// Parses a status line and header block out of `buf`. 1xx interim responses (except 101) are skipped.
    public static func parseHead(_ buf: Bytes) throws -> HeadResult {
        var offset = 0
        while true {
            let rest = buf[offset...]
            guard let end = findCRLFCRLF(rest) else {
                if buf.count - offset > maxHeadBytes { throw Http1Error.headTooLarge }
                return .needMore
            }
            let block = Array(buf[offset..<end])
            let consumed = end + 4
            guard let text = String(bytes: block, encoding: .utf8) ?? String(bytes: block, encoding: .isoLatin1) else { throw Http1Error.malformedHead }
            var lines = text.components(separatedBy: "\r\n")
            let statusLine = lines.removeFirst()
            let sp = statusLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
            guard sp.count >= 2, sp[0].hasPrefix("HTTP/1."), let status = Int(sp[1]), (100...599).contains(status) else { throw Http1Error.malformedHead }
            var headers: [(name: String, value: String)] = []
            for line in lines where !line.isEmpty {
                guard let colon = line.firstIndex(of: ":"), colon != line.startIndex,
                      !line.first!.isWhitespace else { throw Http1Error.malformedHead }
                headers.append((String(line[..<colon]), line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)))
            }
            if (100...199).contains(status) && status != 101 { offset = consumed; continue }
            return .head(Http1Head(status: status, reason: sp.count > 2 ? String(sp[2]) : "", headers: headers), consumed: consumed)
        }
    }

    private static func findCRLFCRLF(_ b: ArraySlice<UInt8>) -> Int? {
        guard b.count >= 4 else { return nil }
        var i = b.startIndex
        let last = b.endIndex - 4
        while i <= last {
            if b[i] == 13 && b[i + 1] == 10 && b[i + 2] == 13 && b[i + 3] == 10 { return i }
            i += 1
        }
        return nil
    }
}

/// Body framing for one response: chosen from the request method and response head, then fed the raw bytes that follow the
/// head and yields decoded payload bytes.
public struct Http1Body {
    public enum Mode: Equatable {
        case none
        case length(Int)
        case chunked
        case untilClose
    }

    /// RFC 9112 section 6.3: HEAD, 1xx, 204 and 304 have no body; chunked wins over Content-Length; otherwise the length,
    /// otherwise the body runs until the server closes.
    public static func mode(method: String, head: Http1Head) throws -> Mode {
        if method.uppercased() == "HEAD" || head.status == 204 || head.status == 304 || (100...199).contains(head.status) { return .none }
        if let te = head.value("Transfer-Encoding") {
            let codings = te.lowercased().split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
            guard codings.last == "chunked", codings.filter({ $0 != "chunked" }).allSatisfy({ $0 == "identity" }) else { throw Http1Error.malformedBody }
            return .chunked
        }
        let lengths = head.headers.filter { $0.name.lowercased() == "content-length" }.map { $0.value }
        if let first = lengths.first {
            guard lengths.allSatisfy({ $0 == first }), first.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(first) else { throw Http1Error.malformedBody }
            return .length(n)
        }
        return .untilClose
    }

    private enum State { case size, data(Int), dataEnd, trailers, done }

    public let mode: Mode
    private var remaining: Int
    private var state: State = .size
    private var line = Bytes()
    public private(set) var isComplete: Bool

    public init(mode: Mode) {
        self.mode = mode
        switch mode {
        case .none: remaining = 0; isComplete = true
        case .length(let n): remaining = n; isComplete = n == 0
        case .chunked: remaining = 0; isComplete = false
        case .untilClose: remaining = 0; isComplete = false
        }
    }

    /// Feeds raw bytes, returns decoded payload. Bytes after the end of the body are ignored.
    public mutating func feed(_ bytes: Bytes) throws -> Bytes {
        if isComplete { return [] }
        switch mode {
        case .none: return []
        case .untilClose: return bytes
        case .length:
            let take = min(remaining, bytes.count)
            remaining -= take
            if remaining == 0 { isComplete = true }
            return Array(bytes[0..<take])
        case .chunked: return try feedChunked(bytes)
        }
    }

    /// Call when the connection closes. A close-delimited body completes; anything else must already be complete.
    public mutating func finish() throws {
        if isComplete { return }
        if mode == .untilClose { isComplete = true; return }
        throw Http1Error.truncatedBody
    }

    private mutating func feedChunked(_ bytes: Bytes) throws -> Bytes {
        var out = Bytes()
        var i = 0
        while i < bytes.count && !isComplete {
            switch state {
            case .size, .trailers:
                let b = bytes[i]; i += 1
                line.append(b)
                if line.count > 4096 { throw Http1Error.malformedBody }
                guard b == 10 else { continue }
                guard line.count >= 2, line[line.count - 2] == 13 else { throw Http1Error.malformedBody }
                let text = String(bytes: line.dropLast(2), encoding: .ascii) ?? ""
                line.removeAll(keepingCapacity: true)
                if case .trailers = state {
                    if text.isEmpty { state = .done; isComplete = true }
                    continue
                }
                let hex = text.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0].trimmingCharacters(in: .whitespaces)
                guard !hex.isEmpty, hex.count <= 15, hex.allSatisfy({ $0.isHexDigit }), let size = Int(hex, radix: 16) else { throw Http1Error.malformedBody }
                state = size == 0 ? .trailers : .data(size)
            case .data(let left):
                let take = min(left, bytes.count - i)
                out.append(contentsOf: bytes[i..<(i + take)])
                i += take
                state = take == left ? .dataEnd : .data(left - take)
            case .dataEnd:
                line.append(bytes[i]); i += 1
                if line.count == 2 {
                    guard line == [13, 10] else { throw Http1Error.malformedBody }
                    line.removeAll(keepingCapacity: true)
                    state = .size
                }
            case .done: break
            }
        }
        return out
    }
}
