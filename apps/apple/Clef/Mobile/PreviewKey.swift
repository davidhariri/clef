#if os(iOS)
import CryptoKit
import Foundation
import Security

enum PreviewKey {
    static func register(_ connection: Connection, installation: String) throws -> Data {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "PreviewKeyGroup") as? String else {
            throw ChatError.keychain
        }

        let scope = Data(SHA256.hash(data: try JSONEncoder().encode([
            installation, connection.server.absoluteString, connection.token
        ])))
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: "Clef Preview",
            kSecAttrAccount as String: "key"
        ]
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecReturnAttributes as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &item)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ChatError.keychain }

        if let record = item as? [String: Any], record[kSecAttrGeneric as String] as? Data == scope,
           let data = record[kSecValueData as String] as? Data, data.count == 32 {
            return data
        }

        let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        var values: [String: Any] = [
            kSecValueData as String: key,
            kSecAttrGeneric as String: scope,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        if status == errSecItemNotFound {
            values.merge(query) { _, new in new }
            guard SecItemAdd(values as CFDictionary, nil) == errSecSuccess else { throw ChatError.keychain }
        } else {
            guard SecItemUpdate(query as CFDictionary, values as CFDictionary) == errSecSuccess else {
                throw ChatError.keychain
            }
        }

        return key
    }
}
#endif
