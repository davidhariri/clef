import Foundation

struct Snapshot: Decodable, Equatable, Sendable {
    struct Message: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let role: String
        let state: String
        let text: String
    }

    var messages: [Message]
    let status: String
}

enum ChatError: LocalizedError {
    case invalidAddress, unauthorized, unavailable, keychain, tooLong

    var errorDescription: String? {
        switch self {
        case .invalidAddress: "Enter the HTTPS address of your Clef server."
        case .unauthorized: "Check the access token in Connection."
        case .unavailable: "Can’t reach Clef. Check your connection."
        case .keychain: "Couldn’t save the connection in Keychain."
        case .tooLong: "This message is too long. Try a shorter one."
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}

struct ChatAPI: Sendable {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil

        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    let connection: Connection
    let id: String

    private static func request(_ connection: Connection, path: String) -> URLRequest {
        var request = URLRequest(url: connection.server.appending(path: path), timeoutInterval: 15)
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

    static func open(_ connection: Connection) async throws -> Self {
        struct List: Decodable {
            struct Conversation: Decodable { let id: String }
            let conversations: [Conversation]
        }

        let request = request(connection, path: "v1/conversations")
        let (data, response) = try await session.data(for: request)
        try check(response, expected: 200)
        guard let id = try JSONDecoder().decode(List.self, from: data).conversations.first?.id,
              !id.isEmpty, id.allSatisfy(\.isNumber) else { throw ChatError.unavailable }

        return Self(connection: connection, id: id)
    }

    func send(_ text: String, key: UUID) async throws {
        var request = Self.request(connection, path: "v1/conversations/\(id)/messages")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key.uuidString, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(["text": text])
        guard (request.httpBody?.count ?? 0) <= 65_536, text.utf16.count <= 32_000 else {
            throw ChatError.tooLong
        }

        let (_, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 202)
    }

    func listen(_ receive: @MainActor @Sendable (Snapshot) -> Void) async throws {
        var request = Self.request(connection, path: "v1/conversations/\(id)/events")
        request.timeoutInterval = 45
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await Self.session.bytes(for: request)
        defer { bytes.task.cancel() }
        try Self.check(response, expected: 200)
        guard response.mimeType == "text/event-stream" else { throw ChatError.unavailable }

        let decoder = JSONDecoder()
        var last: Snapshot?

        for try await line in bytes.lines where line.hasPrefix("data:") {
            try Task.checkCancellation()
            var snapshot = try decoder.decode(Snapshot.self, from: Data(line.dropFirst(5).utf8))
            snapshot.messages.removeAll { $0.state == "streaming" }
            guard snapshot != last else { continue }

            last = snapshot
            await receive(snapshot)
        }
        throw ChatError.unavailable
    }
}
