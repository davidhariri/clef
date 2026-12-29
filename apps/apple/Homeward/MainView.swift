import SwiftUI

struct RootView: View {
    static let window = "chat"

    let server: Server
    @State private var joining: ServerCode?

    var body: some View {
        content
            .onOpenURL { joining = ServerCode($0.absoluteString) }
            .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
            .sheet(item: $joining) { JoinView(code: $0, current: server.connection, joined: server.move).homewardSheet() }
    }

    @ViewBuilder
    private var content: some View {
        if let connection = server.connection {
            MainView(server: server, connection: connection)
                .id(connection)
        } else {
            #if os(macOS)
            SetupView(connected: server.connect)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.surface.ignoresSafeArea())
                .toolbar(removing: .title)
                .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
            #else
            NavigationStack { ConnectionView(connected: server.connect) }
            #endif
        }
    }
}

private struct MainView: View {
    let server: Server
    let connection: Connection
    @State private var chat: ChatSession
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.detail
    @State private var editor = AgentEditor()
    @Environment(\.scenePhase) private var phase
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    @Environment(\.appearsActive) private var appearsActive
    #else
    @State private var showingSettings = false
    @Environment(\.horizontalSizeClass) private var width
    #endif
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let notifications = ReplyNotifications.shared

    init(server: Server, connection: Connection) {
        self.server = server
        self.connection = connection
        _chat = State(initialValue: ChatSession(server: server, connection: connection))
    }

    var body: some View {
        ZStack {
            if !covered || chat.agentID != nil {
                columnsView
                    .opacity(covered ? 0 : 1)
                    .disabled(covered)
                    .accessibilityHidden(covered)
            }

            if covered { trouble }
        }
        #if os(macOS)
        .focusedSceneValue(chat)
        .focusedSceneValue(editor)
        .sheet(isPresented: $editor.pairing) { PhonePairing(server: server, connection: connection) }
        #else
        .sheet(isPresented: $showingSettings) { SettingsView(server: server) }
        #endif
        .sheet(item: $editor.configuring) { agent in
            AgentSettingsView(server: server, api: ChatAPI(connection: connection, id: agent.id), agentName: agent.name,
                              path: editor.settingsPath) { settings in
                server.update(agent.id, tint: settings.tint, shape: settings.shape)
            }
        }
        .onChange(of: reduceMotion, initial: true) { chat.reduceMotion = reduceMotion }
        .onChange(of: server.agents.map(\.id)) { chat.agentsChanged() }
        .onChange(of: server.paused ? nil : chat.agentID, initial: true) { _, id in
            if server.paused { editor.configuring = nil }
            notifications.visibleChat = id
        }
        .onChange(of: reading, initial: true) { chat.reading = reading }
        .onChange(of: nerdMode) { if !nerdMode { chat.hideDiagnostics() } }
        .task(id: server.reachable) {
            guard server.reachable else { return }
            #if os(iOS)
            try? ShareAccess(connection: connection, installation: notifications.installation).save()
            #endif
            await connection.remember()
            try? await server.refreshPeople()
        }
        .task(id: active) {
            if active { await notifications.connect(connection) }
        }
        .task(id: active ? notifications.received : nil) {
            if active { try? await server.refresh() }
        }
        .task(id: active ? notifications.target : nil) { await openNotification() }
        .task(id: stream) { await chat.follow(stream) }
    }

    private var active: Bool {
        #if os(macOS)
        !server.paused && phase != .background
        #else
        !server.paused && phase == .active
        #endif
    }

    private var reading: Bool {
        #if os(macOS)
        active && !covered && appearsActive
        #else
        active && !covered && (!compact || compactColumn == .detail)
        #endif
    }

    private var covered: Bool { server.paused || server.unreachable && chat.agentID == nil }
    private var nerdMode: Bool { Preferences.shared.nerdMode }

    private var stream: ChatSession.Stream {
        ChatSession.Stream(agent: chat.agentID, active: active, nerdMode: nerdMode, retries: server.retries)
    }

    private var columnsView: some View {
        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $compactColumn) {
            AgentList(server: server, editor: editor, selection: selection, open: chat.agentID,
                      lastMessageID: chat.lastMessageID, compact: compact, created: open)
                #if os(macOS)
                .navigationSplitViewColumnWidth(min: 200, ideal: 260, max: 400)
                #else
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { settingsButton }
                }
                .navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 400)
                #endif
        } detail: {
            ChatView(chat: chat, openSettings: showSettings) { editor.configure(chat.agent, path: $0) }
                #if os(macOS)
                .frame(minWidth: 400, minHeight: 480)
                #endif
        }
        .navigationSplitViewStyle(.balanced)
    }

    private var selection: Binding<String?> {
        Binding { compact ? nil : chat.agentID } set: { id in
            guard let id else { return }
            chat.select(id)
            compactColumn = .detail
        }
    }

    private var compact: Bool {
        #if os(macOS)
        false
        #else
        width == .compact
        #endif
    }

    private var trouble: some View {
        NavigationStack {
            Group {
                if server.paused {
                    disconnected
                } else {
                    UnreachableView(server: server, connection: connection)
                }
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) { settingsButton }
            }
        }
    }

    private var disconnected: some View {
        ContentUnavailableView {
            Label("Disconnected", systemImage: "network.slash")
        } description: {
            Text(server.error?.errorDescription ?? connection.server.absoluteString)
        } actions: {
            Button(server.reconnecting ? "Reconnecting…" : "Reconnect", action: server.reconnect)
                .prominentButton()
                .disabled(server.reconnecting)
        }
    }

    private var settingsButton: some View {
        Button("Settings", systemImage: "gearshape", action: showSettings)
    }

    private func showSettings() {
        #if os(macOS)
        openSettings()
        #else
        showingSettings = true
        #endif
    }

    private func open(_ agent: Conversation) {
        chat.select(agent.id, created: true)
        compactColumn = .detail
    }

    private func openNotification() async {
        guard active, let id = notifications.target,
              let agents = try? await ChatAPI.conversations(connection), !Task.isCancelled, !server.paused else { return }

        notifications.target = nil
        guard agents.contains(where: { $0.id == id }) else { return }

        server.receive(agents)
        #if os(iOS)
        showingSettings = false
        chat.page = nil
        #endif
        chat.activityDetail = nil
        chat.links = nil
        chat.select(id)
        compactColumn = .detail
    }
}
