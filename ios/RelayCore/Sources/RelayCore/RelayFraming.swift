import Foundation

/// Mirrors RelayErrorCode in libs/contracts (PROTOCOL.md error codes plus transport failures).
public struct RelayError: Error, Equatable {
    public let code: String
    public let message: String
    public init(_ code: String, _ message: String) { self.code = code; self.message = message }
}

/// A blocking, ordered byte stream. The app backs it with an NWConnection; tests back it with memory.
public protocol RelayChannel: AnyObject {
    /// Returns exactly `n` bytes or throws (connection closed, timeout).
    func read(exactly n: Int) throws -> Bytes
    func write(_ data: Bytes) throws
}

/// Pairing message framing: `u32 big-endian length | payload` (PROTOCOL.md section 3).
public enum RelayFraming {
    /// Limit for messages 1 to 4; messages 5 to 7 may reach `maxEnrollFrame`.
    public static let maxHandshakeFrame = 256
    public static let maxEnrollFrame = 16384

    public struct FrameError: Error, Equatable { public let message: String }

    public static func encode(_ payload: Bytes) throws -> Bytes {
        guard !payload.isEmpty, payload.count <= maxEnrollFrame else {
            throw FrameError(message: "frame payload of \(payload.count) bytes is out of range")
        }
        let n = UInt32(payload.count)
        return [UInt8(n >> 24), UInt8((n >> 16) & 0xff), UInt8((n >> 8) & 0xff), UInt8(n & 0xff)] + payload
    }

    /// Length of the next frame from a 4-byte header, validated against 1...max.
    public static func checkedLength(_ header: Bytes, max: Int) throws -> Int {
        guard header.count == 4 else { throw FrameError(message: "short frame header") }
        let n = (Int(header[0]) << 24) | (Int(header[1]) << 16) | (Int(header[2]) << 8) | Int(header[3])
        guard n >= 1, n <= max else { throw FrameError(message: "frame length \(n) is outside 1...\(max)") }
        return n
    }

    /// Reads one whole frame; the length is rejected before any payload byte is awaited or allocated.
    public static func read(_ ch: RelayChannel, max: Int = maxHandshakeFrame) throws -> Bytes {
        let n = try checkedLength(try ch.read(exactly: 4), max: max)
        return try ch.read(exactly: n)
    }

    public static func write(_ ch: RelayChannel, _ payload: Bytes) throws {
        try ch.write(try encode(payload))
    }
}

public enum RelayCodes {
    private static let crockford = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    /// Upper-cases, drops `-` and spaces, maps O to 0 and I/L to 1; returns lookup (4) and secret (6).
    public static func normalizePairingCode(_ input: String?) throws -> (lookup: String, secret: String) {
        var n = ""
        for ch in (input ?? "").uppercased() {
            if ch == "-" || ch.isWhitespace { continue }
            switch ch {
            case "O": n.append("0")
            case "I", "L": n.append("1")
            default: n.append(ch)
            }
        }
        guard n.count == 10, n.allSatisfy({ crockford.contains($0) }) else {
            throw RelayError("invalid_input", "The pairing code is 10 characters, like K7QD-M2X9PW.")
        }
        return (String(n.prefix(4)), String(n.suffix(6)))
    }

    private static func isLabel(_ s: Substring) -> Bool {
        let u = Array(s.utf8)
        guard (1...63).contains(u.count) else { return false }
        func ok(_ c: UInt8) -> Bool { (97...122).contains(c) || (48...57).contains(c) }
        guard ok(u.first!), ok(u.last!) else { return false }
        return u.allSatisfy { ok($0) || $0 == 45 }
    }

    /// Accepts `host` and `https://host/`; rejects IP literals, ports and paths.
    public static func normalizeRelayHost(_ input: String?) throws -> String {
        var host = (input ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if host.hasPrefix("https://") { host.removeFirst("https://".count) }
        while host.hasSuffix("/") { host.removeLast() }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        let numeric = !host.isEmpty && host.allSatisfy { $0.isNumber || $0 == "." }
        guard host.utf8.count <= 253, labels.count >= 2, labels.allSatisfy(isLabel), !numeric else {
            throw RelayError("invalid_input", "Enter the relay hostname, like abcde12345.tunnel.example.net.")
        }
        return host
    }

    /// First 16 bytes of SHA-256("statocyst-relay/pair/sid/v1" || lookup).
    public static func sidFor(_ lookup: String) -> Bytes {
        Array(Pake.sha256(Bytes("statocyst-relay/pair/sid/v1".utf8) + Bytes(lookup.utf8)).prefix(16))
    }
}
