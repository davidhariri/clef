import Foundation

struct LocalModel: Decodable, Identifiable, Sendable {
    enum State: String, Decodable, Sendable {
        case available, installing, installed, failed
    }

    let id: String
    let name: String
    let size: Int64
    let minimumMemory: Int64
    let fits: Bool
    let recommended: Bool
    let state: State
    let downloaded: Int64?
    let message: String?

    var downloadSize: String { size.formatted(.byteCount(style: .file)) }
    var neededMemory: String { minimumMemory.formatted(.byteCount(style: .memory)) }
    var progress: Double { size > 0 ? Double(downloaded ?? 0) / Double(size) : 0 }
    var progressText: String { "\((downloaded ?? 0).formatted(.byteCount(style: .file))) of \(downloadSize)" }
}

struct LocalModelList: Decodable, Sendable {
    let available: Bool
    let memory: Int64
    let models: [LocalModel]

    var memorySize: String { memory.formatted(.byteCount(style: .memory)) }
    var recommended: LocalModel? { models.first(where: \.recommended) }
}

extension ChatAPI {
    static func localModels(_ connection: Connection) async throws -> LocalModelList {
        let request = request(connection, path: "v1/local-models")
        let (data, response) = try await session.data(for: request)
        try check(response, expected: 200)
        return try JSONDecoder().decode(LocalModelList.self, from: data)
    }

    static func installLocalModel(_ connection: Connection, id: String) async throws {
        try await changeLocalModel(connection, id: id, method: "PUT")
    }

    static func removeLocalModel(_ connection: Connection, id: String) async throws {
        try await changeLocalModel(connection, id: id, method: "DELETE")
    }

    private static func changeLocalModel(_ connection: Connection, id: String, method: String) async throws {
        var request = request(connection, path: "v1/local-models", id: id)
        request.httpMethod = method
        let (_, response) = try await session.data(for: request)
        try check(response, expected: 204)
    }
}
