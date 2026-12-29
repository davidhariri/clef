import SwiftUI

@MainActor
final class DeviceLink {
    static let shared = DeviceLink()
    private static let sharingKey = "sharesAppleData"
    private var connection: Connection?
    private var task: Task<Void, Never>?

    func follow(_ connection: Connection?) {
        guard connection != self.connection else { return }

        self.connection = connection
        restart()
    }

    func startSharing() {
        guard !UserDefaults.standard.bool(forKey: Self.sharingKey) else { return }

        UserDefaults.standard.set(true, forKey: Self.sharingKey)
        restart()
    }

    private func restart() {
        task?.cancel()
        task = nil
        guard let connection, UserDefaults.standard.bool(forKey: Self.sharingKey) else { return }

        task = Task {
            while !Task.isCancelled {
                try? await ChatAPI.answerQuestions(connection)
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }
}

extension ChatAPI {
    @MainActor
    static func answerQuestions(_ connection: Connection) async throws {
        var request = deviceRequest(connection, "events")
        request.timeoutInterval = 45
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        try check(response, expected: 200)
        guard response.mimeType == "text/event-stream" else { throw ChatError.unavailable }

        for try await line in bytes.lines where line.hasPrefix("data:") {
            guard let question = try? JSONDecoder().decode(DeviceQuestion.self, from: Data(line.dropFirst(5).utf8)) else {
                continue
            }
            Task { try? await answer(question, connection) }
        }
    }

    @MainActor
    private static func answer(_ question: DeviceQuestion, _ connection: Connection) async throws {
        var request = deviceRequest(connection, "requests/\(question.id.uuidString.lowercased())")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = await AppleDataReader.shared.answer(question)

        let (_, response) = try await session.data(for: request)
        try check(response, expected: 204)
    }

    @MainActor
    func appleData(change: Set<AppleData>? = nil) async throws -> Set<AppleData> {
        struct Access: Codable {
            var name: String?
            var kind: String?
            let capabilities: [String]
        }

        var request = Self.deviceRequest(connection, "agents/\(id)")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let change {
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(Access(
                name: DeviceIdentity.name, kind: DeviceIdentity.kind, capabilities: change.map(\.rawValue).sorted()
            ))
        }

        let (data, response) = try await Self.session.data(for: request)
        try Self.check(response, expected: 200)
        let access = try JSONDecoder().decode(Access.self, from: data)
        return Set(access.capabilities.compactMap(AppleData.init))
    }

    @MainActor
    private static func deviceRequest(_ connection: Connection, _ path: String) -> URLRequest {
        let installation = ReplyNotifications.shared.installation.lowercased()
        return request(connection, path: "v1/devices/\(installation)/\(path)")
    }
}

@MainActor
enum DeviceIdentity {
    static var name: String {
        #if os(macOS)
        Host.current().localizedName ?? kind
        #else
        UIDevice.current.name
        #endif
    }

    static var kind: String {
        #if os(macOS)
        "Mac"
        #else
        UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        #endif
    }
}
