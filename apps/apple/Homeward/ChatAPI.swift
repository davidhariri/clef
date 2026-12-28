import SwiftUI

struct Conversation: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    var title: String?
    var tint: AgentColor?
    var shape: AgentShape?
    let status: String
    let lastMessage: String?
    let activity: Double?
    var unread: Int? = nil

    var name: String { title ?? "Agent" }
    var look: AgentLook { AgentLook(shape: shape ?? .home, color: tint ?? .teal) }
    var validID: Bool { !id.isEmpty && id.allSatisfy { $0.isASCII && $0.isNumber } }
}

struct Snapshot: Decodable, Equatable, Sendable {
    struct Message: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let requestId: String?
        let role: String
        let state: String
        let text: String
        let name: String?
        let result: String?
        let input: Int?
        let output: Int?
        let cached: Int?
        let tokensPerSecond: Double?
        let turnLatencyMs: Int?
        let previous: Int?
        let replyTo: String?
        let reaction: String?
        let delivery: String?
        let attachments: [AttachmentInfo]?
        var interim: Bool? = nil
        var picture: WebPicture? = nil
        var rich: RichReply? = nil
        var routineId: UUID? = nil
        var secretRequest: SecretRequest? = nil
        var connection: ConnectionOffer? = nil
        var error: String? = nil
        var agent: AgentReference? = nil
        var setting: String? = nil
        var mentions: [AgentReference]? = nil

        var isFinalReply: Bool { role == "assistant" && interim != true }
        var isChat: Bool { role == "user" || role == "assistant" }
        var isRoutine: Bool { role == "routine" }
        var isSetting: Bool { role == "setting" }
        var isConnectionChange: Bool { isSetting && ["connect", "disconnect", "rename"].contains(setting) }
        var isIncoming: Bool { isChat || role == "fromAgent" }
        var isAlwaysShown: Bool { isIncoming || isRoutine || isSetting || role == "toAgent" }

        func userText(_ foreground: Color) -> AttributedString {
            var content = AttributedString(text)
            for mention in mentions ?? [] {
                guard let range = content.range(of: mention.mention) else { continue }

                var name = AttributedString(mention.name)
                name.inlinePresentationIntent = .stronglyEmphasized
                var number = AttributedString("\u{202F}\(mention.id)")
                number.font = .caption
                number.foregroundColor = foreground.opacity(0.75)
                content.replaceSubrange(range, with: name + number)
            }
            return content
        }

