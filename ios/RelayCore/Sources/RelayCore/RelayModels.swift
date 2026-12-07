import Foundation

/// Everything needed to authenticate to the relay again. The private key never leaves the Keychain / Secure Enclave;
/// only its `keyAlias` is stored. JSON keys match the Android store.
public struct RelayIdentity: Codable, Equatable {
    public var relayHost: String
    public var deviceId: String
    public var deviceName: String
    public var keyAlias: String
    /// Base64 DER of the device certificate.
    public var deviceCert: String
    /// Base64 DER of the device CA. Informational only; never a trust root for the server.
    public var deviceCaCert: String
    /// Hex SHA-256 of the plugin identity SPKI (the pin).
    public var pluginSpkiSha256: String
    public var pairedAt: String
    public var certNotAfter: String

    public init(relayHost: String, deviceId: String, deviceName: String, keyAlias: String, deviceCert: String,
                deviceCaCert: String, pluginSpkiSha256: String, pairedAt: String, certNotAfter: String) {
        self.relayHost = relayHost; self.deviceId = deviceId; self.deviceName = deviceName; self.keyAlias = keyAlias
        self.deviceCert = deviceCert; self.deviceCaCert = deviceCaCert; self.pluginSpkiSha256 = pluginSpkiSha256
        self.pairedAt = pairedAt; self.certNotAfter = certNotAfter
    }

    public func toJson() -> Data? { try? JSONEncoder().encode(self) }

    /// nil when malformed (fails closed: treated as unpaired).
    public static func fromJson(_ d: Data) -> RelayIdentity? {
        guard let id = try? JSONDecoder().decode(RelayIdentity.self, from: d),
              !id.relayHost.isEmpty, !id.keyAlias.isEmpty, !id.deviceCert.isEmpty, id.pluginSpkiSha256.count == 64 else { return nil }
        return id
    }

    /// The `RelayStatus` JSON the web layer expects (no key material).
    public static func statusDictionary(_ id: RelayIdentity?) -> [String: Any] {
        let n = NSNull()
        return [
            "paired": id != nil,
            "relayHost": id?.relayHost ?? n,
            "deviceId": id?.deviceId ?? n,
            "deviceName": id?.deviceName ?? n,
            "pluginSpkiSha256": id?.pluginSpkiSha256 ?? n,
            "pairedAt": id?.pairedAt ?? n,
            "certNotAfter": id?.certNotAfter ?? n,
        ]
    }
}

/// Debug-only test-stack overrides (the app reads relay-dev.json only in DEBUG builds). Mirrors android RelayDev:
/// `{"caPem": "-----BEGIN CERTIFICATE-----...", "resolve": {"abcde12345.tunnel.localtest": "127.0.0.1:18443"}}`.
public struct RelayDev: Equatable {
    public var extraCaPem: String?
    public var resolve: [String: (host: String, port: Int?)]

    public static let none = RelayDev(extraCaPem: nil, resolve: [:])
    public static let fileName = "relay-dev.json"

    public init(extraCaPem: String?, resolve: [String: (host: String, port: Int?)]) { self.extraCaPem = extraCaPem; self.resolve = resolve }

    public static func == (a: RelayDev, b: RelayDev) -> Bool {
        a.extraCaPem == b.extraCaPem && a.resolve.count == b.resolve.count
            && a.resolve.allSatisfy { k, v in b.resolve[k].map { $0.host == v.host && $0.port == v.port } ?? false }
    }

    /// The address to connect to for `host`, or nil to use normal DNS and port 443.
    public func target(_ host: String) -> (host: String, port: Int?)? { resolve[host.lowercased()] }

    public static func parse(_ data: Data) -> RelayDev {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return .none }
        var map: [String: (host: String, port: Int?)] = [:]
        for (host, v) in (o["resolve"] as? [String: Any]) ?? [:] {
            guard let s = v as? String, !s.isEmpty else { continue }
            if let i = s.lastIndex(of: ":"), !s.contains("::"), i != s.startIndex {
                map[host.lowercased()] = (String(s[..<i]), Int(s[s.index(after: i)...]))
            } else {
                map[host.lowercased()] = (s, nil)
            }
        }
        let ca = (o["caPem"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return RelayDev(extraCaPem: ca, resolve: map)
    }
}

public enum RelayRouting {
    /// True when `url` is https and addresses `relayHost`. Only such requests may carry the client certificate.
    public static func matches(relayHost: String?, url: String?) -> Bool {
        guard let relayHost = relayHost, !relayHost.isEmpty, let url = url, let u = URL(string: url),
              u.scheme?.lowercased() == "https", let h = u.host else { return false }
        return h.lowercased() == relayHost.lowercased()
    }
}

/// Pure parts of the song-share calls (PROTOCOL.md section 7), so they are testable off-device.
public enum RelayShares {
    public static let path = "/StatocystRelay/Shares"

