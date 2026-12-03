import Foundation
import Security
#if canImport(RelayCore)
import RelayCore
#endif

/// Server-certificate validation shared by pairing and pinned mTLS (PROTOCOL.md §1 and §5): the chain must
/// verify against the system roots for the relay hostname. The pin is checked separately, on top of this.
/// In DEBUG builds only, the relay-dev.json extra CA (a Pebble ACME root) is added as an anchor
/// alongside the system roots.
enum RelayTrust {
    static func evaluate(_ trust: SecTrust, relayHost: String, dev: RelayDev) -> Bool {
        // Validate against the relay hostname even when a dev override rewrote the request to an IP.
        SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, relayHost as CFString))
        #if DEBUG
        if let pem = dev.extraCaPem, let ca = certificate(fromPem: pem) {
            SecTrustSetAnchorCertificates(trust, [ca] as CFArray)
            SecTrustSetAnchorCertificatesOnly(trust, false)
        }
        #endif
        var error: CFError?
        return SecTrustEvaluateWithError(trust, &error)
    }

    private static func certificate(fromPem pem: String) -> SecCertificate? {
        let body = pem
            .components(separatedBy: "\n")
            .filter { !$0.hasPrefix("-----") }
            .joined()
        guard let der = Data(base64Encoded: body, options: .ignoreUnknownCharacters) else { return nil }
        return SecCertificateCreateWithData(nil, der as CFData)
    }
}