        var displayID: String {
            if role == "user", let requestId { return "request:\(requestId)" }
            return id
        }
    }

    struct Helpers: Decodable, Equatable, Sendable {
        let remaining: Int

        var status: String? {
            switch remaining {
            case 1: "1 helper working"
            case 2...: "\(remaining) helpers working"
            default: nil
            }
        }
    }

    let id: String
    let title: String?
    let tint: AgentColor?
    let shape: AgentShape?
    var messages: [Message]
    let canGreet: Bool?
    let status: String
    var helpers: Helpers? = nil
    var waiting: [AgentReference]? = nil

    var backgroundStatus: String? {
        let agents = waiting ?? []
        let answers = agents.count > 1 ? "Waiting for \(agents.count) agents" : agents.first.map { "Waiting for \($0.name)" }
        let parts = [helpers?.status, answers].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct AgentSettings: Decodable, Equatable, Sendable {
    enum Provider: String, Decodable, Sendable {
        case ollama, openai, anthropic, google

        var name: String {
            switch self {
            case .ollama: "Ollama"
            case .openai: "OpenAI"
            case .anthropic: "Claude"
            case .google: "Gemini"
            }
        }

        var recipient: String? {
            switch self {
            case .ollama: nil
            case .openai: "OpenAI"
            case .anthropic: "Anthropic"
            case .google: "Google"
            }
        }
    }

    struct Model: Decodable, Hashable, Sendable {
        let provider: Provider
        let model: String
        let displayName: String?
        let thinkingLevels: [String]?
        var supportsTools: Bool? = nil
    }

    private(set) var tint: AgentColor?
    private(set) var shape: AgentShape?
    var provider: Provider
    var model: String
    var thinkingLevel: String?
    let models: [Model]
    let imageModel: String?

    var selection: Model {
        models.first { $0.provider == provider && $0.model == model }
            ?? Model(provider: provider, model: model, displayName: nil, thinkingLevels: nil)
    }

    mutating func select(_ next: Model, saved: AgentSettings) {
        guard selection != next else { return }

        provider = next.provider
        model = next.model
        thinkingLevel = next == saved.selection ? saved.thinkingLevel : nil
    }

    var look: AgentLook { AgentLook(shape: shape ?? .home, color: tint ?? .teal) }

    mutating func copyLook(from settings: AgentSettings) {
        tint = settings.tint
        shape = settings.shape
    }

    func change(to look: AgentLook) throws -> Data {
        var fields: [String: Any] = ["tint": look.color.rawValue]
        if shape != nil { fields["shape"] = look.shape.rawValue }

        return try JSONSerialization.data(withJSONObject: fields)
    }

    func changes(from saved: AgentSettings) throws -> Data {
        var fields: [String: Any] = [:]
        if selection != saved.selection {
            fields["provider"] = provider.rawValue
            fields["model"] = model
        }
        if let thinkingLevel, thinkingLevel != saved.thinkingLevel || selection != saved.selection {
            fields["thinkingLevel"] = thinkingLevel
        }

        return try JSONSerialization.data(withJSONObject: fields)
    }
}

struct OpenAIProvider: Decodable, Sendable {
    enum Status: String, Decodable, Sendable {
        case disconnected, connected, serverManaged, unavailable
    }

    let status: Status
    let email: String?
    let revoked: Bool?
}

enum ChatError: LocalizedError {
    case invalidAddress, unauthorized, unavailable, keychain, tooLong, missingChat, responding, modelBusy, modelUnavailable, invalidSettings
    case mentionUnavailable

    var errorDescription: String? {
        switch self {
        case .invalidAddress: "Enter the HTTPS address of your Homeward server."
        case .unauthorized: "Check the access token for this server."
        case .unavailable: "Can’t reach Homeward. Check your connection."
        case .keychain: "Couldn’t save the connection in Keychain."
        case .tooLong: "This message is too long. Try a shorter one."
        case .missingChat: "This agent is no longer available."
        case .mentionUnavailable: "A mentioned agent changed or is no longer available."
        case .responding: "Wait for this agent to finish replying before deleting it."
        case .modelBusy: "Wait for this agent to finish replying before changing its model or thinking level."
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
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil

        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    let connection: Connection
    let id: String

    private static func request(
        _ connection: Connection, path: String = "v1/conversations", id: String? = nil, action: String? = nil
    ) -> URLRequest {
        var url = connection.server.appending(path: path)
        if let id { url.append(component: id) }
        if let action { url.append(component: action) }

        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("Bearer " + connection.token, forHTTPHeaderField: "Authorization")

        return request
    }

    private static func check(_ response: URLResponse, expected: Int) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case expected: return
        case 401, 403: throw ChatError.unauthorized
        case 413: throw ChatError.tooLong
        default: throw ChatError.unavailable
        }
    }

    static func internetAccess(_ connection: Connection, change: Bool? = nil) async throws -> Bool {
        struct Permissions: Codable {
            let internet: Bool
        }

        var request = request(connection, path: "v1/permissions")
        if let change {
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(Permissions(internet: change))
        }

        let (data, response) = try await session.data(for: request)
        try check(response, expected: 200)
        return try JSONDecoder().decode(Permissions.self, from: data).internet
    }

    static func secrets(_ connection: Connection, change: SecretChange? = nil) async throws -> [SecretMetadata] {
        struct List: Decodable { let secrets: [SecretMetadata] }
        struct Failure: Decodable { let error: SecretError }

        var request = request(connection, path: "v1/secrets", id: change?.id)
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let change { try change.apply(to: &request) }

        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 400, 409, 413, 503:
            throw (try? JSONDecoder().decode(Failure.self, from: data).error) ?? SecretError.unavailable
        case 404, 405: throw SecretError.unsupported
        default: try check(response, expected: 200)
        }

        return try JSONDecoder().decode(List.self, from: data).secrets
    }

    static func connections(_ connection: Connection) async throws -> [AgentConnection] {
        struct List: Decodable { let connections: [AgentConnection] }

        let data = try await connectionData(connection, path: "v1/connections")
        return try JSONDecoder().decode(List.self, from: data).connections
    }

    @discardableResult
    static func changeConnection(_ connection: Connection, _ change: ConnectionChange) async throws -> AgentConnection? {
        let data = try await connectionData(connection, path: change.path, change: change)
        if case .remove = change { return nil }
        return try JSONDecoder().decode(AgentConnection.self, from: data)
    }

    static func connectionIcon(_ connection: Connection, id: UUID) async throws -> CGImage? {
        let path = "v1/connections/\(id.uuidString.lowercased())/icon"
        let (data, response) = try await session.data(for: request(connection, path: path))
        if [404, 502].contains((response as? HTTPURLResponse)?.statusCode) { return nil }
        try check(response, expected: 200)
        return try? await AttachmentProcessor.shared.icon(data)
    }

    private static func connectionData(
        _ connection: Connection, path: String, change: ConnectionChange? = nil
    ) async throws -> Data {
        struct Failure: Decodable { let error: ConnectionError }

        var request = request(connection, path: path)
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let change {
            request.timeoutInterval = 60
            try change.apply(to: &request)
        }

        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status != 200, let failure = try? JSONDecoder().decode(Failure.self, from: data) { throw failure.error }
        if status == 404 || status == 405 { throw ConnectionError.unsupported }
        try check(response, expected: 200)
        return data
    }

    static func openAIProvider(_ connection: Connection, disconnect: Bool = false) async throws -> OpenAIProvider {
        try await openAI(connection, method: disconnect ? "DELETE" : "GET")
    }

    static func openAISignIn(_ connection: Connection, port: UInt16) async throws -> String {
        struct Authorization: Decodable {
            let url: String
        }

        let body = try JSONEncoder().encode(["port": port])
        let authorization: Authorization = try await openAI(connection, method: "POST", action: "sign-in", body: body)
        return authorization.url
    }

    static func connectOpenAI(_ connection: Connection, callback: OpenAICallback) async throws -> OpenAIProvider {
        let body = try JSONEncoder().encode(callback)
        return try await openAI(connection, method: "POST", action: "callback", body: body)
    }

    private static func openAI<Response: Decodable>(
        _ connection: Connection, method: String, action: String? = nil, body: Data? = nil
    ) async throws -> Response {
        var request = request(connection, path: "v1/providers/openai", action: action)
        request.httpMethod = method
        request.timeoutInterval = 35
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }

        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 400: throw OpenAIError.invalidSignIn
        case 403: throw OpenAIError.denied
        case 404, 405: throw OpenAIError.unsupported
        case 409: throw OpenAIError.conflict
        case 422: throw OpenAIError.noModels
        case 502: throw OpenAIError.providerFailed
        default: try check(response, expected: 200)
        }

        return try JSONDecoder().decode(Response.self, from: data)
    }

    static func providerKey(_ connection: Connection, _ provider: KeyProvider) async throws -> KeyProviderStatus {
        try await providerKey(connection, provider, method: "GET")
    }

    static func saveProviderKey(
        _ connection: Connection, _ provider: KeyProvider, key: String
    ) async throws -> KeyProviderStatus {
        try await providerKey(connection, provider, method: "PUT", body: JSONEncoder().encode(["key": key]))
    }

    static func removeProviderKey(_ connection: Connection, _ provider: KeyProvider) async throws -> KeyProviderStatus {
        try await providerKey(connection, provider, method: "DELETE")
    }

    private static func providerKey(
        _ connection: Connection, _ provider: KeyProvider, method: String, body: Data? = nil
    ) async throws -> KeyProviderStatus {
        var request = request(connection, path: "v1/providers/\(provider.rawValue)")
        request.httpMethod = method
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }

        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 400: throw KeyProviderError.rejected
        case 404, 405: throw KeyProviderError.unsupported
        case 409: throw KeyProviderError.conflict
        case 422: throw KeyProviderError.noModels
        case 502: throw KeyProviderError.providerFailed
        default: try check(response, expected: 200)
        }

        return try JSONDecoder().decode(KeyProviderStatus.self, from: data)
    }

    func settings(change: Data? = nil) async throws -> AgentSettings {
        var request = Self.request(connection, id: id, action: "settings")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let change {
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = change
        }

        let (data, response) = try await Self.session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 400: throw ChatError.invalidSettings
        case 404: throw ChatError.missingChat
        case 409: throw ChatError.modelBusy
        default: try Self.check(response, expected: 200)
        }

        return try JSONDecoder().decode(AgentSettings.self, from: data)
    }

    func routines(_ change: RoutineChange? = nil) async throws -> [Routine] {
        struct List: Decodable { let routines: [Routine] }

        var request = Self.request(connection, id: id, action: "routines")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        try change?.apply(to: &request)

        let (data, response) = try await Self.session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 404: throw RoutineError.missing
        case 409:
            if case .create = change { throw RoutineError.conflict }
            throw RoutineError.changed
        default: try Self.check(response, expected: 200)
        }

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(List.self, from: data).routines
    }

    func generateImage(prompt: String, model: String) async throws -> Data {
        var request = Self.request(connection, id: id, action: "images")
        request.httpMethod = "POST"
        request.timeoutInterval = 135
        request.setValue(UUID().uuidString, forHTTPHeaderField: "Idempotency-Key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "prompt": prompt, "model": model, "confirmCost": true
        ])

        return try await jpeg(request)
    }

    private func jpeg(_ request: URLRequest) async throws -> Data {
        try Task.checkCancellation()
        let (bytes, response) = try await Self.session.bytes(for: request)
        defer { bytes.task.cancel() }
        switch (response as? HTTPURLResponse)?.statusCode {
        case 404: throw ChatError.missingChat
        case 409: throw ChatError.modelUnavailable
        default: try Self.check(response, expected: 200)
        }
        guard response.mimeType == "image/jpeg", response.expectedContentLength <= AttachmentInfo.imageLimit else {
            throw AttachmentError.unsupported
        }

        var data = Data()
        for try await byte in bytes {
            guard data.count < AttachmentInfo.imageLimit else { throw AttachmentError.imageSize }
            data.append(byte)
        }
        try Task.checkCancellation()
        return data
    }

    func customInstructions(change: String? = nil) async throws -> String {
        struct Instructions: Codable {
            let text: String
        }

        var request = Self.request(connection, id: id, action: "custom-instructions")
        if let change {
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(Instructions(text: change))
        }

        let (data, response) = try await Self.session.data(for: request)
        if (response as? HTTPURLResponse)?.statusCode == 404 { throw ChatError.missingChat }
        try Self.check(response, expected: 200)
        return try JSONDecoder().decode(Instructions.self, from: data).text
    }

    static func conversations(_ connection: Connection) async throws -> [Conversation] {
        let (data, response) = try await session.data(for: request(connection))
        try check(response, expected: 200)
        return try decodeConversations(data)
    }

    func delete() async throws -> [Conversation] {
        var request = Self.request(connection, id: id)
        request.httpMethod = "DELETE"

        let (data, response) = try await Self.session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 404: return try await Self.conversations(connection)
        case 409: throw ChatError.responding
        default: try Self.check(response, expected: 200)
        }

        return try Self.decodeConversations(data)
    }

    private static func decodeConversations(_ data: Data) throws -> [Conversation] {
        struct List: Decodable {
            let conversations: [Conversation]
        }

        let chats = try JSONDecoder().decode(List.self, from: data).conversations
        guard !chats.isEmpty, chats.allSatisfy(\.validID) else { throw ChatError.unavailable }

        return chats
    }

    static func create(_ connection: Connection, title: String) async throws -> Conversation {
        var request = request(connection)
        request.httpMethod = "POST"
        request.setValue(UUID().uuidString, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(["title": title])

        return try await summary(for: request, expected: 201)
    }

    func rename(_ title: String) async throws -> Conversation {
        var request = Self.request(connection, id: id)
        request.httpMethod = "PATCH"
        request.httpBody = try JSONEncoder().encode(["title": title])
        let chat = try await Self.summary(for: request, expected: 200)
        guard chat.id == id else { throw ChatError.unavailable }

        return chat
    }

    private static func summary(for request: URLRequest, expected: Int) async throws -> Conversation {
        var request = request
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await session.data(for: request)
        try check(response, expected: expected)
        let chat = try JSONDecoder().decode(Conversation.self, from: data)
        guard chat.validID else { throw ChatError.unavailable }

        return chat
    }

    static func subscribe(_ connection: Connection, installation: String, handle: String?, previewKey: Data? = nil) async throws {
        var request = request(connection, path: "v1/notifications")
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["installation": installation, "handle": handle as Any? ?? NSNull()]
        body["previewKey"] = previewKey?.base64EncodedString()
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (_, response) = try await session.data(for: request)
        try check(response, expected: 204)
    }

    func read(through messageID: String) async throws {
        var request = Self.request(connection, id: id, action: "read")
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["messageId": messageID])

        let (_, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 204)
    }

    func greet() async throws {
        var request = Self.request(connection, id: id, action: "greeting")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["utcOffsetMinutes": TimeZone.current.secondsFromGMT() / 60])

        let (_, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 204)
    }

    func stop() async throws {
        var request = Self.request(connection, id: id, action: "stop")
        request.httpMethod = "POST"

        let (_, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 204)
    }

    func react(_ reaction: String?, to entryID: String, installation: String?) async throws {
        var request = Self.request(connection, id: id, action: "messages")
        request.url?.append(component: entryID)
        request.url?.append(component: "reaction")
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(installation, forHTTPHeaderField: "X-Homeward-Installation")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["reaction": reaction as Any? ?? NSNull()])

        let (_, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 204)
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

    func attachment(entry: String, index: Int, info: AttachmentInfo) async throws -> MessageAttachment {
        guard info.supported, (0..<AttachmentInfo.maxCount).contains(index),
              !entry.isEmpty, entry != ".", entry != ".." else { throw AttachmentError.unsupported }

        var request = Self.request(connection, id: id, action: "messages")
        request.url?.append(component: entry)
        request.url?.append(component: "attachments")
        request.url?.append(component: String(index))
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (bytes, response) = try await Self.session.bytes(for: request)
        defer { bytes.task.cancel() }
        try Self.check(response, expected: 200)
        guard response.mimeType == info.type else { throw AttachmentError.unsupported }

        var data = Data(capacity: info.size)
        for try await byte in bytes {
            guard data.count < info.size else { throw AttachmentError.unreadable }
            data.append(byte)
        }
        try Task.checkCancellation()
        return try await AttachmentProcessor.shared.received(data, info: info)
    }

    func picture(entry: String, link: Int? = nil, info: WebPicture) async throws -> MessageAttachment {
        guard !entry.isEmpty, entry.allSatisfy({ $0.isASCII && $0.isNumber }) else { throw AttachmentError.unsupported }

        var request = Self.request(connection, id: id, action: "messages")
        request.url?.append(component: entry)
        request.url?.append(component: link == nil ? "picture" : "pictures")
        if let link { request.url?.append(component: String(link)) }
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (data, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 200)
        guard response.mimeType == info.type, data.count <= WebPicture.limit else { throw AttachmentError.unsupported }
        return try await AttachmentProcessor.shared.picture(data, info: info)
    }

    func siteIcon(entry: String, host: String) async throws -> CGImage? {
        guard !entry.isEmpty, entry.allSatisfy({ $0.isASCII && $0.isNumber }) else { throw ChatError.unavailable }

        var request = Self.request(connection, id: id, action: "messages")
        request.url?.append(component: entry)
        request.url?.append(component: "icons")
        request.url?.append(component: host)
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (data, response) = try await Self.session.data(for: request)
        if [404, 502].contains((response as? HTTPURLResponse)?.statusCode) { return nil }
        try Self.check(response, expected: 200)
        return try? await AttachmentProcessor.shared.icon(data)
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

    func snapshot() async throws -> Snapshot {
        let (data, response) = try await Self.session.data(for: Self.request(connection, id: id))
        try Self.check(response, expected: 200)
        return try JSONDecoder().decode(Snapshot.self, from: data)
    }

    func listen(nerdMode: Bool, _ receive: @MainActor @Sendable (Snapshot) -> Void) async throws {
        var request = Self.request(connection, id: id, action: "events")
        if nerdMode {
            request.url?.append(queryItems: [
                URLQueryItem(name: "nerd", value: "1"),
                URLQueryItem(name: "tools", value: "paired")
            ])
        }
        request.timeoutInterval = 45
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await Self.session.bytes(for: request)
        defer { bytes.task.cancel() }
        if (response as? HTTPURLResponse)?.statusCode == 404 { throw ChatError.missingChat }
        try Self.check(response, expected: 200)
        guard response.mimeType == "text/event-stream" else { throw ChatError.unavailable }

        let decoder = JSONDecoder()
        var last: Snapshot?

        for try await line in bytes.lines where line.hasPrefix("data:") {
            try Task.checkCancellation()
            var snapshot = try decoder.decode(Snapshot.self, from: Data(line.dropFirst(5).utf8))
            guard snapshot.id == id else { throw ChatError.unavailable }
            snapshot.messages.removeAll { ($0.isChat && $0.state == "streaming") || (!nerdMode && !$0.isAlwaysShown) }
            guard snapshot != last else { continue }

            last = snapshot
            await receive(snapshot)
        }
        throw ChatError.unavailable
    }
}
