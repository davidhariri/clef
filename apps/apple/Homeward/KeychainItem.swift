import Foundation
import Security

enum KeychainItem: String {
    case device = "connection"
    case lastUsed = "lastConnection"
    case pushIdentity
    case pushHandle
    case localServer

    private var key: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Homeward",
            kSecAttrAccount as String: rawValue,
            kSecAttrSynchronizable as String: self == .lastUsed,
            kSecUseDataProtectionKeychain as String: true
        ]
    }

    private var accessibility: CFString {
        switch self {
        case .lastUsed: kSecAttrAccessibleWhenUnlocked
        case .localServer: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        default: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        }
    }

    func read() throws -> (data: Data, legacy: Bool)? {
        var query = key
        query[kSecReturnData as String] = true
        query[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }

        guard status == errSecSuccess, let item = result as? [String: Any],
              let data = item[kSecValueData as String] as? Data else { throw ChatError.keychain }

        return (data, self == .device && item[kSecAttrGeneric as String] == nil)
    }

    func delete() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ChatError.keychain }
    }

    func write(_ data: Data) throws {
        var values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: accessibility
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
