import Foundation

struct SecretRequest: Decodable, Equatable, Sendable {
    let collection: String
    let name: String
}

struct SecretMetadata: Decodable, Identifiable, Sendable {
    let id: UUID
    let collection: String
    let name: String
}

enum SecretChange: Sendable {
    case add(collection: String, name: String, value: String, requestedBy: String? = nil)
    case replace(UUID, value: String)
    case delete(UUID)

    var id: String? {
        switch self {
        case .add: nil
        case .replace(let id, _), .delete(let id): id.uuidString.lowercased()
        }
    }

    func apply(to request: inout URLRequest) throws {
        switch self {
        case .add(let collection, let name, let value, let requestedBy):
            request.httpMethod = "POST"
            var body = ["collection": collection, "name": name, "value": value]
            body["requestedBy"] = requestedBy
            request.httpBody = try JSONEncoder().encode(body)
        case .replace(_, let value):
            request.httpMethod = "PUT"
            request.httpBody = try JSONEncoder().encode(["value": value])
        case .delete:
            request.httpMethod = "DELETE"
            return
        }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
}

enum SecretError: String, Decodable, LocalizedError {
    case disabled = "secrets_disabled"
    case locked = "secrets_locked"
    case changed = "secret_changed"
    case duplicate = "duplicate_secret"
    case full = "secrets_full"
    case tooLarge = "secret_too_large"
    case invalid = "invalid_secret"
    case unsupported, unavailable

    var errorDescription: String? {
        switch self {
        case .disabled: "Set HOMEWARD_PROVIDER_KEY on the server to enable Secrets."
        case .locked: "Homeward can’t open your secrets. Check the saved data and the original HOMEWARD_PROVIDER_KEY on the server."
        case .changed: "This secret changed on another device. Close the editor and refresh the list."
        case .duplicate: "That name is already in this collection. Choose a different name or replace the existing value."
        case .full: "This server already has 100 secrets. Delete one before adding another."
        case .tooLarge: "Use a value of at most 4,096 UTF-8 bytes."
        case .invalid: "Use single-line names of up to 64 characters and enter a value."
        case .unsupported: "Update your Homeward server to manage secrets."
        case .unavailable: "Couldn’t confirm the result. Check your connection and refresh the list."
        }
    }

    static func message(for error: Error) -> String {
        if let error = error as? ChatError { return error.localizedDescription }
        return (error as? SecretError ?? .unavailable).localizedDescription
    }
}
