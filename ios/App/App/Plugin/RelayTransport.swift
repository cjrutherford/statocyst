import Foundation
import Security
#if canImport(RelayCore)
import RelayCore
#endif

/// Owns the paired identity and the pinned mTLS configuration for the process.
final class RelayService {
    static let shared = RelayService()

    struct Config {
        let identity: RelayIdentity
        let dev: RelayDev
        let secIdentity: SecIdentity
        let pin: Bytes
    }

    private let lock = NSLock()
    private var loaded = false
    private var config: Config?
    private var identity: RelayIdentity?
    private var pairing = false

    /// The routing config, loaded lazily. Nil when unpaired or when the device key or certificate is gone.
    func current() -> Config? {
        lock.lock(); defer { lock.unlock() }
        if !loaded { apply(RelayStore.load()); loaded = true }
        return config
    }

    func status() -> RelayIdentity? { _ = current(); lock.lock(); defer { lock.unlock() }; return identity }

    private func apply(_ id: RelayIdentity?) {
        identity = id
        config = nil
        guard let id = id else { return }
        guard let key = DeviceKey.load(alias: id.keyAlias), let der = Data(base64Encoded: id.deviceCert),
              let secId = key.identity(certificateDer: der), let pin = unhex(id.pluginSpkiSha256) else {
            identity = nil // the key or certificate is gone: treat as unpaired
            return
        }
        config = Config(identity: id, dev: RelayDevLoader.load(), secIdentity: secId, pin: pin)
    }

    private static func newAlias() -> String {
        "statocyst_relay_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(12))
    }

    private static func now() -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date())
    }

    /// Blocking. Throws RelayError.
    func pair(host: String, code: String, deviceName: String) throws -> RelayIdentity {
        lock.lock()
        if pairing { lock.unlock(); throw RelayError("invalid_input", "A pairing is already in progress.") }
        pairing = true
        lock.unlock()
        var alias: String?
        defer {
            if let a = alias { DeviceKey.delete(alias: a) } // a failed attempt leaves no key behind
            lock.lock(); pairing = false; lock.unlock()
        }
        let relayHost = try RelayCodes.normalizeRelayHost(host)
        let (lookup, secret) = try RelayCodes.normalizePairingCode(code)
        let name = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty || name.count > 64 { throw RelayError("invalid_input", "The device name must be 1 to 64 characters.") }
        // Re-pairing the same relay must prove the identity this device already trusts.
        let existing = status()
        let expectPin = existing.flatMap { $0.relayHost == relayHost ? unhex($0.pluginSpkiSha256) : nil }
        let newAlias = Self.newAlias()
        alias = newAlias
        let key: DeviceKey
        do { key = try DeviceKey.generate(alias: newAlias) } catch { throw RelayError("internal_error", "The device key could not be created.") }
        let enrolled = try RelayPairingNW.pair(relayHost: relayHost, secret: secret, lookup: lookup, deviceName: name,
                                               key: key, dev: RelayDevLoader.load(), expectPin: expectPin)
        let id = RelayIdentity(relayHost: relayHost, deviceId: enrolled.deviceId, deviceName: name, keyAlias: newAlias,
                               deviceCert: enrolled.certDer, deviceCaCert: enrolled.caCertDer, pluginSpkiSha256: enrolled.pinHex,
                               pairedAt: Self.now(), certNotAfter: enrolled.certNotAfter)
        guard let der = Data(base64Encoded: enrolled.certDer), key.identity(certificateDer: der) != nil else {
            throw RelayError("internal_error", "The device certificate could not be stored.")
        }
        try RelayStore.save(id)
        lock.lock(); apply(id); loaded = true; lock.unlock()
        if let old = existing?.keyAlias, old != newAlias { DeviceKey.delete(alias: old) }
        alias = nil
        return id
    }

    func unpair() {
        let old = status()
        lock.lock()
        RelayStore.clear()
        config = nil; identity = nil; loaded = true
        lock.unlock()
        if let a = old?.keyAlias { DeviceKey.delete(alias: a) }
    }
}

/// URLSession challenge handling for the paired relay host only: verify the chain and hostname against the system roots AND pin the leaf SPKI, present the device
/// identity for mTLS. Any other host gets default handling, so ordinary traffic is untouched.
enum RelayChallenge {
    private static let lock = NSLock()
    private static var lastFailure: (RelayError, Date)?

    /// The pin failure recorded by a just-cancelled challenge, if recent.
    static func takeFailure() -> RelayError? {
        lock.lock(); defer { lock.unlock() }
        defer { lastFailure = nil }
        if let (e, at) = lastFailure, Date().timeIntervalSince(at) < 30 { return e }
        return nil
    }

    static func record(_ e: RelayError) { lock.lock(); lastFailure = (e, Date()); lock.unlock() }

