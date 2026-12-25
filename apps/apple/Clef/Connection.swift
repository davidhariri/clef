import Foundation
import Security

struct Connection: Codable, Equatable, Sendable {
    let server: URL
    let token: String

    init(address: String, token: String) throws {
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: address, encodingInvalidCharacters: false),
              url.scheme?.lowercased() == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else {
            throw ChatError.invalidAddress
        }

        self.server = url
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !self.token.isEmpty, !self.token.contains(where: \.isNewline) else {
            throw ChatError.unauthorized
        }
    }

    static func saved() -> Connection? {
        do {
            let local = try Item.device.read()
            if let local, UserDefaults.standard.bool(forKey: "connectionPinned") {
                return local.connection
            }

            if let local, local.legacy {
                try? local.connection.save()
                return local.connection
            }

            guard let connection = (try? Item.lastUsed.read())?.connection ?? local?.connection else {
                return nil
            }

            try connection.save()
            return connection
        } catch {
            return nil
        }
    }

    func save() throws {
        try Item.device.write(self)
        UserDefaults.standard.set(true, forKey: "connectionPinned")
    }

    func remember() async {
        guard !Task.isCancelled, (try? Item.lastUsed.read())?.connection != self else { return }

        try? Item.lastUsed.write(self)
    }

    private enum Item: String {
        case device = "connection"
        case lastUsed = "lastConnection"

        private var key: [String: Any] {
            [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Clef",
                kSecAttrAccount as String: rawValue,
                kSecAttrSynchronizable as String: self == .lastUsed
            ]
        }

        func read() throws -> (connection: Connection, legacy: Bool)? {
            var query = key
            query[kSecReturnData as String] = true
            query[kSecReturnAttributes as String] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }

            guard status == errSecSuccess, let item = result as? [String: Any],
                  let data = item[kSecValueData as String] as? Data else { throw ChatError.keychain }

            let stored = try JSONDecoder().decode(Connection.self, from: data)
            let connection = try Connection(address: stored.server.absoluteString, token: stored.token)
            return (connection, self == .device && item[kSecAttrGeneric as String] == nil)
        }

        func write(_ connection: Connection) throws {
            var values: [String: Any] = [
                kSecValueData as String: try JSONEncoder().encode(connection),
                kSecAttrAccessible as String: self == .device
                    ? kSecAttrAccessibleWhenUnlockedThisDeviceOnly : kSecAttrAccessibleWhenUnlocked
            ]
            if self == .device {
                values[kSecAttrGeneric as String] = Data("pinned".utf8)
            }

            var status = SecItemUpdate(key as CFDictionary, values as CFDictionary)
            if status == errSecItemNotFound {
                values.merge(key) { _, new in new }
                status = SecItemAdd(values as CFDictionary, nil)
            }

            guard status == errSecSuccess else { throw ChatError.keychain }
        }
    }
}
