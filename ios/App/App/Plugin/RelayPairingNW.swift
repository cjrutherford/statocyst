import Foundation
import Network
import Security
#if canImport(RelayCore)
import RelayCore
#endif

/// Records the leaf the relay presented. The pairing connection accepts any certificate at the TLS layer: trust comes from
/// the PAKE (the plugin's SPKI hash is bound into the authenticated exchange), and `RelayPairingExchange` aborts before
/// message 3 unless this leaf's SPKI hash equals the authenticated identity.
final class LeafRecorder {
    private let lock = NSLock()
    private var spki: Bytes?
    func set(_ v: Bytes) { lock.lock(); spki = v; lock.unlock() }
    var value: Bytes? { lock.lock(); defer { lock.unlock() }; return spki }
}

/// Blocking RelayChannel over an NWConnection (TLS 1.3, ALPN `statocyst-pair/1`). Call from a background queue only.
final class NWRelayChannel: RelayChannel {
    static let alpn = "statocyst-pair/1"
    static let exporterLabel = "EXPORTER-Channel-Binding"

    private let conn: NWConnection
    private let queue = DispatchQueue(label: "statocyst.relay.pairing")
    private let lock = NSLock()
    private var buffer = Bytes()
    private var failure: RelayError?
    private let readTimeout: TimeInterval
    let leaf = LeafRecorder()

