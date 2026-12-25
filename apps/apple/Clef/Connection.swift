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

    private static var key: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Clef",
            kSecAttrAccount as String: "connection"
        ]
    }

    static func saved() -> Connection? {
        var query = key
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }

        return try? JSONDecoder().decode(Connection.self, from: data)
    }

    func save() throws {
        var values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(Self.key as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            values.merge(Self.key) { _, new in new }
            status = SecItemAdd(values as CFDictionary, nil)
        }

        guard status == errSecSuccess else { throw ChatError.keychain }
    }
}
