import Foundation
import Observation

@MainActor @Observable
final class Preferences {
    static let shared = Preferences()
    private static let diagnosticsKey = "nerdMode"
    private let cloud = NSUbiquitousKeyValueStore.default
    private let local = UserDefaults.standard
    @ObservationIgnored private var observer: NSObjectProtocol?
    private var diagnostics: Bool

    var nerdMode: Bool {
        get { diagnostics }
        set {
            guard newValue != diagnostics else { return }

            setDiagnostics(newValue)
            cloud.set(diagnostics, forKey: Self.diagnosticsKey)
        }
    }

    private init() {
        diagnostics = local.bool(forKey: Self.diagnosticsKey)

        observer = NotificationCenter.default.addObserver(
            forName: NSUbiquitousKeyValueStore.didChangeExternallyNotification,
            object: cloud,
            queue: .main
        ) { [weak self] notification in
            let reason = notification.userInfo?[NSUbiquitousKeyValueStoreChangeReasonKey] as? Int
            guard reason != NSUbiquitousKeyValueStoreQuotaViolationChange else { return }

            let keys = notification.userInfo?[NSUbiquitousKeyValueStoreChangedKeysKey] as? [String]
            MainActor.assumeIsolated {
                self?.receive(keys: keys, accountChanged: reason == NSUbiquitousKeyValueStoreAccountChange)
            }
        }

        receive()
    }

    func refresh() {
        cloud.synchronize()
        receive()
    }

    private var cloudDiagnostics: Bool? {
        cloud.object(forKey: Self.diagnosticsKey) as? Bool
    }

    private func receive(keys: [String]? = nil, accountChanged: Bool = false) {
        if accountChanged {
            setDiagnostics(cloudDiagnostics ?? false)
            return
        }

        if keys?.contains(Self.diagnosticsKey) ?? true, let enabled = cloudDiagnostics {
            setDiagnostics(enabled)
        }
    }

    private func setDiagnostics(_ value: Bool) {
        guard value != diagnostics else { return }

        diagnostics = value
        local.set(value, forKey: Self.diagnosticsKey)
    }
}
