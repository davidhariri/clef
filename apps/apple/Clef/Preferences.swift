import Foundation
import Observation

@MainActor @Observable
final class Preferences {
    static let shared = Preferences()
    private let color = Preference(.chatTint, fallback: ChatTint.blue.rawValue)
    private let diagnostics = Preference(.nerdMode, fallback: false)

    var tint: ChatTint {
        get { ChatTint(rawValue: color.value) }
        set { color.set(newValue.rawValue, delay: .milliseconds(200)) }
    }

    var nerdMode: Bool {
        get { diagnostics.value }
        set { diagnostics.set(newValue) }
    }

    func refresh() {
        color.sync()
        diagnostics.sync()
    }
}

@MainActor @Observable
private final class Preference<Value: Codable & Equatable & Sendable> {
    let key: KeychainItem
    private(set) var value: Value
    @ObservationIgnored private var update: Task<Void, Never>?
    private var pending: String { key.rawValue + ".pending" }

    init(_ key: KeychainItem, fallback: Value) {
        self.key = key
        value = UserDefaults.standard.object(forKey: key.rawValue) as? Value ?? fallback
    }

    func set(_ newValue: Value, delay: Duration = .zero) {
        guard newValue != value else { return }

        value = newValue
        UserDefaults.standard.set(newValue, forKey: key.rawValue)
        UserDefaults.standard.set(true, forKey: pending)
        sync(delay: delay)
    }

    func sync(delay: Duration = .zero) {
        update?.cancel()
        update = Task {
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled else { return }

            let defaults = UserDefaults.standard
            let local = defaults.object(forKey: key.rawValue) as? Value
            let changed = defaults.bool(forKey: pending)
            guard let result = try? await PreferenceStorage.shared.resolve(key, local, changed: changed),
                  !Task.isCancelled else { return }

            value = result
            if local != result { defaults.set(result, forKey: key.rawValue) }
            defaults.removeObject(forKey: pending)
        }
    }
}

private actor PreferenceStorage {
    static let shared = PreferenceStorage()

    func resolve<Value: Codable & Sendable>(_ key: KeychainItem, _ local: Value?, changed: Bool) throws -> Value? {
        try Task.checkCancellation()
        if !changed, let item = try key.read() {
            return try JSONDecoder().decode(Value.self, from: item.data)
        }

        if let local { try key.write(JSONEncoder().encode(local)) }
        return local
    }
}
