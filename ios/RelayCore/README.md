# RelayCore (iOS)

Platform-independent core of Statocyst Relay pairing: CPace-X25519-SHA512 with key confirmation, framing, code and host
normalisation, PKCS#10 CSR encoding, X.509 SPKI extraction and pinning, the pairing exchange, identity JSON, relay-dev
overrides, routing and share-response mapping. It mirrors the Android `relay/` package (same method names and JSON shapes).

The same five Swift files are compiled into the app target (they are referenced from `ios/App/App.xcodeproj`, group
`RelayCore`, path `../RelayCore/Sources/RelayCore`) and into this SwiftPM package for tests. CryptoKit is used on Apple
platforms and swift-crypto on Linux.

## Run the tests (Linux, Docker)

    cd ios/RelayCore
    docker run --rm -v "$PWD":/pkg -w /pkg swift:6.0 swift test

41 tests: CPace vectors shared with Android (`vectors.json`), framing limits, code normalisation, CSR structure and
proof-of-possession, SPKI pinning against an openssl certificate, the full pairing exchange against a scripted plugin
(including: tampered Tb never sends message 3, re-pair `expectPin` mismatch never sends message 3), share error mapping,
identity JSON. There is no app test target in `App.xcodeproj`, so the Apple-only files have no unit tests.

## App-level files (`ios/App/App/Plugin/`, written but never compiled on this Linux machine)

- `RelayKeychain.swift`: `DeviceKey` (Secure Enclave P-256, software Keychain fallback), `RelayStore` (Keychain, ThisDeviceOnly), `RelayDevLoader` (DEBUG only).
- `RelayPairingNW.swift`: pairing over Network.framework (TLS 1.3, ALPN `statocyst-pair/1`, RFC 9266 exporter).
- `RelayTransport.swift`: `RelayService`, `RelayChallenge` (pin + client identity), `RelayHTTP` (routing, session), `RelayShareClient`.
- `RelayMediaProxy.swift`: loopback proxy for AVPlayer (`/__media/relay`), Range passthrough, per-process nonce.
- `StatocystRelayPlugin.swift`: Capacitor plugin `StatocystRelay`: `pair`, `status`, `unpair`, `createShare`, `listShares`, `deleteShare`.
- Edited: `MainViewController` (registers the plugin), `JellyfinClient` (request and artwork routed through the relay session for the paired host), `DownloadAndCache` (relay session in `fetchStream`, challenge delegate on `BackgroundDownloadSession`), `PlaybackManager` (relay URLs rewritten to the loopback proxy), `LocalMediaServer` (relay route; `writeText`/`writeAll` made internal).

Xcode wiring was done by editing `project.pbxproj` with a script, not in Xcode. Open the project once and confirm: the
five `Plugin/Relay*.swift` and `StatocystRelayPlugin.swift` files plus the `RelayCore` group appear with no red
(missing) entries and are in the App target's "Compile Sources".

## Must be verified on a real device (not verifiable here)

1. The code does not compile on this machine; first build in Xcode and fix any compiler errors in the six Apple-only files.
2. Exporter: `sec_protocol_metadata_create_secret` with label `EXPORTER-Channel-Binding`, 32 bytes. This API has no context parameter; TLS 1.3 treats "no context" and "empty context" identically, so it should equal the Android/Node RFC 9266 value. Confirm by pairing against a real relay: a wrong binding shows up as `wrong_code` on every attempt.
3. Pairing handshake: the verify block checks chain + hostname (`RelayTrust`) and records the leaf SPKI hash; confirm the NWConnection reaches `.ready`, ALPN reports `statocyst-pair/1`, and a plain-TLS server (wrong ALPN) is refused.
4. Secure Enclave identity: `SecKeyCreateRandomKey` with `kSecAttrTokenIDSecureEnclave` and `.privateKeyUsage`, `SecKeyCreateSignature` with `.ecdsaSignatureMessageX962SHA256` (the relay accepts the CSR), then `SecItemAdd` of the certificate and `SecIdentityCreateWithCertificate` producing an identity URLSession can use for the mTLS client-certificate challenge. This pairing of certificate and Secure Enclave key by public-key hash is the least certain step. The simulator uses the software key path.
5. Access control: the key is `AfterFirstUnlockThisDeviceOnly`; confirm it signs while the device is locked (background playback and downloads).
6. Pinned mTLS via URLSession: the server-trust challenge verifies chain + hostname against the system roots and then compares the leaf SPKI hash to the stored pin. Confirm JellyfinClient requests and artwork succeed, and that a different leaf is refused with `pin_mismatch` in share calls.
7. AVPlayer playback through LocalMediaServer over mTLS: start a stream from a relay server, confirm seeking works (Range passthrough, 206 responses), pause/resume, and that stopping playback closes the upstream request. Transcoded streams have no Content-Length; confirm AVPlayer accepts the close-delimited body.
8. Background downloads: `BackgroundDownloadSession` answers the session-level challenge; confirm a pinned download completes with the app suspended and relaunched.
9. Debug dev overrides: `Application Support/relay-dev.json` (`{"caPem": "...", "resolve": {"host": "ip[:port]"}}`) is read only in DEBUG builds. Requests are rewritten to the dev address with the original `Host` header; URLSession sends no SNI for an IP literal, so a dev relay that routes by SNI will not work through this path (pairing does set SNI). The extra CA is added as a trust anchor (DEBUG only) next to the system roots; chain + hostname are evaluated against the relay hostname, then the pin is checked (`RelayTrust.swift`).
10. Share calls: error codes (`not_paired`, `not_relay_server`, `missing_token`, plugin codes passed through, 404 to `not_found`) against a real plugin build.
11. Capacitor registration: `StatocystRelay` appears in the JS plugin list and the shared `capacitor-bridge.ts` calls resolve (`status` resolves a bare RelayStatus).
12. Re-pair same relay: the second pairing must prove the stored identity, then delete the old key and certificate.
