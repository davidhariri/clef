import Foundation
import Observation

@MainActor @Observable
final class Server {
    private(set) var connection: Connection? {
        didSet { checkLocation() }
    }
    private(set) var runsHere = false
    private(set) var agents: [Conversation] = [] {
        didSet { showUnread() }
    }
    private(set) var people: PeopleOverview?
    private(set) var searchOffer: ConnectionOffer?
    private var connections: [String?: [AgentConnection]] = [:]
    private(set) var paused = Connection.paused {
        didSet {
            UserDefaults.standard.set(paused, forKey: Connection.pauseKey)
            showUnread()
        }
    }
    private(set) var reconnecting = false
    private(set) var reachable = false
    private(set) var error: ChatError?
    private(set) var saving = false
    private(set) var retries = 0
    private var loadID: UUID?
    private var reached = false
    private var savingPins: [String]?
    @ObservationIgnored private let chats = NSHashTable<ChatSession>.weakObjects()

    init(connection: Connection? = .saved()) {
        self.connection = connection
        checkLocation()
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

    var pinnedAgents: [Conversation] {
        agents.filter { $0.pinned != nil }.sorted { ($0.pinned ?? 0) < ($1.pinned ?? 0) }
    }

    var recentAgents: [Conversation] {
        agents.filter { $0.pinned == nil && !$0.isShared }
    }

    var sharedAgents: [Conversation] {
        agents.filter { $0.pinned == nil && $0.isShared }
    }

    var isMine: Bool { people?.isMine ?? true }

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
            clear()
        }

        error = nil
        connection = next
        paused = false
    }

    func move(to next: Connection) {
        #if os(macOS)
        let leaving = LocalServer.manages(connection) && !LocalServer.manages(next)
        connect(next)
        if leaving { Task { await LocalServer.stop() } }
        #else
        connect(next)
        #endif
    }

    func leave() async throws {
        guard let connection, let people else { return }

        try await ChatAPI.removePerson(connection, id: people.you)
        guard connection == self.connection else { return }
        stopDeliveries()
        ReplyNotifications.shared.disconnect(connection)
        connection.forget()
        clear()
        error = nil
        self.connection = nil
    }

    private func clear() {
        agents = []
        people = nil
        connections = [:]
        searchOffer = nil
        loadID = nil
        savingPins = nil
        reached = false
        reachable = false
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
        var sorted = agents.sorted { ($0.activity ?? 0) > ($1.activity ?? 0) }
        let reading = Set(chats.allObjects.filter(\.reading).compactMap(\.agentID))
        for index in sorted.indices where reading.contains(sorted[index].id) { sorted[index].unread = 0 }
        if let savingPins { sorted = Self.pin(savingPins, in: sorted) }

        if sorted != self.agents {
            self.agents = sorted
        } else {
            showUnread()
        }
    }

    func markRead(_ id: String) {
        guard let index = agents.firstIndex(where: { $0.id == id }), agents[index].unread ?? 0 > 0 else { return }
        agents[index].unread = 0
    }

    private func checkLocation() {
        #if os(macOS)
        runsHere = LocalServer.manages(connection)
        #endif
    }

    private func showUnread() {
        let count = paused ? 0 : agents.reduce(0) { $0 + ($1.unread ?? 0) }
        ReplyNotifications.shared.showBadge(count)
    }

    func update(_ id: String, tint: AgentColor?, shape: AgentShape?) {
        guard let index = agents.firstIndex(where: { $0.id == id }),
              agents[index].tint != tint || agents[index].shape != shape else { return }
        agents[index].tint = tint
        agents[index].shape = shape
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

    func refreshPeople() async throws {
        guard let connection else { return }

        let people = try await ChatAPI.people(connection)
        guard connection == self.connection else { return }
        receive(people)
    }

    func receive(_ people: PeopleOverview) {
        if people != self.people { self.people = people }
    }

    func connections(of agent: String?) -> [AgentConnection]? {
        connections[agent]
    }

    func connection(at url: URL, for agent: String?) -> AgentConnection? {
        connections[owner(of: url, for: agent)]?.first { $0.url == url }
    }

    func loadConnections(of agent: String?) async throws {
        guard let connection else { return }

        let list = try await ChatAPI.connections(connection, agent: agent)
        guard connection == self.connection else { return }
        if list.connections != connections[agent] { connections[agent] = list.connections }
        if list.search != searchOffer { searchOffer = list.search }
    }

    func refreshConnections(of agent: String?) async {
        try? await loadConnections(of: agent)
    }

    func refreshConnection(at url: URL, for agent: String?) async {
        if searchOffer == nil { await refreshConnections(of: agent) }
        await refreshConnections(of: owner(of: url, for: agent))
    }

    private func owner(of url: URL, for agent: String?) -> String? {
        url == searchOffer?.url ? nil : agent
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

    func pin(_ ids: [String]) async throws {
        guard let connection, !readOnly else { return }

        var saved = pinnedAgents.map(\.id)
        let saving = savingPins != nil
        savingPins = ids
        agents = Self.pin(ids, in: agents)
        guard !saving else { return }

        do {
            while let next = savingPins, next != saved {
                try await ChatAPI.pin(connection, ids: next)
                guard connection == self.connection else { return }
                saved = next
            }
            savingPins = nil
            loadID = nil
        } catch {
            guard connection == self.connection else { return }
            savingPins = nil
            agents = Self.pin(saved, in: agents)
            throw error
        }
    }

    private static func pin(_ ids: [String], in agents: [Conversation]) -> [Conversation] {
        agents.map { agent in
            var agent = agent
            agent.pinned = ids.firstIndex(of: agent.id)
            return agent
        }
    }

    func delete(_ id: String) async throws {
        try await save { connection in
            receive(try await ChatAPI(connection: connection, id: id).delete())
            #if os(iOS)
            AgentSuggestion.remove(id)
            #endif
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
        #if os(iOS)
        ShareAccess.remove()
        #endif
    }
}
