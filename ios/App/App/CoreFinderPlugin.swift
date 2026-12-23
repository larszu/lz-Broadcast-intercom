import Capacitor
import Foundation

/// Findet Intercom-Kerne im lokalen Netz: sie melden sich per mDNS als
/// `_lzintercom._tcp` an (apps/server/src/discovery.ts). Die Oberflaeche
/// fragt mit `search` wiederholt den Stand ab (apps/web/src/lib/kernSuche.ts);
/// der erste Aufruf startet die Suche, `stop` beendet sie.
///
/// iOS fragt beim ersten Suchen nach dem lokalen Netz. Wer ablehnt, bekommt
/// eine leere Liste und tippt die Adresse wie bisher.
@objc(CoreFinderPlugin)
public class CoreFinderPlugin: CAPPlugin, CAPBridgedPlugin, NetServiceBrowserDelegate, NetServiceDelegate {
    public let identifier = "CoreFinderPlugin"
    public let jsName = "CoreFinder"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "search", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    // Alles auf dem Hauptthread: dort laufen auch die Rueckrufe von Bonjour.
    private var browser: NetServiceBrowser?
    private var services: [NetService] = []

    @objc func search(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.browser == nil {
                let browser = NetServiceBrowser()
                browser.delegate = self
                self.browser = browser
                browser.searchForServices(ofType: "_lzintercom._tcp.", inDomain: "local.")
            }
            let cores = self.services.compactMap { service -> JSObject? in
                let hosts = Self.ipv4(service.addresses ?? [])
                return hosts.isEmpty ? nil : ["name": service.name, "hosts": hosts, "port": service.port]
            }
            call.resolve(["cores": cores])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.end()
            call.resolve()
        }
    }

    private func end() {
        browser?.delegate = nil
        browser?.stop()
        browser = nil
        services.forEach { $0.delegate = nil; $0.stop() }
        services = []
    }

    private static func ipv4(_ addresses: [Data]) -> [String] {
        addresses.compactMap { data in
            guard data.count >= MemoryLayout<sockaddr_in>.size else { return nil }
            var address = data.withUnsafeBytes { $0.loadUnaligned(as: sockaddr_in.self) }
            guard address.sin_family == sa_family_t(AF_INET) else { return nil }
            var text = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            guard inet_ntop(AF_INET, &address.sin_addr, &text, socklen_t(text.count)) != nil else { return nil }
            return String(cString: text)
        }
    }

    public func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        services.removeAll { $0.name == service.name }
        services.append(service)
        service.delegate = self
        service.resolve(withTimeout: 5)
    }

    public func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        services.removeAll { $0.name == service.name }
    }

    /// Ohne Netz oder Erlaubnis: der naechste `search` versucht es neu.
    public func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        CAPLog.print("[lzi-suche] keine Suche moeglich:", errorDict)
        end()
    }

    public func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            if self.services.contains(sender) { sender.resolve(withTimeout: 5) }
        }
    }
}