    public static func createBody(itemId: String, expiresInHours: Int?) -> Data {
        var o: [String: Any] = ["itemId": itemId]
        if let h = expiresInHours { o["expiresInHours"] = h }
        return (try? JSONSerialization.data(withJSONObject: o)) ?? Data()
    }

    /// Maps a plugin error response ({"error","message"}) to a RelayError: the `error` field passes through as the code.
    public static func error(status: Int, body: Data) -> RelayError {
        let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let message = (o?["message"] as? String) ?? "The relay refused the request (HTTP \(status))."
        if let code = o?["error"] as? String, !code.isEmpty { return RelayError(code, message) }
        switch status {
        case 401: return RelayError("missing_token", message)
        case 403: return RelayError("forbidden", message)
        case 404: return RelayError("not_found", message)
        case 429: return RelayError("rate_limited", message)
        case 400: return RelayError("bad_request", message)
        case 502: return RelayError("jellyfin_unavailable", message)
        default: return RelayError("network", message)
        }
    }

    /// 404 always means not_found, whatever the body says. On the direct API a bare 404 (no error code) means the plugin is
    /// missing or too old, so it maps to plugin_missing.
    public static func errorFor(status: Int, body: Data, direct: Bool = false) -> RelayError {
        if direct, status == 404 {
            let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            if ((o?["error"] as? String) ?? "").isEmpty {
                return RelayError("plugin_missing", "Install or update the Statocyst plugin on this server.")
            }
        }
        return status == 404 ? RelayError("not_found", error(status: 404, body: body).message) : error(status: status, body: body)
    }

    // MARK: Direct sharing (Jellyfin's own public HTTPS address, no relay)

    public static let directPath = "/StatocystRelay/DirectShares"
    private static let privateSuffixes = [".localhost", ".local", ".lan", ".home.arpa", ".internal", ".localdomain"]

    /// Same lexical rules as the plugin's PublicHost.IsPublicDnsName. No DNS lookup is made.
    public static func isPublicHost(_ raw: String?) -> Bool {
        guard var host = raw?.trimmingCharacters(in: .whitespaces).lowercased() else { return false }
        if host.hasSuffix(".") { host.removeLast() }
        if host.isEmpty || host.count > 253 || host == "localhost" || host.hasPrefix("[") || host.contains(":") { return false }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if labels.count < 2 { return false }
        for l in labels {
            if l.isEmpty || l.count > 63 || l.hasPrefix("-") || l.hasSuffix("-") { return false }
            if !l.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) { return false }
        }
        if labels.last!.allSatisfy({ $0.isNumber }) { return false }
        return !privateSuffixes.contains(where: { host.hasSuffix($0) })
    }

    /// `scheme://host[:port][/basepath]` of the stored [serverUrl] when it is http or https, else nil. Any connected server
    /// (LAN, .local, http) may be asked; the plugin decides the public address and normalizeInfo requires that to be https.
    public static func directBase(serverUrl: String?) -> String? {
        guard let s = serverUrl, let u = URL(string: s), let scheme = u.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = u.host, !host.isEmpty else { return nil }
        var path = u.path
        while path.hasSuffix("/") { path.removeLast() }
        return scheme + "://" + host.lowercased() + (u.port.map { ":\($0)" } ?? "") + path
    }

    /// Normalises a DirectShares/Info response to {enabled, baseUrl, reason}, nil when malformed.
    public static func normalizeInfo(_ body: Data) -> [String: Any]? {
        guard let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any], let enabled = o["enabled"] as? Bool else { return nil }
        let baseUrl = o["baseUrl"] as? String
        // The link recipients open must be https; the connection URL is not judged.
        if enabled, URL(string: baseUrl ?? "")?.scheme?.lowercased() != "https" {
            return ["enabled": false, "baseUrl": baseUrl ?? NSNull(), "reason": "insecure_public_url"]
        }
        return ["enabled": enabled, "baseUrl": baseUrl ?? NSNull(), "reason": (o["reason"] as? String) ?? NSNull()]
    }

    static let shareKeys = ["id", "itemId", "title", "artist", "createdAt", "expiresAt", "consumedAt", "status"]

    /// Normalises a list response to the documented keys, with NSNull for absent ones.
    public static func normalizeList(_ body: Data) -> [[String: Any]]? {
        guard let arr = (try? JSONSerialization.jsonObject(with: body)) as? [[String: Any]] else { return nil }
        return arr.map { item in
            var out: [String: Any] = [:]
            for k in shareKeys { out[k] = item[k] ?? NSNull() }
            return out
        }
    }

    public static func normalizeCreated(_ body: Data) -> [String: Any]? {
        guard let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
              let id = o["id"] as? String, let url = o["url"] as? String else { return nil }
        return ["id": id, "url": url, "expiresAt": o["expiresAt"] ?? NSNull()]
    }
}
