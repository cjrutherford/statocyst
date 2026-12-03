import Foundation

/// What the relay returned in message 6, after it has been checked against what this device proved.
public struct Enrolled: Equatable {
    public let deviceId: String
    public let certDer: String      // base64 DER
    public let caCertDer: String    // base64 DER, informational only
    public let pinHex: String
    public let certNotAfter: String
}

/// Messages 1 to 7 over an established, authenticated channel (PROTOCOL.md sections 2 and 3). Mirrors android RelayPairing.exchange.
public enum RelayPairingExchange {
    private static let enrollErrors: Set<String> = ["bad_request", "csr_invalid", "csr_key_unsupported", "csr_key_mismatch"]

    static func statusError(_ n: Int) -> RelayError {
        switch n {
        case 1: return RelayError("wrong_code", "The pairing code is wrong.")
        case 2: return RelayError("code_refused", "The pairing code was refused: it is locked, already used or expired.")
        default: return RelayError("protocol_error", "The relay reported a protocol error.")
        }
    }

    /// - Parameters:
    ///   - leafSpkiSha256: SHA-256 of the relay certificate's SPKI; must equal the identity that answered the code
    ///   - cb: RFC 9266 tls-exporter channel binding (32 bytes)
    ///   - expectPin: abort when the plugin presents a different identity than this already-trusted one
    public static func exchange(
        channel ch: RelayChannel, leafSpkiSha256: Bytes, cb: Bytes, secret: String, lookup: String,
        deviceName: String, key: Enrollee, expectPin: Bytes?
    ) throws -> Enrolled {
        let initiator = Initiator(secret: secret, cb: cb, sid: RelayCodes.sidFor(lookup), adA: key.spkiSha256, expect: expectPin)
        try RelayFraming.write(ch, try initiator.msg1())

        let m2 = try RelayFraming.read(ch, max: RelayFraming.maxHandshakeFrame)
        if m2[0] == 4 { throw statusError(m2.count > 1 ? Int(m2[1]) : 3) }
        // Throws, and sends nothing, when Tb does not verify or the identity is not the pinned one.
        let msg3: Bytes, pin: Bytes
        do {
            (msg3, pin) = try initiator.onMsg2(m2)
        } catch let e as PakeError {
            throw e.identity
                ? RelayError("pin_mismatch", "The relay identity does not match the one this device trusts.")
                : RelayError("wrong_code", "The pairing code is wrong, or the connection is being intercepted.")
        }
        guard constantTimeEquals(leafSpkiSha256, pin) else {
            throw RelayError("pin_mismatch", "The relay certificate does not belong to the plugin that answered the code.")
        }
        try RelayFraming.write(ch, msg3)

        let m4 = try RelayFraming.read(ch, max: RelayFraming.maxHandshakeFrame)
        guard m4[0] == 4, m4.count == 2 else { throw statusError(3) }
        if m4[1] != 0 { throw statusError(Int(m4[1])) }

        let csr = try key.csr(commonName: deviceName)
        let json = try JSONSerialization.data(withJSONObject: ["name": deviceName, "csr": Data(csr).base64EncodedString()])
        try RelayFraming.write(ch, [5] + Bytes(json))

        let m = try RelayFraming.read(ch, max: RelayFraming.maxEnrollFrame)
        guard let body = (try? JSONSerialization.jsonObject(with: Data(m.dropFirst()))) as? [String: Any] else { throw statusError(3) }
        if m[0] == 7 {
            let code = body["code"] as? String ?? ""
            let msg = body["message"] as? String ?? ""
            throw RelayError(enrollErrors.contains(code) ? code : "protocol_error",
                             "The relay refused enrolment" + (msg.isEmpty ? "." : ": \(msg)"))
        }
        guard m[0] == 6 else { throw statusError(3) }

        let deviceId = body["deviceId"] as? String ?? ""
        let certB64 = body["deviceCert"] as? String ?? ""
        let caB64 = body["deviceCaCert"] as? String ?? ""
        let pinHex = body["pluginSpkiSha256"] as? String ?? ""
        let isHex32 = deviceId.utf8.count == 32 && unhex(deviceId) != nil && deviceId == deviceId.lowercased()
        guard isHex32, !certB64.isEmpty, !caB64.isEmpty, pinHex == hex(pin) else {
            throw RelayError("pin_mismatch", "The relay returned an identity that differs from the one it proved.")
        }
        guard let certDer = Data(base64Encoded: certB64).map(Bytes.init),
              let certSpki = X509.spki(ofCertificate: certDer),
              constantTimeEquals(Pake.sha256(certSpki), key.spkiSha256) else {
            throw RelayError("protocol_error", "The relay returned an unusable device certificate.")
        }
        let notAfter = (body["notAfter"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? X509.notAfter(ofCertificate: certDer) ?? ""
        return Enrolled(deviceId: deviceId, certDer: certB64, caCertDer: caB64, pinHex: pinHex, certNotAfter: notAfter)
    }
}
