#if os(macOS)
import Foundation
import ServiceManagement

enum LocalServerError: LocalizedError {
    case blocked, occupied, stopped, keys
    case download(String?)

    var errorDescription: String? {
        switch self {
        case .blocked: "Homeward isn’t allowed to run in the background. Turn it on in System Settings → General → Login Items & Extensions."
        case .occupied: "Another program is using Homeward’s port. If you run your own Homeward server, stop it and try again."
        case .download(let message): message ?? "The model didn’t download. Try again."
        case .keys: "The file \(LocalServerKeys.fileName) needs HOMEWARD_TOKEN and HOMEWARD_PROVIDER_KEY. Correct it and try again."
        case .stopped: "The server didn’t start. Choose Help → Save Logs… to find out why."
        }
    }
}

struct LocalServerKeys: Codable {
    static let fileName = "server-keys.env"

    let token: String
    let provider: String

    static func saved() throws -> LocalServerKeys? {
        try KeychainItem.localServer.read().map { try JSONDecoder().decode(Self.self, from: $0.data) }
    }

    static func create() throws -> LocalServerKeys {
        let keys = LocalServerKeys(token: random(), provider: random())
        try KeychainItem.localServer.write(JSONEncoder().encode(keys))
        return keys
    }

    @MainActor static func imported() throws -> LocalServerKeys? {
        let file = LocalServer.directory.appending(path: fileName)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }

        let lines = try String(contentsOf: file, encoding: .utf8).split(whereSeparator: \.isNewline)
        let value = { (key: String) in
            lines.first { $0.hasPrefix("\(key)=") }.map { $0.dropFirst(key.count + 1).trimmingCharacters(in: .whitespaces) }
        }
        guard let token = value("HOMEWARD_TOKEN"), let provider = value("HOMEWARD_PROVIDER_KEY"),
            !token.isEmpty, !provider.isEmpty
        else { throw LocalServerError.keys }

        let keys = LocalServerKeys(token: token, provider: provider)
        try KeychainItem.localServer.write(JSONEncoder().encode(keys))
        try FileManager.default.removeItem(at: file)
        return keys
    }

    private static func random() -> String {
        var generator = SystemRandomNumberGenerator()
        return (0..<32).map { _ in String(format: "%02x", UInt8.random(in: .min ... .max, using: &generator)) }.joined()
    }
}

@MainActor
enum LocalServer {
    private static let agent = SMAppService.agent(plistName: "\(Bundle.main.bundleIdentifier ?? "").server.plist")
    private static let launchedKey = "localServerLaunched"
    static let keepsRunningKey = "localServerKeepsRunning"
    static let directory = LocalServerSettings.directory

    static var isRunning: Bool { agent.status == .enabled }
    static var isBlocked: Bool { agent.status == .requiresApproval }

    static var hasAgents: Bool {
        FileManager.default.fileExists(atPath: directory.appending(path: "conversations.sqlite").path)
    }

    static var keepsRunning: Bool {
        UserDefaults.standard.object(forKey: keepsRunningKey) as? Bool ?? true
    }

    static func manages(_ connection: Connection?) -> Bool {
        guard let connection, connection.isLocal else { return false }
        return (try? LocalServerKeys.saved())?.token == connection.token
    }

    static func start() async throws -> Connection {
        let imported = try LocalServerKeys.imported()
        if imported != nil, isRunning { await stop() }

        let keys = try imported ?? LocalServerKeys.saved() ?? .create()
        let port = try LocalServerSettings.port()
        let connection = try Connection(address: "http://127.0.0.1:\(port)", token: keys.token)

        if !isRunning || UserDefaults.standard.string(forKey: launchedKey) != version {
            try await restart()
        }
        if isBlocked { throw LocalServerError.blocked }

        do {
            try await reach(connection)
        } catch LocalServerError.stopped {
            Log.server.error("Server didn’t start")
            await stop()
            throw LocalServerError.stopped
        }
        return connection
    }

    static func start(model: String?) async throws -> Connection {
        if try LocalServerSettings.choose(model) { await stop() }
        return try await start()
    }

    static func relaunch() async throws {
        await stop()
        _ = try await start()
    }

    static func stop() async {
        Log.server.notice("Stopping server")
        try? await agent.unregister()
    }

    private static func restart() async throws {
        if isRunning { await stop() }

        do {
            try agent.register()
        } catch where isBlocked {
            throw LocalServerError.blocked
        }
        Log.server.notice("Registered server")
        UserDefaults.standard.set(version, forKey: launchedKey)
    }

    private static func reach(_ connection: Connection) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while true {
            do {
                _ = try await ChatAPI.conversations(connection)
                return
            } catch ChatError.unauthorized {
                throw LocalServerError.occupied
            } catch {
                guard ContinuousClock.now < deadline else { throw LocalServerError.stopped }
            }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    private static var version: String {
        let path = Bundle.main.executablePath ?? ""
        let changed = (try? FileManager.default.attributesOfItem(atPath: path)[.modificationDate]) as? Date
        return "\(path) \(changed?.timeIntervalSince1970 ?? 0)"
    }
}
#endif
