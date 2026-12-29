import SwiftUI

@MainActor @Observable
final class ChatSession {
    struct Stream: Equatable {
        let agent: String?
        let active: Bool
        let nerdMode: Bool
        let retries: Int
    }

    struct BackgroundWork {
        enum Stop { case ready, stopping, failed }

        let id = UUID()
        var status: String
        var stop = Stop.ready

        var label: String? {
            switch stop {
            case .ready: status
            case .stopping: "Stopping…"
            case .failed: "Stop unconfirmed"
            }
        }
    }

    let server: Server
    let connection: Connection
    private(set) var agentID: String?
    private(set) var draft = MessageDraft()
    private(set) var messages: [Snapshot.Message] = []
    private(set) var api: ChatAPI?
    private(set) var responding = false
    private(set) var group: GroupMembers?
    private(set) var openingReply: String?
    private(set) var historyCount = 0
    private var backgroundWork: BackgroundWork?
    var motion = ComposerMotion()
    var highlighted: String?
    var activityDetail: ActivityDetail?
    var links: MessageLinks?
    #if os(iOS)
    var page: URL?
    #endif
    @ObservationIgnored var reduceMotion = false
    @ObservationIgnored var reading = false {
        didSet { if reading { markRead() } }
    }
    @ObservationIgnored private var readMessage: String?
    @ObservationIgnored private var drafts: [String: MessageDraft] = [:]
    @ObservationIgnored private var recent = RecentChats()

    init(server: Server, connection: Connection) {
        self.server = server
        self.connection = connection
        server.add(self)
    }

    var agent: Conversation? { server.agent(agentID) }
    var agentName: String { agent?.name ?? "Homeward" }
    var tint: AgentColor { agent?.tint ?? .teal }
    var isShared: Bool { agent?.isShared == true }
    var others: [Person] { isShared ? group?.others ?? [] : [] }
    var subtitle: String? { status ?? (others.isEmpty ? nil : group?.members) }
    var status: String? { server.unreachable ? "Can’t reach server" : activeWork?.label }
    var activeWork: BackgroundWork? { api == nil ? nil : backgroundWork }

    var lastMessageID: String? {
        if messages.count == 1, messages.first?.text == agent?.lastMessage { return nil }
        return messages.last(where: \.isChat)?.id
    }

    var openQuestion: String? {
        draft.pending.isEmpty ? messages.last { $0.isIncoming }?.id : nil
    }

    var mentionChoices: [MentionChoice] {
        guard isShared else {
            return server.agents.filter { $0.id != agentID && !$0.isShared }.map { MentionChoice($0) }
        }
        guard let agent else { return [] }
        return [MentionChoice(agent, answersHere: true)] + others.map(MentionChoice.init)
    }

    func select(_ id: String, created: Bool = false) {
        guard !server.paused, id != agentID else { return }

        if let agentID {
            if !draft.isEmpty { drafts[agentID] = draft }
            recent.remember(messages, in: agentID)
        }
        open(id, created: created)
    }

    func agentsChanged() {
        let ids = Set(server.agents.map(\.id))
        guard !ids.isEmpty else { return }

        if !drafts.isEmpty { drafts = drafts.filter { ids.contains($0.key) } }
        recent.keep(ids)
        if let agentID, !ids.contains(agentID), let replacement = server.agents.first { open(replacement.id) }
    }

    func disconnect() {
        api = nil
        draft.disconnect()
        for other in drafts.values { other.disconnect() }
    }

    func hideDiagnostics() {
        activityDetail = nil
        messages.removeAll { !$0.isAlwaysShown }
        recent.hideDiagnostics()
    }

    func stopAll(_ id: UUID) {
        guard let api, backgroundWork?.id == id, backgroundWork?.stop != .stopping else { return }

        backgroundWork?.stop = .stopping
        Task {
            do {
                try await api.stop()
                if backgroundWork?.id == id { backgroundWork?.stop = .ready }
            } catch {
                if backgroundWork?.id == id { backgroundWork?.stop = .failed }
            }
        }
    }