    init(host: String, port: UInt16, serverName: String, dev: RelayDev, readTimeout: TimeInterval = 20) {
        self.readTimeout = readTimeout
        let tls = NWProtocolTLS.Options()
        let sec = tls.securityProtocolOptions
        sec_protocol_options_set_min_tls_protocol_version(sec, .TLSv13)
        sec_protocol_options_set_max_tls_protocol_version(sec, .TLSv13)
        sec_protocol_options_add_tls_application_protocol(sec, Self.alpn)
        sec_protocol_options_set_tls_server_name(sec, serverName)
        let recorder = leaf
        sec_protocol_options_set_verify_block(sec, { _, secTrust, complete in
            let trust = sec_trust_copy_ref(secTrust).takeRetainedValue()
            var first: SecCertificate?
            if #available(iOS 15.0, macOS 12.0, *) {
                first = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
            } else {
                first = SecTrustGetCertificateAtIndex(trust, 0)
            }
            // System chain + hostname first (PROTOCOL.md §1); CPace then authenticates the leaf SPKI as ADb.
            guard RelayTrust.evaluate(trust, relayHost: serverName, dev: dev),
                  let cert = first, let spki = X509.spkiSha256(ofCertificate: Bytes(SecCertificateCopyData(cert) as Data)) else {
                complete(false)
                return
            }
            recorder.set(spki)
            complete(true)
        }, queue)
        let tcp = NWProtocolTCP.Options()
        tcp.connectionTimeout = 10
        conn = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: port) ?? 443, using: NWParameters(tls: tls, tcp: tcp))
    }

    /// Starts the connection and waits for the TLS handshake to finish.
    func open() throws {
        let sem = DispatchSemaphore(value: 0)
        var done = false
        conn.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.lock.lock(); let first = !done; done = true; self.lock.unlock()
                if first { sem.signal() }
            case .failed(let e), .waiting(let e):
                self.lock.lock(); let first = !done; done = true
                if self.failure == nil { self.failure = Self.map(e) }
                self.lock.unlock()
                if first { sem.signal() }
            case .cancelled:
                self.lock.lock(); let first = !done; done = true
                if self.failure == nil { self.failure = RelayError("unreachable", "The relay could not be reached.") }
                self.lock.unlock()
                if first { sem.signal() }
            default: break
            }
        }
        conn.start(queue: queue)
        if sem.wait(timeout: .now() + 15) == .timedOut {
            conn.cancel()
            throw RelayError("timeout", "The relay took too long to answer.")
        }
        lock.lock(); let f = failure; lock.unlock()
        if let f = f { conn.cancel(); throw f }
    }

    static func map(_ e: NWError) -> RelayError {
        if case .tls = e { return RelayError("protocol_error", "The relay did not complete a secure handshake.") }
        if case .posix(let code) = e, code == .ETIMEDOUT { return RelayError("timeout", "The relay took too long to answer.") }
        return RelayError("unreachable", "The relay could not be reached.")
    }

    /// RFC 9266 tls-exporter channel binding (label EXPORTER-Channel-Binding, empty context, 32 bytes). Requires the negotiated ALPN.
    func channelBinding() throws -> Bytes {
        guard let meta = conn.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata else {
            throw RelayError("protocol_error", "The relay connection has no TLS session.")
        }
        let sec = meta.securityProtocolMetadata
        guard let alpn = sec_protocol_metadata_get_negotiated_protocol(sec), String(cString: alpn) == Self.alpn else {
            throw RelayError("protocol_error", "The relay is not a Statocyst pairing endpoint.")
        }
        let label = Self.exporterLabel
        let secret = label.withCString { sec_protocol_metadata_create_secret(sec, label.utf8.count, $0, 32) }
        guard let raw = secret else {
            throw RelayError("internal_error", "The channel binding could not be derived.")
        }
        let data = raw as DispatchData
        guard data.count == 32 else {
            throw RelayError("internal_error", "The channel binding could not be derived.")
        }
        return Bytes(data)
    }

    func read(exactly n: Int) throws -> Bytes {
        while true {
            lock.lock()
            if buffer.count >= n {
                let out = Array(buffer.prefix(n))
                buffer.removeFirst(n)
                lock.unlock()
                return out
            }
            let need = n - buffer.count
            lock.unlock()

            let sem = DispatchSemaphore(value: 0)
            var err: RelayError?
            conn.receive(minimumIncompleteLength: 1, maximumLength: need) { [weak self] data, _, isComplete, error in
                guard let self = self else { sem.signal(); return }
                if let data = data, !data.isEmpty {
                    self.lock.lock(); self.buffer.append(contentsOf: data); self.lock.unlock()
                } else if let error = error {
                    err = Self.map(error)
                } else if isComplete {
                    err = RelayError("protocol_error", "The relay closed the connection.")
                }
                sem.signal()
            }
            if sem.wait(timeout: .now() + readTimeout) == .timedOut {
                conn.cancel()
                throw RelayError("timeout", "The relay took too long to answer.")
            }
            if let e = err { throw e }
        }
    }

    func write(_ data: Bytes) throws {
        let sem = DispatchSemaphore(value: 0)
        var err: RelayError?
        conn.send(content: Data(data), completion: .contentProcessed { error in
            if let error = error { err = Self.map(error) }
            sem.signal()
        })
        if sem.wait(timeout: .now() + readTimeout) == .timedOut {
            conn.cancel()
            throw RelayError("timeout", "The relay took too long to answer.")
        }
        if let e = err { throw e }
    }

    func close() { conn.cancel() }
}

enum RelayPairingNW {
    /// Blocking. Throws RelayError. Never sends message 3 when the exchange cannot authenticate the plugin.
    static func pair(relayHost: String, secret: String, lookup: String, deviceName: String, key: Enrollee,
                     dev: RelayDev, expectPin: Bytes?) throws -> Enrolled {
        let target = dev.target(relayHost)
        let ch = NWRelayChannel(host: target?.host ?? relayHost, port: UInt16(clamping: target?.port ?? 443), serverName: relayHost, dev: dev)
        defer { ch.close() }
        try ch.open()
        guard let leaf = ch.leaf.value else { throw RelayError("protocol_error", "The relay presented no certificate.") }
        let cb = try ch.channelBinding()
        return try RelayPairingExchange.exchange(channel: ch, leafSpkiSha256: leaf, cb: cb, secret: secret, lookup: lookup,
                                                 deviceName: deviceName, key: key, expectPin: expectPin)
    }
}
