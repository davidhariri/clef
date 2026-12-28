import Foundation
import Observation

@MainActor @Observable
final class Server {
    private(set) var connection: Connection?
    private(set) var agents: [Conversation] = []
    private(set) var connections: [AgentConnection]?
    private(set) var paused = Connection.paused {
        didSet { UserDefaults.standard.set(paused, forKey: Connection.pauseKey) }
    }
    private(set) var reconnecting = false
    private(set) var reachable = false
    private(set) var error: ChatError?
    private(set) var saving = false
    private(set) var retries = 0
    private var loadID: UUID?
    private var reached = false
    @ObservationIgnored private let chats = NSHashTable<ChatSession>.weakObjects()

    init(connection: Connection? = .saved()) {
        self.connection = connection
    }

    var readOnly: Bool { paused || unreachable }
    var unreachable: Bool { !paused && error == .unavailable }
    var loading: Bool { loadID != nil && agents.isEmpty }

    var status: String {
        if reconnecting { return "Reconnecting…" }
        if paused { return "Disconnected" }
        if error == .unauthorized { return "Access denied" }
        if error != nil { return "Retrying…" }
        if reachable { return "Connected" }
        return reached ? "Reconnecting…" : "Connecting…"
    }

    func agent(_ id: String?) -> Conversation? {
        agents.first { $0.id == id }
    }

    func add(_ chat: ChatSession) {
        chats.add(chat)
    }

    func connect(_ next: Connection) {
        if let connection, next != connection {
            stopDeliveries()
            if !paused { ReplyNotifications.shared.disconnect(connection) }
            agents = []
            connections = nil
            loadID = nil
            reached = false
            reachable = false
        }

        error = nil
        connection = next
        paused = false
    }

    func disconnect() {
        guard let connection, !paused else { return }

        error = nil
        reachable = false
        paused = true
        stopDeliveries()
        ReplyNotifications.shared.disconnect(connection)
    }

    func reconnect() {
        guard let connection, paused, !reconnecting else { return }

        error = nil
        reconnecting = true
        Task {
            defer { reconnecting = false }

            do {
                let agents = try await ChatAPI.conversations(connection)
                guard connection == self.connection else { return }
                receive(agents)
                paused = false
            } catch {
                self.error = error as? ChatError ?? .unavailable
            }
        }
    }

    func retry() {
        retries += 1
    }

    func report(_ error: ChatError?, reachable: Bool) {
        if let error, error != self.error {
            Log.connection.error("Connection failed: \(error.localizedDescription, privacy: .public)")
        } else if reachable, !self.reachable {
            Log.connection.notice("Connected")
        }
        self.error = error
        self.reachable = reachable
        if reachable { reached = true }
    }

    func receive(_ agents: [Conversation]) {
        let sorted = agents.sorted { ($0.activity ?? 0) > ($1.activity ?? 0) }
        if sorted != self.agents { self.agents = sorted }
    }

    func update(_ id: String, tint: ChatTint?) {
        guard let index = agents.firstIndex(where: { $0.id == id }), agents[index].tint != tint else { return }
        agents[index].tint = tint
    }

    func update(_ id: String, title: String) {
        guard let index = agents.firstIndex(where: { $0.id == id }), agents[index].title != title else { return }
        agents[index].title = title
    }

    func refresh() async throws {
        guard let connection, !saving else { return }

        let id = UUID()
        loadID = id
        defer { if loadID == id { loadID = nil } }

        let agents = try await ChatAPI.conversations(connection)
        guard !Task.isCancelled, loadID == id else { return }
        receive(agents)
    }

    func loadConnections() async throws {
        guard let connection else { return }

        let connections = try await ChatAPI.connections(connection)
        guard connection == self.connection, connections != self.connections else { return }
        self.connections = connections
    }

    func refreshConnections() async {
        try? await loadConnections()
    }

    func create(_ title: String) async throws -> Conversation? {
        try await save { connection in
            let agent = try await ChatAPI.create(connection, title: title)
            agents.insert(agent, at: 0)
            return agent
        }
    }

    func rename(_ id: String, to title: String) async throws {
        try await save { connection in
            let agent = try await ChatAPI(connection: connection, id: id).rename(title)
            guard let index = agents.firstIndex(where: { $0.id == id }) else { return }
            agents[index] = agent
        }
    }

    func delete(_ id: String) async throws {
        try await save { connection in
            receive(try await ChatAPI(connection: connection, id: id).delete())
        }
    }

    @discardableResult
    private func save<Result>(_ change: (Connection) async throws -> Result) async throws -> Result? {
        guard let connection, !saving else { return nil }

        loadID = nil
        saving = true
        defer { saving = false }
        return try await change(connection)
    }

    private func stopDeliveries() {
        for chat in chats.allObjects { chat.disconnect() }
    }
}
