import Foundation
#if DEBUG
import Network
import Security
#if canImport(RelayCore)
import RelayCore
#endif

/// DEBUG only. URLSession cannot connect to a dev address and still send SNI for the relay hostname (an IP literal gets no
/// SNI, so an edge that routes by SNI serves the wrong certificate). When relay-dev.json has a `resolve` entry for the relay
/// host, relay requests are served by this URLProtocol instead: a small HTTP/1.1 client over NWConnection that connects to
/// the override ip:port, sets the TLS server name to the relay host, presents the device identity, and checks chain,
/// hostname and the SPKI pin exactly as the URLSession path does. Framing lives in RelayCore (Http1.swift, unit tested).
/// Release builds compile none of this and have no overrides.
final class RelayDevProtocol: URLProtocol {
    static func applies(_ url: URL?) -> Bool {
        guard let url = url, let host = url.host, let cfg = RelayService.shared.current(),
              RelayRouting.matches(relayHost: cfg.identity.relayHost, url: url.absoluteString) else { return false }
        return cfg.dev.target(host) != nil
    }

    override class func canInit(with request: URLRequest) -> Bool { applies(request.url) }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    private let queue = DispatchQueue(label: "statocyst.relay.devhttp")
    private var conn: NWConnection?
    private var stopped = false
    private var idle: DispatchWorkItem?
    private var buffer = Bytes()
    private var head: Http1Head?
    private var body: Http1Body?
    private var finished = false

    override func startLoading() {
        guard let url = request.url, let host = url.host, let cfg = RelayService.shared.current(), let target = cfg.dev.target(host),
              let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return fail(URLError(.badURL))
        }
        // The override's port wins; then the URL's; then 443. (The Android debug bug read the socket's port, 0, instead.)
        let port = UInt16(clamping: target.port ?? url.port ?? 443)
        let targetPath = (comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath) + (comps.percentEncodedQuery.map { "?" + $0 } ?? "")
        let hostHeader = url.port.map { "\(host):\($0)" } ?? host
        let method = request.httpMethod ?? "GET"
        let headers = (request.allHTTPHeaderFields ?? [:]).map { (name: $0.key, value: $0.value) }
        let payload = readBody()
        let wire = Http1.serialize(method: method, target: targetPath, hostHeader: hostHeader, headers: headers, body: payload)
        let timeout = request.timeoutInterval > 0 ? request.timeoutInterval : 30
        let relayHost = cfg.identity.relayHost

