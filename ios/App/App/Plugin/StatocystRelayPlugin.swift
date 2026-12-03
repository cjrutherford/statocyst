import Foundation
import Capacitor
#if canImport(RelayCore)
import RelayCore
#endif

/// Statocyst Relay pairing and share calls for the web layer. Every method resolves
/// `{ok: true, value}` or `{ok: false, error: {code, message}}` and never rejects for an expected failure
/// (`status` resolves a bare RelayStatus), matching the Android plugin.
@objc(StatocystRelayPlugin)
public class StatocystRelayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "StatocystRelayPlugin"
    public let jsName = "StatocystRelay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unpair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listShares", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "directShareInfo", returnType: CAPPluginReturnPromise),
    ]

    private let io = DispatchQueue(label: "statocyst.relay.plugin")

    static func failure(_ code: String, _ message: String) -> [String: Any] {
        ["ok": false, "error": ["code": code, "message": message]]
    }

    @objc func pair(_ call: CAPPluginCall) {
        let host = call.getString("host") ?? ""
        let code = call.getString("code") ?? ""
        let deviceName = call.getString("deviceName") ?? ""
        io.async {
            do {
                let id = try RelayService.shared.pair(host: host, code: code, deviceName: deviceName)
                call.resolve(["ok": true, "value": RelayIdentity.statusDictionary(id)])
            } catch let e as RelayError {
                call.resolve(Self.failure(e.code, e.message))
            } catch {
                call.resolve(Self.failure("internal_error", "Pairing failed unexpectedly."))
            }
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        io.async { call.resolve(RelayIdentity.statusDictionary(RelayService.shared.status())) }
    }

    @objc func unpair(_ call: CAPPluginCall) {
        io.async {
            RelayService.shared.unpair()
            call.resolve(RelayIdentity.statusDictionary(nil))
        }
    }

    @objc func createShare(_ call: CAPPluginCall) {
        // An absent or null expiry means the plugin default; a non-integer value is passed as an invalid 0 so it is refused.
        var hours: Int?
        if let raw = call.options["expiresInHours"], !(raw is NSNull) { hours = call.getInt("expiresInHours") ?? 0 }
        let serverId = call.getString("serverId"), itemId = call.getString("itemId"), direct = call.getString("mode") == "direct"
        share(call) { RelayShareClient.execute(op: "create", serverId: serverId, itemId: itemId, expiresInHours: hours, direct: direct) }
    }

    @objc func listShares(_ call: CAPPluginCall) {
        let serverId = call.getString("serverId"), direct = call.getString("mode") == "direct"
        share(call) { RelayShareClient.execute(op: "list", serverId: serverId, direct: direct) }
    }

    /// `directShareInfo({serverId})`: whether Jellyfin's own address can host share links. Needs no relay pairing.
    @objc func directShareInfo(_ call: CAPPluginCall) {
        let serverId = call.getString("serverId")
        share(call) { RelayShareClient.execute(op: "info", serverId: serverId, direct: true) }
    }

    @objc func deleteShare(_ call: CAPPluginCall) {
        let serverId = call.getString("serverId"), id = call.getString("id"), direct = call.getString("mode") == "direct"
        share(call) { RelayShareClient.execute(op: "delete", serverId: serverId, shareId: id, direct: direct) }
    }

    private func share(_ call: CAPPluginCall, _ block: @escaping () -> [String: Any]) {
        io.async { call.resolve(block()) }
    }
}
