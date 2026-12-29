import Foundation

@main
struct SetupProbe {
    @MainActor static func main() async throws {
        let json = #"{"server":"http://127.0.0.1:8787","token":"\#(String(repeating: "t", count: 40))"}"#
        let connection = try JSONDecoder().decode(Connection.self, from: Data(json.utf8))
        let address = try String(contentsOfFile: "/tmp/mcp-url", encoding: .utf8)
        let url = URL(string: address)!
        let server = Server(connection: connection)
        let first = try await ChatAPI.conversations(connection)[0].id
        let second = try await server.create("Two")!.id

        let api = ChatAPI(connection: connection, id: first)
        let saved = try await api.settings()
        precondition(saved.internet == false)
        var draft = saved
        draft.internet = true
        let body = try draft.changes(from: saved)
        precondition(String(decoding: body, as: UTF8.self) == #"{"internet":true}"#)
        let changed = try await api.settings(change: body)
        precondition(changed.internet == true)
        let otherSettings = try await ChatAPI(connection: connection, id: second).settings()
        precondition(otherSettings.internet == false)
        print("settings ok")

        let added = try await api.secrets(change: .add(collection: "Mail", name: "Token", value: "made up"))
        precondition(added.count == 1)
        let others = try await ChatAPI(connection: connection, id: second).secrets()
        precondition(others.isEmpty)
        let replaced = try await api.secrets(change: .replace(added[0].id, value: "again"))
        precondition(replaced.count == 1)
        let left = try await api.secrets(change: .delete(replaced[0].id))
        precondition(left.isEmpty)
        print("secrets ok")

        try await server.loadConnections(of: first)
        precondition(server.connections(of: first)?.isEmpty == true && server.searchOffer != nil)
        let service = try await ChatAPI.changeConnection(connection, .add(name: "Tasks", url: address, owner: first, agent: first))!
        await server.refreshConnection(at: url, for: first)
        await server.refreshConnections(of: second)
        await server.refreshConnections(of: nil)
        precondition(server.connection(at: url, for: first)?.id == service.id)
        precondition(server.connection(at: url, for: second) == nil && server.connections(of: nil)?.isEmpty == true)
        try await ChatAPI.changeConnection(connection, .rename(service.id, "Work"))
        try await server.loadConnections(of: first)
        precondition(server.connections(of: first)?.first?.name == "Work")
        try await ChatAPI.changeConnection(connection, .remove(service.id))
        try await server.loadConnections(of: first)
        precondition(server.connections(of: first)?.isEmpty == true)
        print("PROBE PASSED")
    }
}
