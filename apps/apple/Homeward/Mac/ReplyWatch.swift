#if os(macOS)
import Foundation
import UserNotifications

@MainActor
final class ReplyWatch {
    private let server: Server
    private var connection: Connection?
    private var activity: [String: Double] = [:]

    init(server: Server) {
        self.server = server
    }

    func start() {
        Task {
            while true {
                await check()
                let busy = server.agents.contains { $0.status == "responding" }
                try? await Task.sleep(for: .seconds(busy ? 3 : 10), tolerance: .seconds(1))
            }
        }
    }

    private func check() async {
        guard let connection = server.connection, !server.paused else {
            activity = [:]
            return
        }
        guard (try? await server.refresh()) != nil, connection == server.connection else { return }

        if connection != self.connection {
            self.connection = connection
            activity = [:]
        }

        let settled = server.agents.filter { $0.status != "responding" }
        let changed = settled.filter { agent in activity[agent.id].map { $0 < agent.activity ?? 0 } ?? false }
        for agent in changed where agent.alerts != false { await announce(agent, after: activity[agent.id] ?? 0) }
        for agent in settled { activity[agent.id] = agent.activity ?? 0 }
        for agent in server.agents where activity[agent.id] == nil { activity[agent.id] = agent.activity ?? 0 }
    }

    private func announce(_ agent: Conversation, after previous: Double) async {
        let center = UNUserNotificationCenter.current()
        guard let connection, await center.notificationSettings().authorizationStatus == .authorized,
              let snapshot = try? await ChatAPI(connection: connection, id: agent.id).snapshot(),
              let reply = snapshot.messages.last(where: \.isChat), reply.isFinalReply || reply.from != nil, reply.state == "complete",
              let entry = Double(reply.id), entry > previous else { return }

        let content = UNMutableNotificationContent()
        content.title = agent.name
        let text = reply.text.isEmpty ? "Sent a picture" : String(AttributedString.reply(reply.text).characters)
        content.body = reply.from.map { "\($0.name): \(text)" } ?? text
        content.sound = .default
        content.threadIdentifier = agent.id
        content.userInfo = ["conversationId": agent.id]
        try? await center.add(UNNotificationRequest(identifier: "\(agent.id):\(reply.id)", content: content, trigger: nil))
    }
}
#endif
