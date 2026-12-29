import SwiftUI

struct Demo: Decodable {
    let url: String, owner: String, nora: String, noraId: String, kitchen: String, unshared: String
    let invitation: String, leaving: String, device: String

    static let shared = try! JSONDecoder().decode(Demo.self, from: Data(contentsOf: URL(filePath: "/tmp/demo.json")))
}

let screen = ProcessInfo.processInfo.environment["LOOK"] ?? "rail"

@main
struct LookApp: App {
    init() {
        #if os(iOS)
        NavigationTitles.style()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Look().homewardStyle()
                #if os(macOS)
                .buttonBorderShape(.capsule)
                .background(LookWindow())
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 980, height: 680)
        #endif
    }
}

#if os(macOS)
struct LookWindow: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            view.window?.setFrameOrigin(CGPoint(x: 40, y: 60))
            NSApp.activate()
        }
        return view
    }
    func updateNSView(_ view: NSView, context: Context) {}
}
#endif

struct Look: View {
    @State private var server: Server
    @State private var chat: ChatSession
    @State private var editor = AgentEditor()
    @State private var sheet = true
    private let connection: Connection
    private let demo = Demo.shared

    init() {
        let member = ["member", "membersettings"].contains(screen)
        let connection = try! Connection(address: Demo.shared.url, token: member ? Demo.shared.nora : Demo.shared.owner)
        let server = Server(connection: connection)
        self.connection = connection
        _server = State(initialValue: server)
        _chat = State(initialValue: ChatSession(server: server, connection: connection))
        if screen == "window" { ReplyNotifications.shared.target = Demo.shared.kitchen }
    }

    var body: some View {
        content
            .task {
                if screen == "window" { return }
                do {
                    try await server.refresh()
                    try await server.refreshPeople()
                } catch { print("LOOK FAILED", error) }
                if ["chat", "mention", "reply"].contains(screen) {
                    chat.select(demo.kitchen)
                    async let follow: Void = chat.follow(.init(agent: demo.kitchen, active: true, nerdMode: false, retries: 0))
                    try? await Task.sleep(for: .seconds(2))
                    if screen == "mention" {
                        chat.draft.edit("@", replacing: NSRange(location: 0, length: 0))
                        chat.draft.move(to: NSRange(location: 1, length: 0), composing: false)
                    }
                    await follow
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        switch screen {
        case "window": RootView(server: server)
        case "chat", "mention": NavigationStack { ChatView(chat: chat, openSettings: {}, openAgentSettings: { _ in }) }
        case "unshared": agent(demo.unshared, "Pantry")
        case "shared", "member": agent(demo.kitchen, "Kitchen")
        case "share":
            ShareAgent(server: server, api: ChatAPI(connection: connection, id: demo.unshared), agentName: "Pantry", others: ["Nora", "Theo"]) {}
        case "join":
            JoinView(code: ServerCode(server: connection.server, code: demo.invitation), joined: { _ in })
        case "signin":
            JoinView(code: ServerCode(server: connection.server, code: demo.device), current: connection, joined: { _ in })
        case "connect": NavigationStack { ConnectionView(connected: { _ in }) }
        case "person": NavigationStack { PersonDetails(server: server, connection: connection, id: demo.noraId) }
        #if os(iOS)
        case "rail":
            NavigationStack {
                AgentList(server: server, editor: editor, selection: .constant(nil), open: "1", lastMessageID: nil, compact: true, created: { _ in })
                    .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Settings", systemImage: "gearshape") {} } }
            }
        case "settings", "membersettings": SettingsView(server: server)
        case "people": NavigationStack { PeopleSettings(server: server, connection: connection) }
        case "devices": NavigationStack { DeviceSettings(server: server, connection: connection) }
        case "invite": InvitationView(connection: connection, person: Person(id: demo.noraId, name: "Ana"))
        case "adddevice": InvitationView(connection: connection, person: nil, me: server.people?.me)
        #else
        case "people":
            SettingsForm {
                PeopleSection(server: server, connection: connection)
                DevicesSection(server: server, connection: connection)
            }
            .frame(width: 560, height: 560)
        case "adddevice": PhonePairing(server: server, connection: connection)
        #endif
        default: Text(verbatim: screen)
        }
    }

    private func agent(_ id: String, _ name: String) -> some View {
        AgentSettingsView(server: server, api: ChatAPI(connection: connection, id: id), agentName: name) { _ in }
            .id(server.agents.count)
    }
}
