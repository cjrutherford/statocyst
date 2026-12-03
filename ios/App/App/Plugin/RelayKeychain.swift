import Foundation
import Security
#if canImport(RelayCore)
import RelayCore
#endif

/// Device key for relay pairing and mTLS: a P-256 key in the Secure Enclave when the device has one, otherwise a
/// Keychain-stored software key (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, never synced). Both are used through
/// SecKey, so the same SecIdentity path serves URLSession's client-certificate challenge for either.
final class DeviceKey: Enrollee {
    let alias: String
    let privateKey: SecKey
    let secureEnclave: Bool
    let spki: Bytes

    private init(alias: String, privateKey: SecKey, secureEnclave: Bool) throws {
        guard let pub = SecKeyCopyPublicKey(privateKey),
              let x963 = SecKeyCopyExternalRepresentation(pub, nil) as Data? else {
            throw RelayError("internal_error", "The device key could not be read.")
        }
        self.alias = alias
        self.privateKey = privateKey
        self.secureEnclave = secureEnclave
        self.spki = try Csr.spki(fromX963: Bytes(x963))
    }

    static func tag(_ alias: String) -> Data { Data("net.christopherrutherford.statocyst.relay.key.\(alias)".utf8) }

    private static func create(alias: String, secureEnclave: Bool) throws -> SecKey {
        var priv: [String: Any] = [
            kSecAttrIsPermanent as String: true,
            kSecAttrApplicationTag as String: tag(alias),
        ]
        var attrs: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
        ]
        if secureEnclave {
            var err: Unmanaged<CFError>?
            // AfterFirstUnlock keeps background playback and downloads working while the device is locked.
            guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, &err) else {
                throw err!.takeRetainedValue() as Error
            }
            priv[kSecAttrAccessControl as String] = ac
            attrs[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
        } else {
            priv[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        }
        attrs[kSecPrivateKeyAttrs as String] = priv
        var err: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &err) else { throw err!.takeRetainedValue() as Error }
        return key
    }

    static func generate(alias: String) throws -> DeviceKey {
        delete(alias: alias)
        #if targetEnvironment(simulator)
        let useEnclave = false
        #else
        let useEnclave = true
        #endif
        if useEnclave, let k = try? create(alias: alias, secureEnclave: true), let dk = try? DeviceKey(alias: alias, privateKey: k, secureEnclave: true) {
            return dk
        }
        delete(alias: alias)
        return try DeviceKey(alias: alias, privateKey: try create(alias: alias, secureEnclave: false), secureEnclave: false)
    }

    static func load(alias: String) -> DeviceKey? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag(alias),
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecReturnRef as String: true,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let ref = out else { return nil }
        let key = ref as! SecKey
        let attrs = SecKeyCopyAttributes(key) as? [String: Any]
        let enclave = (attrs?[kSecAttrTokenID as String] as? String) == (kSecAttrTokenIDSecureEnclave as String)
        return try? DeviceKey(alias: alias, privateKey: key, secureEnclave: enclave)
    }

    static func delete(alias: String) {
        SecItemDelete([kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(alias)] as CFDictionary)
        SecItemDelete([kSecClass as String: kSecClassCertificate, kSecAttrLabel as String: certLabel(alias)] as CFDictionary)
    }

    static func certLabel(_ alias: String) -> String { "statocyst.relay.cert.\(alias)" }

    func csr(commonName: String) throws -> Bytes {
        try Csr.build(spki: spki, commonName: commonName) { data in
            var err: Unmanaged<CFError>?
            // X9.62 DER (SEQUENCE { r, s }), exactly what PKCS#10 ecdsa-with-SHA256 carries.
            guard let sig = SecKeyCreateSignature(privateKey, .ecdsaSignatureMessageX962SHA256, Data(data) as CFData, &err) as Data? else {
                throw err!.takeRetainedValue() as Error
            }
            return Bytes(sig)
        }
    }

    /// Adds the device certificate to the Keychain and returns the SecIdentity that pairs it with this key
    /// (the Keychain pairs the certificate with its private key, Secure Enclave or not, by the public key hash).
    func identity(certificateDer: Data) -> SecIdentity? {
        guard let cert = SecCertificateCreateWithData(nil, certificateDer as CFData) else { return nil }
        let add: [String: Any] = [
            kSecClass as String: kSecClassCertificate,
            kSecValueRef as String: cert,
            kSecAttrLabel as String: Self.certLabel(alias),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let st = SecItemAdd(add as CFDictionary, nil)
        guard st == errSecSuccess || st == errSecDuplicateItem else { return nil }
        // iOS has no SecIdentityCreateWithCertificate: the Keychain forms the identity once the certificate
        // and its private key are both stored, so look it up and match it to this exact certificate.
        let query: [String: Any] = [
            kSecClass as String: kSecClassIdentity,
            kSecReturnRef as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let found = out as? [SecIdentity] else { return nil }
        for candidate in found {
            var candidateCert: SecCertificate?
            guard SecIdentityCopyCertificate(candidate, &candidateCert) == errSecSuccess, let c = candidateCert else { continue }
            if (SecCertificateCopyData(c) as Data) == certificateDer { return candidate }
        }
        return nil
    }
}

/// The paired identity in the Keychain (generic password, this device only). Fails closed: a failed save is an error, never a plain-file fallback.
enum RelayStore {
    private static let service = "net.christopherrutherford.statocyst.relay"
    private static let account = "identity"

    private static var base: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func load() -> RelayIdentity? {
        var q = base
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return RelayIdentity.fromJson(data)
    }

    static func save(_ id: RelayIdentity) throws {
        guard let data = id.toJson() else { throw RelayError("storage_unavailable", "The pairing could not be saved.") }
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecAttrSynchronizable as String] = false
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else {
            throw RelayError("storage_unavailable", "No secure credential storage is available, so the pairing cannot be saved.")
        }
    }

    static func clear() { SecItemDelete(base as CFDictionary) }
}

/// Debug-only overrides from Application Support/relay-dev.json; a release build never reads the file.
enum RelayDevLoader {
    static func load() -> RelayDev {
        #if DEBUG
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let data = try? Data(contentsOf: dir.appendingPathComponent(RelayDev.fileName)) else { return .none }
        return RelayDev.parse(data)
        #else
        return .none
        #endif
    }

    /// Certificates from a PEM bundle (the dev CA).
    static func certificates(fromPem pem: String?) -> [SecCertificate] {
        guard let pem = pem else { return [] }
        var out: [SecCertificate] = []
        var inBlock = false
        var b64 = ""
        for line in pem.components(separatedBy: .newlines) {
            if line.contains("BEGIN CERTIFICATE") { inBlock = true; b64 = ""; continue }
            if line.contains("END CERTIFICATE") {
                inBlock = false
                if let d = Data(base64Encoded: b64), let c = SecCertificateCreateWithData(nil, d as CFData) { out.append(c) }
                continue
            }
            if inBlock { b64 += line.trimmingCharacters(in: .whitespaces) }
        }
        return out
    }
}
