import SwiftUI

struct Demo: Decodable {
    let url: String, owner: String, nora: String, noraId: String, kitchen: String, unshared: String
    let invitation: String, leaving: String, device: String

    static let shared = try! JSONDecoder().decode(Demo.self, from: Data(contentsOf: URL(filePath: "/tmp/demo.json")))
}

@MainActor var screen = ProcessInfo.processInfo.environment["LOOK"] ?? "rail"

@main
struct LookApp: App {
    init() {
        #if os(iOS)
        NavigationTitles.style()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            #if os(iOS)
            Album()
            #else
            Look().homewardStyle()
                .buttonBorderShape(.capsule)
                .background(LookWindow())
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 980, height: 680)
        #endif
    }
}

#if os(iOS)
struct Album: View {
    @State private var name = ""

    var body: some View {
        ZStack {
            if !name.isEmpty { Look().homewardStyle().id(name) }
        }
        .task {
            for item in screen.split(separator: ",").map(String.init) {
                let parts = item.split(separator: ":").map(String.init)
                let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
                window?.overrideUserInterfaceStyle = parts[0] == "dark" ? .dark : .light
                screen = parts[1]
                name = item
                try? await Task.sleep(for: .seconds(6))
                guard let window else { print("LOOK FAILED window"); continue }
                let picture = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                    window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                try? picture.pngData()?.write(to: URL(filePath: "/tmp/album/\(parts[0])-\(parts[1]).png"))
            }
            try? Data().write(to: URL(filePath: "/tmp/album/done"))
        }
    }
}
#endif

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
                if screen == "flow" {
                    do { try await flow() } catch { print("FLOW FAILED", error) }
                    exit(0)
                }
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

@MainActor
func flow() async throws {
    func eventually(_ name: String, _ check: () async throws -> Bool) async throws {
        for _ in 0..<60 {
            if try await check() { return print("FLOW ok", name) }
            try await Task.sleep(for: .milliseconds(100))
        }
        print("FLOW FAILED", name)
    }
    func fails(_ expected: PeopleError, _ work: () async throws -> Void) async -> Bool {
        do { try await work() } catch { return error as? PeopleError == expected }
        return false
    }

    let mine = try Connection(address: Demo.shared.url, token: Demo.shared.owner)
    let sam = Server(connection: mine)
    try await sam.refresh()
    try await sam.refreshPeople()

    try await ChatAPI.addPerson(mine, name: "Lea")
    try await sam.refreshPeople()
    let person = sam.people!.others.first { $0.name == "Lea" }!
    let invitation = try await ChatAPI.invite(mine, id: person.id)
    let link = ServerCode(server: mine.server, code: invitation.code).link
    let opened = URL(string: link.absoluteString.replacingOccurrences(of: "https://homeward.dhariri.com/join/#", with: "homeward://join?"))!
    let code = ServerCode(opened.absoluteString)!
    try await eventually("link and app address give the same code") { ServerCode(link.absoluteString) == code && person.isInvited }
    try await eventually("the same name is refused") { await fails(.duplicate) { try await ChatAPI.addPerson(mine, name: "lea") } }

    let details = try await ChatAPI.invitation(code)
    let hers = try await ChatAPI.join(code, device: "iPhone")
    try await eventually("invitation details") { details.name == "Lea" && details.owner == "Sam" && details.kind == .person }
    try await eventually("a code works once") { await fails(.expired) { _ = try await ChatAPI.join(code, device: "iPhone") } }

    let lea = Server(connection: hers)
    try await lea.refresh()
    try await lea.refreshPeople()
    try await eventually("she has her own Chief and the shared agents") {
        lea.recentAgents.map(\.name) == ["Chief"] && Set(lea.sharedAgents.map(\.name)) == ["Kitchen", "Trips"] && !lea.isMine
    }

    let garden = try await lea.create("Balcony")!.id
    let api = ChatAPI(connection: hers, id: garden)
    let settings = try await api.share(["shared": true])
    try await eventually("sharing her agent shows it to Sam, who can't change it") {
        try await sam.refresh()
        let seen = sam.sharedAgents.first { $0.id == garden }
        return settings.isShared && seen?.isManaged == false && seen?.isRemovable == true
    }

    let reader = ChatAPI(connection: mine, id: garden)
    try await api.send(.init(text: "Anyone home?", replyTo: nil, files: []), key: UUID(), installation: nil)
    try await eventually("her message has her name for Sam and none for her") {
        let his = try await reader.snapshot().messages.last
        let own = try await api.snapshot().messages.last
        return his?.from?.name == "Lea" && own?.isMine == true && own?.role == "user"
    }
    try await sam.refresh()
    print("FLOW", sam.agent(garden)?.unread == 1 ? "ok" : "FAILED", "one unread message for Sam")

    let mention = AgentMention(id: garden, name: "Balcony", offset: 0, numbered: false)
    try await reader.send(.init(text: "@Balcony what is ripe?", replyTo: nil, files: [], mentions: [mention]), key: UUID(), installation: nil)
    try await eventually("the agent answers a mention") { try await api.snapshot().messages.last?.role == "assistant" }

    let extra = try await ChatAPI.deviceCode(hers, for: person.id)
    let tablet = try await ChatAPI.join(ServerCode(server: hers.server, code: extra.code), device: "iPad")
    let devices = try await ChatAPI.devices(tablet, of: person.id)
    try await eventually("a second device") { devices.count == 2 && devices.first(where: \.current)?.name == "iPad" }
    try await ChatAPI.removeDevice(mine, devices.first { $0.name == "iPad" }!.id, of: person.id)
    try await eventually("a removed device is signed out") {
        do { _ = try await ChatAPI.people(tablet); return false } catch { return true }
    }

    try await ChatAPI.removePerson(mine, id: person.id)
    try await eventually("removing her keeps the shared agent for Sam") {
        try await sam.refresh()
        try await sam.refreshPeople()
        return sam.sharedAgents.first { $0.id == garden }?.isManaged == true && !sam.people!.others.contains { $0.name == "Lea" }
    }
    print("FLOW finished")
}
