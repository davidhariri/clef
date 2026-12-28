import Foundation
import Observation

@MainActor @Observable
final class ShareDraft {
    enum State {
        case loading, ready, sending
        case failed(String)
    }

    private struct Attempt: Equatable {
        let agent: String
        let text: String
    }

    private(set) var state = State.loading
    private(set) var content = SharedContent()
    private(set) var agents: [Conversation] = []
    var selection: String?
    var note = ""
    var sendError: String?
    private let items: [NSExtensionItem]
    private let suggested: String?
    private let access = ShareAccess.saved()
    private var attempt: Attempt?
    private var key = UUID()

    init(items: [NSExtensionItem], suggested: String?) {
        self.items = items
        self.suggested = suggested
    }

    var connected: Bool { access != nil }
    var sending: Bool { if case .sending = state { true } else { false } }
    var canSend: Bool { if case .ready = state { selection != nil } else { false } }

    func load() async {
        guard let access else { return }

        state = .loading
        do {
            if content.isEmpty { content = try await SharedContent.load(items) }
            agents = try await ChatAPI.conversations(access.connection).sorted { ($0.activity ?? 0) > ($1.activity ?? 0) }
            selection = agents.first { suggested == nil || $0.id == suggested }?.id
            state = .ready
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    func send() async -> Bool {
        guard canSend, let access, let agent = agents.first(where: { $0.id == selection }) else { return false }

        state = .sending
        defer { state = .ready }
        do {
            let next = Attempt(agent: agent.id, text: content.message(adding: note))
            if next != attempt { key = UUID() }
            attempt = next

            let input = try ChatAPI.MessageInput(text: next.text, replyTo: nil, files: content.files)
            try await ChatAPI(connection: access.connection, id: agent.id)
                .send(input, key: key, installation: access.installation)
            await AgentSuggestion.donate(agent)
            return true
        } catch {
            sendError = (error as? ChatError ?? .unavailable).localizedDescription
            return false
        }
    }
}
