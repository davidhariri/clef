import Foundation
import Observation

@MainActor @Observable
final class Preferences {
    static let shared = Preferences()
    private static let colorKey = "chatTint"
    private static let diagnosticsKey = "nerdMode"
    private let cloud = NSUbiquitousKeyValueStore.default
    private let local = UserDefaults.standard
    @ObservationIgnored private var observer: NSObjectProtocol?
    @ObservationIgnored private var pendingTint: Task<Void, Never>?
    private var color: Int
    private var diagnostics: Bool

    var tint: ChatTint {
        get { ChatTint(rawValue: color) }
        set {
            guard newValue.rawValue != color else { return }

            color = newValue.rawValue
            pendingTint?.cancel()
            pendingTint = Task {
                try? await Task.sleep(for: .milliseconds(200))
                guard !Task.isCancelled else { return }

                flushTint()
            }
        }
    }

    var nerdMode: Bool {
        get { diagnostics }
        set {
            guard newValue != diagnostics else { return }

            setDiagnostics(newValue)
            cloud.set(diagnostics, forKey: Self.diagnosticsKey)
        }
    }

    private init() {
        color = local.object(forKey: Self.colorKey) as? Int ?? ChatTint.blue.rawValue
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

    func flushTint() {
        guard let pendingTint else { return }

        pendingTint.cancel()
        self.pendingTint = nil

        local.set(color, forKey: Self.colorKey)
        cloud.set(Int64(color), forKey: Self.colorKey)
    }

    private var cloudColor: Int? {
        guard let rgb = cloud.object(forKey: Self.colorKey) as? Int, (0...0xFFFFFF).contains(rgb) else { return nil }

        return rgb
    }

    private var cloudDiagnostics: Bool? {
        cloud.object(forKey: Self.diagnosticsKey) as? Bool
    }

    private func receive(keys: [String]? = nil, accountChanged: Bool = false) {
        if accountChanged {
            pendingTint?.cancel()
            pendingTint = nil

            color = cloudColor ?? ChatTint.blue.rawValue
            local.set(color, forKey: Self.colorKey)
            setDiagnostics(cloudDiagnostics ?? false)
            return
        }

        if pendingTint == nil, keys?.contains(Self.colorKey) ?? true, let rgb = cloudColor, rgb != color {
            color = rgb
            local.set(rgb, forKey: Self.colorKey)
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