    static func handlesHost(_ host: String, _ cfg: RelayService.Config) -> Bool {
        let h = host.lowercased()
        if h == cfg.identity.relayHost { return true }
        return cfg.dev.resolve.values.contains { $0.host.lowercased() == h }
    }

    static func handle(_ challenge: URLAuthenticationChallenge,
                       completion: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard let cfg = RelayService.shared.current(), handlesHost(space.host, cfg) else {
            completion(.performDefaultHandling, nil)
            return
        }
        switch space.authenticationMethod {
        case NSURLAuthenticationMethodServerTrust:
            guard let trust = space.serverTrust else { completion(.cancelAuthenticationChallenge, nil); return }
            var leaf: SecCertificate?
            if #available(iOS 15.0, macOS 12.0, *) {
                leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
            } else {
                leaf = SecTrustGetCertificateAtIndex(trust, 0)
            }
            guard RelayTrust.evaluate(trust, relayHost: cfg.identity.relayHost, dev: cfg.dev) else {
                record(RelayError("tls_failed", "The relay's certificate could not be verified."))
                completion(.cancelAuthenticationChallenge, nil)
                return
            }
            if let cert = leaf, leafMatchesPin(certificateDer: Bytes(SecCertificateCopyData(cert) as Data), pin: cfg.pin) {
                completion(.useCredential, URLCredential(trust: trust))
            } else {
                record(RelayError("pin_mismatch", "The relay presented a different identity than the one this device paired with."))
                completion(.cancelAuthenticationChallenge, nil)
            }
        case NSURLAuthenticationMethodClientCertificate:
            completion(.useCredential, URLCredential(identity: cfg.secIdentity, certificates: nil, persistence: .forSession))
        default:
            completion(.performDefaultHandling, nil)
        }
    }
}

/// Session delegate for relay requests: challenge handling plus no redirects.
class RelaySessionDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        RelayChallenge.handle(challenge, completion: completionHandler)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Routes only paired-host https requests through the pinned mTLS session. Everything else keeps its own session.
enum RelayHTTP {
    /// Ephemeral session with the relay delegate. Created once; the delegate looks the identity up per challenge, so re-pairing needs no rebuild.
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 60
        config.urlCache = nil
        installDev(config)
        return URLSession(configuration: config, delegate: RelaySessionDelegate(), delegateQueue: nil)
    }()

    /// DEBUG only: lets a session serve relay requests with a `resolve` dev override through RelayDevProtocol (SNI on the relay host).
    static func installDev(_ config: URLSessionConfiguration) {
        #if DEBUG
        config.protocolClasses = [RelayDevProtocol.self] + (config.protocolClasses ?? [])
        #endif
    }

    static func isRelay(_ url: URL?) -> Bool {
        guard let url = url, let cfg = RelayService.shared.current() else { return false }
        return RelayRouting.matches(relayHost: cfg.identity.relayHost, url: url.absoluteString)
    }

    /// The session to use for [url]: the pinned relay session for the paired host, otherwise [fallback].
    static func session(for url: URL?, fallback: URLSession) -> URLSession {
        isRelay(url) ? session : fallback
    }

    /// Debug dev override. Release builds have no overrides, so this returns the request unchanged. In DEBUG, a session built
    /// with `installDev` (the default) keeps the relay URL as is and RelayDevProtocol connects to the override ip:port with SNI
    /// on the relay host. A session that cannot host a URLProtocol (a background download session) passes
    /// `sessionHandlesDev: false` and gets the legacy rewrite to the dev IP with the original Host header, which sends no SNI.
    static func prepare(_ req: URLRequest, sessionHandlesDev: Bool = true) -> URLRequest {
        guard let url = req.url, let cfg = RelayService.shared.current(),
              RelayRouting.matches(relayHost: cfg.identity.relayHost, url: url.absoluteString),
              let host = url.host, let target = cfg.dev.target(host),
              var comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return req }
        if sessionHandlesDev { return req }
        comps.host = target.host
        comps.port = target.port ?? url.port
        var out = req
        out.url = comps.url ?? url
        out.setValue(url.port.map { "\(host):\($0)" } ?? host, forHTTPHeaderField: "Host")
        return out
    }

    static func prepare(_ url: URL) -> URL { prepare(URLRequest(url: url)).url ?? url }
}

/// Song-share calls to the relay's Jellyfin plugin, authenticated with the server's own Jellyfin token.
enum RelayShareClient {
    private static let itemId = try! NSRegularExpression(pattern: "^[0-9a-zA-Z-]{1,64}$")
    private static let shareId = try! NSRegularExpression(pattern: "^[0-9a-zA-Z_-]{1,128}$")
    private static let maxBody = 2 * 1024 * 1024

