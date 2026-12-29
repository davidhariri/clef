#if os(iOS)
import Foundation
import Security

struct ShareAccess: Codable, Sendable {
    let connection: Connection
    let installation: String?

    private static var key: [String: Any] {
        var key: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "Homeward Share",
            kSecAttrAccount as String: "access"
        ]
        key[kSecAttrAccessGroup as String] = Bundle.main.object(forInfoDictionaryKey: "ShareKeyGroup")
        return key
    }

    static func saved() -> ShareAccess? {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }

        return try? JSONDecoder().decode(ShareAccess.self, from: data)
    }

    func save() throws {
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(Self.key as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(values.merging(Self.key) { new, _ in new } as CFDictionary, nil)
        }

        guard status == errSecSuccess else { throw ChatError.keychain }
    }

    static func remove() {
        SecItemDelete(key as CFDictionary)
        AgentSuggestion.removeAll()
    }
}
#endif
