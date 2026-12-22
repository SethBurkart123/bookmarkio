import Foundation
import Security

/// The signed-in server, kept in the keychain and shared with the share extension through a keychain access group.
struct StoredSession: Codable, Equatable {
    let server: URL
    let email: String
    let token: String
}

enum SessionStore {
    private static let service = "app.bookmarkio.session"
    private static let account = "current"

    /// "<team prefix>app.bookmarkio.shared", from the Info.plist key the build fills in with $(AppIdentifierPrefix).
    private static var accessGroup: String? {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String, !prefix.isEmpty, !prefix.contains("$") else { return nil }
        return prefix + "app.bookmarkio.shared"
    }

    private static func query(group: String?) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        if let group { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    static func load() -> StoredSession? {
        for group in [accessGroup, nil] {
            var q = query(group: group)
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            if SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data {
                return try? JSONDecoder().decode(StoredSession.self, from: data)
            }
            if accessGroup == nil { break }
        }
        return nil
    }

    @discardableResult
    static func save(_ session: StoredSession) -> Bool {
        guard let data = try? JSONEncoder().encode(session) else { return false }
        clear()
        // An unsigned simulator build has no access group; it keeps the session to itself then.
        for group in [accessGroup, nil] {
            var q = query(group: group)
            q[kSecValueData as String] = data
            q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            if SecItemAdd(q as CFDictionary, nil) == errSecSuccess { return true }
            if accessGroup == nil { break }
        }
        return false
    }

    static func clear() {
        SecItemDelete(query(group: accessGroup) as CFDictionary)
        SecItemDelete(query(group: nil) as CFDictionary)
    }
}
