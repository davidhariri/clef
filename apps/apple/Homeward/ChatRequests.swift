import Foundation

enum ChatError: LocalizedError {
    case invalidAddress, unauthorized, unavailable, keychain, tooLong, missingChat, responding, modelBusy, modelUnavailable, invalidSettings
    case mentionUnavailable, pinsUnsupported, notAllowed

    var errorDescription: String? {
        switch self {
        case .invalidAddress: "Enter the HTTPS address of your Homeward server."
        case .unauthorized: "This server doesn’t know this device. Connect again with a new code or token."
        case .notAllowed: "Only the person who made this agent can change it."
        case .unavailable: "Can’t reach Homeward. Check your connection."
        case .keychain: "Couldn’t save the connection in Keychain."
        case .tooLong: "This message is too long. Try a shorter one."
        case .missingChat: "This agent is no longer available."
        case .mentionUnavailable: "Someone you mentioned changed or is no longer available."
        case .pinsUnsupported: "Update Homeward on your server to pin agents."
        case .responding: "Wait for this agent to finish replying before deleting it."
        case .modelBusy: "Wait for this agent to finish replying before changing its settings."
        case .invalidSettings: "Reopen Agent Settings to see the available models and thinking levels."
        case .modelUnavailable: "Tap the agent’s name and choose an available model."
        }
    }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}

struct ChatAPI: Sendable, Identifiable {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil

        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    let connection: Connection
    let id: String

    static func request(
        _ connection: Connection, path: String = "v1/conversations", id: String? = nil, action: String? = nil, agent: String? = nil
    ) -> URLRequest {
        var url = connection.server.appending(path: path)
        if let id { url.append(component: id) }
        if let action { url.append(component: action) }
        if let agent { url.append(queryItems: [URLQueryItem(name: "agent", value: agent)]) }

        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("Bearer " + connection.token, forHTTPHeaderField: "Authorization")

        return request
    }

    static func check(_ response: URLResponse, expected: Int) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case expected: return
        case 401: throw ChatError.unauthorized
        case 403: throw ChatError.notAllowed
        case 413: throw ChatError.tooLong
        default: throw ChatError.unavailable
        }
    }

    static func conversations(_ connection: Connection) async throws -> [Conversation] {
        let (data, response) = try await session.data(for: request(connection))
        try check(response, expected: 200)
        return try decodeConversations(data)
    }

    static func decodeConversations(_ data: Data) throws -> [Conversation] {
        struct List: Decodable {
            let conversations: [Conversation]
        }

        let chats = try JSONDecoder().decode(List.self, from: data).conversations
        guard !chats.isEmpty, chats.allSatisfy(\.validID) else { throw ChatError.unavailable }

        return chats
    }

    struct MessageInput: Encodable, Sendable {
        let text: String
        let utcOffsetMinutes: Int
        let timeZone: String
        let replyTo: String?
        private(set) var attachments: [MessageAttachment]?
        private(set) var mentions: [AgentMention]?

        mutating func removeMentions() {
            mentions = nil
        }

        init(text: String, replyTo: String?, files: [MessageAttachment], mentions: [AgentMention] = []) throws {
            guard text.utf16.count <= 32_000 else { throw ChatError.tooLong }

            self.mentions = mentions.isEmpty ? nil : mentions
            self.text = text
            self.replyTo = replyTo
            utcOffsetMinutes = TimeZone.current.secondsFromGMT() / 60
            timeZone = TimeZone.current.identifier
            guard try JSONEncoder().encode(self).count <= 65_536 else { throw ChatError.tooLong }
            attachments = files.isEmpty ? nil : files
        }
    }

    func send(_ input: MessageInput, key: UUID, installation: String?) async throws {
        var request = Self.request(connection, id: id, action: "messages")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key.uuidString, forHTTPHeaderField: "Idempotency-Key")
        request.setValue(installation, forHTTPHeaderField: "X-Homeward-Installation")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        request.httpBody = try encoder.encode(input)

        let (data, response) = try await Self.session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if input.mentions != nil, status != 202,
           let failure = try? JSONDecoder().decode([String: String].self, from: data),
           let code = failure["error"], ["agent_renamed", "invalid_mentions", "not_found"].contains(code) {
            throw ChatError.mentionUnavailable
        }
        if status == 409 { throw ChatError.modelUnavailable }
        try Self.check(response, expected: 202)
    }
}