    private static let messages: [String: String] = [
        "not_paired": "This device is not paired with a relay.",
        "not_relay_server": "This server is not reached through the paired relay.",
        "missing_token": "Sign in to the Jellyfin server again.",
        "forbidden": "The server did not allow this action.",
        "sharing_disabled": "The server admin has turned sharing off.",
        "rate_limited": "Too many share links were created. Try again later.",
        "jellyfin_unavailable": "The Jellyfin server is not responding.",
        "not_found": "That share link no longer exists.",
        "bad_request": "The relay rejected the request.",
        "protocol_error": "The relay sent an unexpected response.",
        "timeout": "The relay took too long to answer.",
        "unreachable": "The relay could not be reached.",
        "no_public_url": "Set a public HTTPS address in the Statocyst plugin settings.",
        "plugin_missing": "Install or update the Statocyst plugin on this server.",
    ]

    static func failure(_ code: String, _ message: String? = nil) -> [String: Any] {
        ["ok": false, "error": ["code": code, "message": message ?? messages[code] ?? "The share request failed."]]
    }

    private static func matches(_ re: NSRegularExpression, _ s: String?) -> Bool {
        guard let s = s else { return false }
        return re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// Blocking: call off the main thread. [op] is "create", "list", "delete" or (direct only) "info".
    /// [direct] talks to Jellyfin's own public HTTPS address with ordinary TLS and needs no relay pairing.
    static func execute(op: String, serverId: String?, itemId item: String? = nil, expiresInHours: Int? = nil, shareId id: String? = nil, direct: Bool = false) -> [String: Any] {
        var body: Data?
        var suffix = ""
        switch op {
        case "create":
            guard matches(itemId, item), expiresInHours.map({ (1...720).contains($0) }) ?? true else { return failure("bad_request") }
            body = RelayShares.createBody(itemId: item!, expiresInHours: expiresInHours)
        case "delete":
            guard matches(shareId, id), let enc = id!.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return failure("bad_request") }
            suffix = "/" + enc
        case "info":
            guard direct else { return failure("bad_request") }
            suffix = "/Info"
        default: break
        }
        let base: String
        let path: String
        let session: JellyfinSession
        if direct {
            guard let s = JellyfinSessions.get(serverId) else { return failure("missing_token") }
            guard let b = RelayShares.directBase(serverUrl: s.url) else { return failure("not_relay_server") }
            session = s; base = b; path = RelayShares.directPath
        } else {
            guard let cfg = RelayService.shared.current() else { return failure("not_paired") }
            guard let s = JellyfinSessions.get(serverId) else { return failure("missing_token") }
            guard let serverUrl = URL(string: s.url), RelayRouting.matches(relayHost: cfg.identity.relayHost, url: s.url),
                  let host = serverUrl.host else { return failure("not_relay_server") }
            session = s; base = "https://" + host + (serverUrl.port.map { ":\($0)" } ?? ""); path = RelayShares.path
        }
        guard let url = URL(string: base + path + suffix) else { return failure("bad_request") }

        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = op == "create" ? "POST" : op == "delete" ? "DELETE" : "GET"
        req.setValue(session.token, forHTTPHeaderField: "X-Emby-Token")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body = body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if !direct { req = RelayHTTP.prepare(req) }

        let sem = DispatchSemaphore(value: 0)
        var status = 0, data = Data(), err: Error?
        _ = RelayChallenge.takeFailure()
        (direct ? URLSession.shared : RelayHTTP.session).dataTask(with: req) { d, r, e in
            err = e; status = (r as? HTTPURLResponse)?.statusCode ?? 0; data = d ?? Data(); sem.signal()
        }.resume()
        sem.wait()
        if let e = err { return transportError(e) }
        if data.count > maxBody { return failure("protocol_error") }
        return interpret(op: op, status: status, body: data, direct: direct)
    }

    static func transportError(_ e: Error) -> [String: Any] {
        if let f = RelayChallenge.takeFailure() { return failure(f.code, f.message) }
        if let u = e as? URLError {
            if u.code == .timedOut { return failure("timeout") }
            if u.code == .serverCertificateUntrusted || u.code == .secureConnectionFailed || u.code == .clientCertificateRejected {
                return failure("unreachable")
            }
        }
        return failure("unreachable")
    }

    static func interpret(op: String, status: Int, body: Data, direct: Bool = false) -> [String: Any] {
        func err() -> [String: Any] { let e = RelayShares.errorFor(status: status, body: body, direct: direct); return failure(e.code, e.message) }
        switch op {
        case "create":
            guard status == 201 else { return err() }
            guard let v = RelayShares.normalizeCreated(body) else { return failure("protocol_error") }
            return ["ok": true, "value": v]
        case "list":
            guard status == 200 else { return err() }
            guard let v = RelayShares.normalizeList(body) else { return failure("protocol_error") }
            return ["ok": true, "value": v]
        case "info":
            guard status == 200 else { return err() }
            guard let v = RelayShares.normalizeInfo(body) else { return failure("protocol_error") }
            return ["ok": true, "value": v]
        default:
            guard status == 204 else { return err() }
            return ["ok": true, "value": NSNull()]
        }
    }
}
