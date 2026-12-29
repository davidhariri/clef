import Foundation

extension ChatAPI {
    static func people(_ connection: Connection) async throws -> PeopleOverview {
        try await people(request(connection, path: "v1/people"))
    }

    static func addPerson(_ connection: Connection, name: String) async throws {
        try await change(request(connection, path: "v1/people"), "POST", ["name": name])
    }

    static func renamePerson(_ connection: Connection, id: String, name: String) async throws -> PeopleOverview {
        try await people(request(connection, path: "v1/people", id: id), "PATCH", ["name": name])
    }

    static func removePerson(_ connection: Connection, id: String) async throws {
        try await change(request(connection, path: "v1/people", id: id), "DELETE")
    }

    static func invite(_ connection: Connection, id: String) async throws -> PersonCode {
        try await people(request(connection, path: "v1/people", id: id, action: "invitation"), "POST")
    }

    static func devices(_ connection: Connection, of person: String) async throws -> [PersonDevice] {
        struct List: Decodable { let devices: [PersonDevice] }

        let list: List = try await people(request(connection, path: "v1/people", id: person, action: "devices"))
        return list.devices
    }

    static func deviceCode(_ connection: Connection, for person: String) async throws -> PersonCode {
        try await people(request(connection, path: "v1/people", id: person, action: "devices"), "POST")
    }

    static func removeDevice(_ connection: Connection, _ device: String, of person: String) async throws {
        var request = request(connection, path: "v1/people", id: person, action: "devices")
        request.url?.append(component: device)
        try await change(request, "DELETE")
    }

    static func invitation(_ code: ServerCode) async throws -> InvitationDetails {
        try await people(joinRequest(code), "POST", ["code": code.code])
    }

    static func join(_ code: ServerCode, device: String) async throws -> Connection {
        struct Joined: Decodable { let token: String }

        let joined: Joined = try await people(joinRequest(code), "POST", ["code": code.code, "device": device])
        return try Connection(address: code.server.absoluteString, token: joined.token)
    }

    private static func joinRequest(_ code: ServerCode) -> URLRequest {
        URLRequest(url: code.server.appending(path: "v1/join"), timeoutInterval: 15)
    }

    private static func people<Response: Decodable>(
        _ request: URLRequest, _ method: String = "GET", _ body: [String: String]? = nil
    ) async throws -> Response {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try await decoder.decode(Response.self, from: change(request, method, body))
    }

    @discardableResult
    private static func change(_ request: URLRequest, _ method: String, _ body: [String: String]? = nil) async throws -> Data {
        struct Failure: Decodable { let error: PeopleError }

        var request = request
        request.httpMethod = method
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }

        let (data, response) = try await session.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw ChatError.unavailable }
        if (200..<300).contains(status) { return data }
        if let failure = try? JSONDecoder().decode(Failure.self, from: data) { throw failure.error }
        if status == 404 || status == 405 { throw PeopleError.unsupported }
        try check(response, expected: 200)
        return data
    }
}
