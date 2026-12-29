import Foundation

struct ConnectionOffer: Decodable, Equatable, Sendable {
    let name: String
    let url: URL
    let site: String
    var reason: String? = nil
    var signIn: Bool? = nil

    var host: String { url.host() ?? site }
}

struct AgentConnection: Decodable, Equatable, Identifiable, Sendable {
    enum Status: String, Decodable, Sendable {
        case ready, signIn, error
    }

    let id: UUID
    let name: String
    let url: URL
    let site: String
    let status: Status
    let canSignIn: Bool
    let signedIn: Bool
    let usesKey: Bool
    var signInUrl: URL? = nil
    var signInReturns: Bool? = nil

    var summary: String {
        switch status {
        case .ready: signedIn ? "Signed in" : "Ready"
        case .signIn: "Sign In"
        case .error: usesKey ? "Check key" : "Not working"
        }
    }
}

struct ConnectionList: Decodable, Sendable {
    let connections: [AgentConnection]
    var search: ConnectionOffer? = nil
}

enum ConnectionChange: Sendable {
    case add(name: String, url: String, owner: String?, agent: String? = nil, signIn: Bool = false)
    case rename(UUID, String)
    case remove(UUID)
    case startSignIn(UUID, agent: String? = nil)
    case finishSignIn(UUID, callback: URL, agent: String? = nil)
    case signOut(UUID)

    var owner: String? {
        if case .add(_, _, let owner, _, _) = self { return owner }
        return nil
    }

    var path: String {
        switch self {
        case .add: "v1/connections"
        case .rename(let id, _), .remove(let id): "v1/connections/\(id.uuidString.lowercased())"
        case .startSignIn(let id, _), .finishSignIn(let id, _, _), .signOut(let id):
            "v1/connections/\(id.uuidString.lowercased())/sign-in"
        }
    }

    func apply(to request: inout URLRequest) throws {
        struct Body: Encodable {
            var name: String? = nil
            var url: String? = nil
            var callback: String? = nil
            var agent: String? = nil
            var signIn: Bool? = nil
        }

        let body: Body?
        switch self {
        case .add(let name, let url, _, let agent, let signIn):
            request.httpMethod = "POST"
            body = Body(name: name, url: url, agent: agent, signIn: signIn)
        case .rename(_, let name):
            request.httpMethod = "PATCH"
            body = Body(name: name)
        case .startSignIn(_, let agent):
            request.httpMethod = "POST"
            body = Body(agent: agent)
        case .finishSignIn(_, let callback, let agent):
            request.httpMethod = "PUT"
            body = Body(callback: callback.absoluteString, agent: agent)
        case .remove, .signOut:
            request.httpMethod = "DELETE"
            body = nil
        }

        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
    }
}

enum ConnectionError: String, Decodable, LocalizedError {
    case invalid = "invalid_connection"
    case duplicate = "duplicate_connection"
    case full = "connections_full"
    case failed = "connection_failed"
    case needsKey = "key_required"
    case missing = "connection_not_found"
    case internetOff = "internet_disabled"
    case signInDisabled = "sign_in_disabled"
    case signInFailed = "sign_in_failed"
    case signInDenied = "sign_in_denied"
    case signInExpired = "sign_in_expired"
    case signInRefused = "sign_in_refused"
    case unsupported, unavailable

    var errorDescription: String? {
        switch self {
        case .invalid: "Enter a short name and the service’s HTTPS address."
        case .duplicate: "This name or address is already in this agent’s connections."
        case .full: "This agent already has 50 connections. Remove one before adding another."
        case .failed: "There’s no MCP server at this address, or it isn’t answering."
        case .needsKey: "This service needs a key. Save the key in this agent’s secrets, then ask it to connect the service."
        case .missing: "This connection was already removed."
        case .internetOff: "Turn on Internet access in this agent’s settings first."
        case .signInDisabled: "Set HOMEWARD_PROVIDER_KEY on the server to sign in to connections."
        case .signInFailed: "The service couldn’t complete the sign-in. Try again."
        case .signInDenied: "Access wasn’t allowed. Sign in again to use your account."
        case .signInExpired: "This sign-in expired. Try again."
        case .signInRefused: "This service doesn’t accept Homeward yet. Ask the agent to set up its sign-in with a client ID."
        case .unsupported: "Update your Homeward server to use connections."
        case .unavailable: "Couldn’t confirm the result. Check your connection and try again."
        }
    }

    static func message(for error: Error) -> String {
        if let error = error as? ChatError { return error.localizedDescription }
        return (error as? ConnectionError ?? .unavailable).localizedDescription
    }
}
