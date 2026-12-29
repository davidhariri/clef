import SwiftUI

private var defaults: UserDefaults { .standard }
private let screen = UserDefaults.standard.string(forKey: "screen") ?? "chat"
private let dark = UserDefaults.standard.bool(forKey: "dark")
private let agentID = "1"

@main
struct LookProbe: App {
    #if os(macOS)
    @NSApplicationDelegateAdaptor(NotificationDelegate.self) private var delegate
    #endif
    @State private var server: Server

    init() {
        let port = defaults.integer(forKey: "port")
        let connection = try! JSONDecoder().decode(Connection.self, from: Data(#"{"server":"http://127.0.0.1:\#(port)","token":"fixture"}"#.utf8))
        #if os(macOS)
        if screen.hasPrefix("settings"), !screen.hasSuffix("remote") {
            try? KeychainItem.localServer.write(Data(#"{"token":"fixture","provider":"fixture"}"#.utf8))
        }
        #endif
        _server = State(initialValue: Server(connection: connection))
        #if os(iOS)
        NavigationTitles.style()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Host(server: server).homewardStyle().preferredColorScheme(dark ? .dark : .light)
                #if os(macOS)
                .buttonBorderShape(.capsule)
                #endif
        }
            #if os(macOS)
            .defaultSize(width: 980, height: 680)
            #endif

        #if os(macOS)
        Settings {
            SettingsWindow(server: server).homewardStyle().buttonBorderShape(.capsule).preferredColorScheme(dark ? .dark : .light)
        }
        #endif
    }
}

private struct Host: View {
    let server: Server
    @State private var messages: [Snapshot.Message] = []
    @State private var showing = false
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    #endif

    var body: some View {
        RootView(server: server)
            .sheet(isPresented: $showing) { [messages] in sheet(messages).homewardStyle() }
            .task { await run() }
    }

    private var api: ChatAPI { ChatAPI(connection: server.connection!, id: agentID) }

    @ViewBuilder private func sheet(_ messages: [Snapshot.Message]) -> some View {
        switch screen {
        case "agent": settings([])
        case "agent-instructions": settings([.instructions])
        case "agent-routines": settings([.routines])
        case "agent-routine": settings([.routines, .routine(UUID(uuidString: "00000000-0000-4000-8000-000000000001")!)])
        #if !BEFORE
        case "agent-connections": settings([.connections])
        case "agent-secrets": settings([.secrets])
        #endif
        case "agent-new-routine": settings([.routines, .newRoutine])
        case "activity": ActivitySheet(messages: messages.filter { $0.id.hasPrefix("a") })
        case "activity-call": ActivitySheet(messages: messages.filter { $0.id == "a2" })
        case "activity-failed": ActivitySheet(messages: messages.filter { $0.id == "a5" })
        case "activity-usage": ActivitySheet(messages: messages.filter { $0.id == "u2" })
        case "activity-cache": ActivitySheet(messages: messages.filter { $0.id == "c1" })
        default:
            other
        }
    }

    #if os(macOS)
    private var other: some View { EmptyView() }
    #else
    @ViewBuilder private var other: some View {
        switch screen {
        case "settings-providers": NavigationStack { ProviderSettings(server: server, connection: server.connection!) }
        default: SettingsView(server: server)
        }
    }
    #endif

    private func settings(_ path: [AgentSettingsPage]) -> some View {
        #if BEFORE
        AgentSettingsView(api: api, agentName: "Harbour", path: path) { _ in } finished: {}
        #else
        AgentSettingsView(server: server, api: api, agentName: "Harbour", path: path) { _ in }
        #endif
    }

    private func run() async {
        #if os(macOS)
        NSApp.activate()
        #endif
        if screen.hasPrefix("activity") {
            let (data, _) = try! await URLSession.shared.data(from: server.connection!.server.appending(path: "messages"))
            messages = try! JSONDecoder().decode([Snapshot.Message].self, from: data)
        }
        try? await Task.sleep(for: .seconds(1.5))
        if screen != "chat" {
            #if os(macOS)
            if screen.hasPrefix("settings") {
                openSettings()
                try? await Task.sleep(for: .seconds(1))
                let window = NSApp.windows.first { $0.isVisible && $0.toolbar?.items.contains { $0.action != nil } == true && $0.frame.width < 800 }
                let tab = defaults.integer(forKey: "tab")
                let items = window?.toolbar?.items.filter { $0.action != nil } ?? []
                print("TABS", items.map(\.label))
                if tab < items.count { NSApp.sendAction(items[tab].action!, to: items[tab].target, from: items[tab]) }
            } else {
                showing = true
            }
            #else
            showing = true
            #endif
        }
        try? await Task.sleep(for: .seconds(2.5))
        #if os(macOS)
        let visible = NSApp.windows.filter(\.isVisible)
        let sheet = visible.compactMap(\.attachedSheet).first
        let small = visible.first { $0.frame.width < 800 && $0.frame.height > 150 && $0.toolbar != nil }
        let window = screen == "chat" ? visible.first : sheet ?? small ?? visible.first
        try? visible.map { "WINDOW \(screen) \($0.windowNumber) \($0.frame) \($0.title) \($0.toolbar?.items.map(\.label) ?? []) \(type(of: $0))\n" }.joined().write(toFile: "/tmp/window-list", atomically: true, encoding: .utf8)
        try? "\(window?.windowNumber ?? 0)".write(toFile: "/tmp/window", atomically: true, encoding: .utf8)
        #else
        try? await Task.sleep(for: .seconds(1))
        try? "1".write(toFile: "/tmp/window", atomically: true, encoding: .utf8)
        #endif
    }
}