        let tls = NWProtocolTLS.Options()
        let sec = tls.securityProtocolOptions
        sec_protocol_options_add_tls_application_protocol(sec, "http/1.1")
        sec_protocol_options_set_tls_server_name(sec, relayHost) // SNI stays on the relay host
        sec_protocol_options_set_local_identity(sec, sec_identity_create(cfg.secIdentity)!)
        let pin = cfg.pin, dev = cfg.dev
        sec_protocol_options_set_verify_block(sec, { _, secTrust, complete in
            let trust = sec_trust_copy_ref(secTrust).takeRetainedValue()
            guard RelayTrust.evaluate(trust, relayHost: relayHost, dev: dev) else {
                RelayChallenge.record(RelayError("tls_failed", "The relay's certificate could not be verified."))
                return complete(false)
            }
            var leaf: SecCertificate?
            if #available(iOS 15.0, macOS 12.0, *) {
                leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
            } else {
                leaf = SecTrustGetCertificateAtIndex(trust, 0)
            }
            if let cert = leaf, leafMatchesPin(certificateDer: Bytes(SecCertificateCopyData(cert) as Data), pin: pin) {
                complete(true)
            } else {
                RelayChallenge.record(RelayError("pin_mismatch", "The relay presented a different identity than the one this device paired with."))
                complete(false)
            }
        }, queue)
        let tcp = NWProtocolTCP.Options()
        tcp.connectionTimeout = 10
        let c = NWConnection(host: NWEndpoint.Host(target.host), port: NWEndpoint.Port(rawValue: port) ?? 443, using: NWParameters(tls: tls, tcp: tcp))
        queue.async {
            guard !self.stopped else { return }
            self.conn = c
            self.armIdle(timeout)
            c.stateUpdateHandler = { [weak self] state in
                guard let self = self else { return }
                switch state {
                case .ready:
                    c.send(content: Data(wire), completion: .contentProcessed { err in
                        if let err = err { self.fail(Self.map(err)) } else { self.receive(c, timeout: timeout, method: method) }
                    })
                case .failed(let e), .waiting(let e): self.fail(Self.map(e))
                default: break
                }
            }
            c.start(queue: self.queue)
        }
    }

    override func stopLoading() {
        queue.async {
            self.stopped = true
            self.idle?.cancel()
            self.conn?.cancel()
            self.conn = nil
        }
    }

    private func readBody() -> Bytes {
        if let d = request.httpBody { return Bytes(d) }
        guard let stream = request.httpBodyStream else { return [] }
        stream.open(); defer { stream.close() }
        var out = Bytes()
        var chunk = [UInt8](repeating: 0, count: 16 * 1024)
        while stream.hasBytesAvailable, out.count < 4 * 1024 * 1024 {
            let n = stream.read(&chunk, maxLength: chunk.count)
            if n <= 0 { break }
            out.append(contentsOf: chunk[0..<n])
        }
        return out
    }

    private static func map(_ e: NWError) -> URLError {
        if case .tls = e { return URLError(.secureConnectionFailed) }
        if case .posix(let code) = e, code == .ETIMEDOUT { return URLError(.timedOut) }
        return URLError(.cannotConnectToHost)
    }

    private func armIdle(_ timeout: TimeInterval) {
        idle?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.fail(URLError(.timedOut)) }
        idle = item
        queue.asyncAfter(deadline: .now() + timeout, execute: item)
    }

    // Runs on `queue`.
    private func receive(_ c: NWConnection, timeout: TimeInterval, method: String) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self = self, !self.stopped, !self.finished else { return }
            self.armIdle(timeout)
            if let data = data, !data.isEmpty { self.consume(Bytes(data), method: method) }
            if self.finished { return }
            if let error = error { return self.fail(Self.map(error)) }
            if isComplete {
                do {
                    guard self.head != nil else { return self.fail(URLError(.badServerResponse)) }
                    try self.body?.finish()
                    self.finish()
                } catch { self.fail(URLError(.networkConnectionLost)) }
                return
            }
            self.receive(c, timeout: timeout, method: method)
        }
    }

    private func consume(_ bytes: Bytes, method: String) {
        do {
            var data = bytes
            if head == nil {
                buffer += bytes
                guard case .head(let h, let consumed) = try Http1.parseHead(buffer) else { return }
                head = h
                data = Array(buffer[consumed...])
                buffer = []
                body = Http1Body(mode: try Http1Body.mode(method: method, head: h))
                guard let url = request.url, let resp = HTTPURLResponse(url: url, statusCode: h.status, httpVersion: "HTTP/1.1", headerFields: h.fieldsForResponse) else {
                    return fail(URLError(.badServerResponse))
                }
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
            }
            if !data.isEmpty, var b = body {
                let out = try b.feed(data)
                body = b
                if !out.isEmpty { client?.urlProtocol(self, didLoad: Data(out)) }
            }
            if body?.isComplete == true { finish() }
        } catch {
            fail(URLError(.badServerResponse))
        }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        idle?.cancel()
        conn?.cancel()
        client?.urlProtocolDidFinishLoading(self)
    }

    private func fail(_ e: URLError) {
        queue.async {
            guard !self.finished, !self.stopped else { return }
            self.finished = true
            self.idle?.cancel()
            self.conn?.cancel()
            self.client?.urlProtocol(self, didFailWithError: e)
        }
    }
}
#endif
