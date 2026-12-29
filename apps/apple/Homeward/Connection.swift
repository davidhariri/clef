import Foundation

struct Connection: Codable, Hashable, Sendable {
    static let pauseKey = "connectionPaused"
    static var paused: Bool { UserDefaults.standard.bool(forKey: pauseKey) }

    let server: URL
    let token: String

    init(address: String, token: String) throws {
        server = try Self.server(at: address)
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !self.token.isEmpty, !self.token.contains(where: \.isNewline) else {
            throw ChatError.unauthorized
        }
    }

    static func server(at address: String) throws -> URL {
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: address, encodingInvalidCharacters: false),
              url.scheme?.lowercased() == "https" || Self.isLoopback(url), url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else {
            throw ChatError.invalidAddress
        }
        return url
    }

    var isLocal: Bool { Self.isLoopback(server) }

    var usesTailscale: Bool { Self.usesTailscale(server) }

    static func usesTailscale(_ server: URL) -> Bool { server.host?.hasSuffix(".ts.net") == true }

    var unreachableAdvice: String? {
        guard usesTailscale else { return nil }
        return "Open Tailscale on this device and check that it’s connected. Your Mac also needs to be awake and connected to Tailscale."
    }

    private static func isLoopback(_ url: URL) -> Bool {
        #if os(macOS)
        url.scheme?.lowercased() == "http" && url.host == "127.0.0.1"
        #else
        false
        #endif
    }

    static func saved() -> Connection? {
        do {
            let local = try read(.device)
            if paused { return local?.connection }
            if let local, UserDefaults.standard.bool(forKey: "connectionPinned") {
                return local.connection
            }

            if let local, local.legacy {
                try? local.connection.save()
                return local.connection
            }

            guard let connection = (try? read(.lastUsed))?.connection ?? local?.connection else {
                return nil
            }

            try connection.save()
            return connection
        } catch {
            return nil
        }
    }

    func save() throws {
        try KeychainItem.device.write(JSONEncoder().encode(self))
        UserDefaults.standard.set(true, forKey: "connectionPinned")
    }

    func forget() {
        try? KeychainItem.device.delete()
        if (try? Self.read(.lastUsed))?.connection == self { try? KeychainItem.lastUsed.delete() }
        UserDefaults.standard.removeObject(forKey: "connectionPinned")
    }

    func remember() async {
        guard !isLocal, !Task.isCancelled, !Self.paused, (try? Self.read(.lastUsed))?.connection != self else { return }

        try? KeychainItem.lastUsed.write(JSONEncoder().encode(self))
    }

    private static func read(_ key: KeychainItem) throws -> (connection: Connection, legacy: Bool)? {
        guard let item = try key.read() else { return nil }

        let stored = try JSONDecoder().decode(Connection.self, from: item.data)
        let connection = try Connection(address: stored.server.absoluteString, token: stored.token)
        return (connection, item.legacy)
    }
}