    func follow(_ stream: Stream) async {
        api = nil
        guard stream.active else { return }

        server.report(server.unreachable ? .unavailable : nil, reachable: false)
        var lost = ContinuousClock.now
        var missing = agentID == nil
        var delay = 1

        while !Task.isCancelled, !server.paused {
            do {
                guard let id = agentID, !missing else {
                    try await chooseAgent()
                    return
                }

                let client = ChatAPI(connection: connection, id: id)
                try await client.listen(nerdMode: stream.nerdMode) { snapshot in
                    guard !Task.isCancelled, !server.paused, agentID == id,
                          Preferences.shared.nerdMode == stream.nerdMode else { return }

                    delay = 1
                    lost = .now
                    receive(snapshot, from: client)
                }
            } catch ChatError.missingChat {
                guard !Task.isCancelled, !server.paused else { return }
                api = nil
                missing = true
            } catch {
                guard !Task.isCancelled, !server.paused else { return }

                api = nil
                missing = agentID == nil
                let failure = error as? ChatError ?? .unavailable
                let brief = failure == .unavailable && !server.unreachable && lost.duration(to: .now) < .seconds(3)
                server.report(brief ? nil : failure, reachable: false)
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }

    private func chooseAgent() async throws {
        let previous = agentID
        let agents = try await ChatAPI.conversations(connection)
        guard !Task.isCancelled, !server.paused else { return }

        server.receive(agents)
        agentsChanged()
        if agentID == nil, let first = agents.first { open(first.id) }
        if agentID == previous { throw ChatError.unavailable }
    }

    private func markRead() {
        guard reading, let api,
              let latest = messages.last(where: { $0.isChat && Int($0.id) != nil })?.id, latest != readMessage else { return }

        #if os(iOS)
        if readMessage != nil, let agent { Task { await AgentSuggestion.donate(agent) } }
        #endif
        readMessage = latest
        server.markRead(api.id)
        Task { try? await api.read(through: latest) }
    }

    private func open(_ id: String, created: Bool = false) {
        activityDetail = nil
        links = nil
        highlighted = nil
        draft = drafts.removeValue(forKey: id) ?? MessageDraft(previews: draft.attachments.previews)
        draft.focusOnOpen = created
        api = nil
        messages = recent.messages(in: id)
        historyCount = max(0, messages.count - 3)
        openingReply = nil
        responding = false
        group = nil
        backgroundWork = nil
        agentID = id
    }

    private func updateBackgroundWork(_ status: String?) {
        guard let status else {
            backgroundWork = nil
            return
        }

        if activeWork == nil {
            backgroundWork = BackgroundWork(status: status)
        } else if backgroundWork?.status != status {
            backgroundWork?.status = status
            if backgroundWork?.stop == .failed { backgroundWork?.stop = .ready }
        }
    }

    private func receive(_ snapshot: Snapshot, from client: ChatAPI) {
        server.update(client.id, tint: snapshot.tint, shape: snapshot.shape)
        updateBackgroundWork(snapshot.backgroundStatus)

        let still = reduceMotion || api == nil && draft.pending.isEmpty
        if api == nil, snapshot.canGreet == true, snapshot.messages.isEmpty, snapshot.status == "idle", draft.pending.isEmpty {
            Task { try? await client.greet() }
        }

        let arriving = !reduceMotion && responding && messages.last(where: \.isIncoming)?.isFinalReply != true
        let last = snapshot.messages.last(where: \.isIncoming)
        let opening = arriving && last?.isFinalReply == true ? last?.id : nil
        withAnimation(still ? nil : .messageMovement) {
            if messages.isEmpty { historyCount = max(0, snapshot.messages.count - 3) }
            if api == nil {
                api = client
                readMessage = nil
                server.report(nil, reachable: true)
            }
            if let title = snapshot.title { server.update(client.id, title: title) }

            if let opening { openingReply = opening }
            messages = snapshot.messages
            group = snapshot.group
            draft.reconcile(snapshot.messages)
            responding = snapshot.status == "responding"
        } completion: { [self] in
            if let opening, openingReply == opening { openingReply = nil }
        }
        markRead()
    }
}
