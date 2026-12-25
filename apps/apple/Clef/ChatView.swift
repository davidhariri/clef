import SwiftUI

private let minimumReplyHeight: CGFloat = 40

struct ChatView: View {
    let connection: Connection
    @Binding var paused: Bool
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    private let notifications = ReplyNotifications.shared
    private var nerdMode: Bool { Preferences.shared.nerdMode }
    @State private var composerHeight: CGFloat = 0
    @State private var settings = false
    @State private var agentSettings: Conversation?
    @State private var activityDetail: ActivityDetail?
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.detail
    @State private var summaries: [Conversation] = []
    @State private var current: Conversation?
    @State private var draft = MessageDraft()
    @State private var drafts: [String: MessageDraft] = [:]
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var connectionError: ChatError?
    @State private var responding = false
    @State private var reconnecting = false

    var body: some View {
        ZStack {
            if !paused || current != nil {
                chats
                    .opacity(paused ? 0 : 1)
                    .disabled(paused)
                    .accessibilityHidden(paused)
            }

            if paused { disconnected }
        }
        .sheet(isPresented: $settings) {
            SettingsView(connection: connection, status: status, notice: connectionError,
                         paused: paused, reconnecting: reconnecting, toggleConnection: toggleConnection) { next in
                if next != connection { disconnectDrafts() }
                connected(next)
            }
        }
        .sheet(item: $agentSettings) { agent in
            AgentSettingsView(api: ChatAPI(connection: connection, id: agent.id), agentName: agent.name) { tint in
                updateTint(tint, for: agent.id)
                agentSettings = nil
            }
        }
        .task(id: reconnecting) {
            if reconnecting { await reconnect() }
        }
        .task(id: api != nil) {
            if api != nil { await connection.remember() }
        }
        .task(id: active) {
            if active { await notifications.connect(connection) }
        }
        .onChange(of: paused ? nil : current?.id, initial: true) { _, id in
            if paused { agentSettings = nil }
            notifications.visibleChat = id
        }
        .task(id: active ? notifications.target : nil) {
            guard active, let id = notifications.target else { return }
            guard let chats = try? await ChatAPI.conversations(connection), !Task.isCancelled, !paused else { return }

            notifications.target = nil
            guard let chat = chats.first(where: { $0.id == id }) else { return }

            settings = false
            activityDetail = nil
            select(chat, created: false)
        }
        .onChange(of: nerdMode) {
            if !nerdMode {
                activityDetail = nil
                messages.removeAll { !$0.isChat }
            }
        }
        .task(id: Stream(chat: current?.id, active: active, nerdMode: nerdMode)) {
            guard active else {
                api = nil
                return
            }

            await listen(nerdMode: nerdMode)
        }
    }

    private var active: Bool { !paused && phase == .active }

    private var disconnected: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("Disconnected", systemImage: "network.slash")
            } description: {
                Text(connectionError?.errorDescription ?? connection.server.absoluteString)
            } actions: {
                Button(reconnecting ? "Reconnecting…" : "Reconnect", action: toggleConnection)
                    .buttonStyle(.borderedProminent)
                    .disabled(reconnecting)
            }
            .toolbar { settingsButton }
        }
    }

    private var settingsButton: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button("Settings", systemImage: "gearshape") { settings = true }
        }
    }

    private var status: String {
        if reconnecting { return "Reconnecting…" }
        if paused { return "Disconnected" }
        if connectionError == .unauthorized { return "Access denied" }
        if connectionError != nil { return "Retrying…" }
        if active, api != nil { return "Connected" }
        return messages.isEmpty ? "Connecting…" : "Reconnecting…"
    }

    private func toggleConnection() {
        connectionError = nil
        if paused {
            reconnecting = true
        } else {
            paused = true
            api = nil
            disconnectDrafts()
            notifications.disconnect(connection)
        }
    }

    private func disconnectDrafts() {
        draft.disconnect()
        for other in drafts.values { other.disconnect() }
    }

    private func reconnect() async {
        defer { reconnecting = false }

        do {
            let chats = try await ChatAPI.conversations(connection)
            try Task.checkCancellation()
            updateChats(chats)
            paused = false
        } catch {
            if !Task.isCancelled { connectionError = error as? ChatError ?? .unavailable }
        }
    }

    private var lastMessageID: String? {
        if messages.count == 1, messages.first?.text == current?.lastMessage { return nil }
        return messages.last(where: \.isChat)?.id
    }

    private var agentName: String { current?.name ?? "Clef" }

    private var chats: some View {
        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $compactColumn) {
            if !paused {
                AgentsView(
                    connection: connection, current: current, lastMessageID: lastMessageID,
                    agents: Binding(get: { summaries }, set: updateChats), select: select
                )
                .navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 400)
            }
        } detail: {
            conversation
                .accessibilityHidden(paused)
                .navigationTitle(agentName)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        agentButton
                    }

                    settingsButton
                }
                .sheet(item: $activityDetail) { detail in
                    if let message = messages.first(where: { $0.id == detail.id }) {
                        ActivitySheet(title: detail.title, message: message)
                    }
                }
        }
        .navigationSplitViewStyle(.balanced)
    }

    private var agentButton: some View {
        Button { agentSettings = current } label: {
            HStack(spacing: 6) {
                if let current { AgentAvatar(agent: current, size: 24) }
                Text(verbatim: agentName)
                    .font(.headline)
                    .lineLimit(1)
                if current != nil {
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(current == nil)
        .accessibilityLabel("\(agentName), agent settings")
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, 30)
        .overlay(alignment: .trailing) { activity.frame(width: 22) }
    }

    private struct Stream: Equatable {
        let chat: String?
        let active: Bool
        let nerdMode: Bool
    }

    @ViewBuilder
    private var activity: some View {
        if connectionError == .unauthorized {
            Button { settings = true } label: {
                Image(systemName: "exclamationmark.triangle")
            }
            .accessibilityLabel("Check access token in Settings")
        } else if api == nil && !paused {
            ProgressView()
                .controlSize(.small)
                .accessibilityLabel(messages.isEmpty ? "Connecting" : "Reconnecting")
        }
    }

    @ViewBuilder
    private var conversation: some View {
        if #available(iOS 27.1, *) {
            GeometryReader { geometry in
                let stacked = geometry.reservedRegions(kind: .division).isEmpty

                ArrangementView {
                    composer
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
                        .frame(maxHeight: .infinity, alignment: .bottom)
                } secondary: {
                    transcript.safeAreaPadding(.bottom, stacked ? composerHeight : 0)
                }
                .arrangementViewStyle(.overlay)
            }
        } else if #available(iOS 26, *) {
            transcript.safeAreaBar(edge: .bottom, spacing: 0) { composer }
        } else {
            transcript.safeAreaInset(edge: .bottom, spacing: 0) { composer }
        }
    }

    private var transcript: some View {
        let rows = messages + draft.pending.map(\.message)

        return ScrollView {
            LazyVStack(spacing: 10) {
                ForEach(rows, id: \.displayID) { message in
                    if message.isChat {
                        Bubble(message: message, agentName: agentName, tint: current?.tint ?? .blue, draft: draft, api: api)
                            .transition(entrance(outgoing: message.role == "user"))
                    } else {
                        ActivityRow(message: message) { activityDetail = $0 }
                    }
                }

                if responding, rows.last(where: \.isChat)?.role != "assistant" {
                    Color.clear.frame(height: minimumReplyHeight)
                        .overlay(alignment: .leading) {
                            if api != nil { TypingIndicator(agentName: agentName) }
                        }
                        .transition(.opacity)
                }
            }
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal)
            .padding(.vertical, 8)
        }
        .defaultScrollAnchor(.bottom)
        .modifier(TranscriptLift())
        .id(current?.id)
        .scrollDismissesKeyboard(.interactively)
    }

    private var movement: Animation? {
        reduceMotion ? nil : .smooth(duration: 0.28)
    }

    private func entrance(outgoing: Bool) -> AnyTransition {
        guard !reduceMotion else { return .identity }

        let leading: CGFloat = direction == .leftToRight ? -1 : 1
        let arrival = AnyTransition.offset(x: outgoing ? leading * 24 : 0, y: outgoing ? 16 : 8)
            .combined(with: .scale(scale: 0.96, anchor: outgoing ? .bottomTrailing : .bottomLeading))
            .combined(with: .opacity)

        return .asymmetric(insertion: arrival, removal: .opacity)
    }

    @ViewBuilder
    private var composer: some View {
        if paused {
            Color.clear.frame(height: composerHeight)
        } else {
            MessageComposer(draft: draft, api: api)
                .id(ObjectIdentifier(draft))
                .frame(maxWidth: readingWidth)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
        }
    }

    private func updateChats(_ chats: [Conversation]) {
        summaries = chats.sorted { ($0.activity ?? 0) > ($1.activity ?? 0) }
        let ids = Set(chats.map(\.id))
        if !drafts.isEmpty { drafts = drafts.filter { ids.contains($0.key) } }

        guard let current else {
            self.current = chats.first
            return
        }

        if let selected = chats.first(where: { $0.id == current.id }) {
            if selected.title != current.title { self.current?.title = selected.title }
            if selected.tint != current.tint { self.current?.tint = selected.tint }
        } else if let replacement = summaries.first {
            open(replacement, created: false)
        }
    }

    private func select(_ chat: Conversation, created: Bool) {
        guard !paused else { return }
        compactColumn = .detail
        guard chat.id != current?.id else {
            current = chat
            return
        }

        if let current, !draft.isEmpty { drafts[current.id] = draft }
        open(chat, created: created)
    }

    private func open(_ chat: Conversation, created: Bool) {
        activityDetail = nil
        draft = drafts.removeValue(forKey: chat.id) ?? MessageDraft()
        draft.focusOnOpen = created
        api = nil
        messages = []
        responding = false
        connectionError = nil
        current = chat
    }

    private func updateTint(_ tint: ChatTint?, for id: String) {
        if current?.id == id, current?.tint != tint { current?.tint = tint }
        if let index = summaries.firstIndex(where: { $0.id == id }), summaries[index].tint != tint {
            summaries[index].tint = tint
        }
    }

    private func receive(_ snapshot: Snapshot, from client: ChatAPI) {
        if snapshot.tint != current?.tint { updateTint(snapshot.tint, for: client.id) }

        let animation = api == nil && draft.pending.isEmpty ? nil : movement
        if api == nil, snapshot.canGreet == true, snapshot.messages.isEmpty, snapshot.status == "idle", draft.pending.isEmpty {
            Task { try? await client.greet() }
        }

        withAnimation(animation) {
            if api == nil {
                api = client
                connectionError = nil
            }
            if let title = snapshot.title, title != current?.title { current?.title = title }

            messages = snapshot.messages
            draft.reconcile(snapshot.messages)
            responding = snapshot.status == "responding"
        }
    }

    private func listen(nerdMode: Bool) async {
        api = nil
        connectionError = nil
        var streamID = current?.id
        var delay = 1

        while !Task.isCancelled, !paused {
            do {
                guard let id = streamID else {
                    let chats = try await ChatAPI.conversations(connection)
                    guard !Task.isCancelled, !paused else { return }
                    let previous = current?.id
                    updateChats(chats)
                    if current?.id == previous {
                        streamID = previous
                        throw ChatError.unavailable
                    }
                    return
                }

                let client = ChatAPI(connection: connection, id: id)
                try await client.listen(nerdMode: nerdMode) { snapshot in
                    guard !Task.isCancelled, !paused, current?.id == id, self.nerdMode == nerdMode else { return }

                    delay = 1
                    receive(snapshot, from: client)
                }
            } catch ChatError.missingChat {
                streamID = nil
            } catch {
                guard !Task.isCancelled, !paused else { return }

                api = nil
                connectionError = error as? ChatError ?? .unavailable
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }
}

private struct TranscriptLift: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var offset = ScrollOffset()
    @State private var lift: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .modifier(AnimatedLift(lift: lift, offset: offset, position: $position))
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { old, new in
                offset.y = new.contentOffset.y + new.contentInsets.top

                let amount = old.containerSize.height - new.containerSize.height
                let bottom = old.contentOffset.y + old.contentInsets.top + old.containerSize.height
                guard amount > 0.5, bottom < old.contentSize.height - 0.5,
                      old.containerSize.width == new.containerSize.width else { return }

                if #available(iOS 26, *), !reduceMotion {
                    withAnimation(.smooth(duration: 0.22)) { lift += amount }
                } else {
                    Task { @MainActor in position.scrollTo(y: offset.y + amount) }
                }
            }
    }

    private final class ScrollOffset {
        var y: CGFloat = 0
    }

    private struct AnimatedLift: ViewModifier, Animatable {
        var lift: CGFloat
        let offset: ScrollOffset
        @Binding var position: ScrollPosition

        nonisolated var animatableData: CGFloat {
            get { lift }
            set { lift = newValue }
        }

        func body(content: Content) -> some View {
            content.onChange(of: lift) { old, new in
                position.scrollTo(y: offset.y + new - old)
            }
        }
    }
}

private struct TypingIndicator: View {
    let agentName: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3) { index in
                Circle()
                    .fill(.secondary)
                    .frame(width: 7, height: 7)
                    .opacity(pulse || reduceMotion ? 1 : 0.42)
                    .animation(
                        reduceMotion ? nil : .easeInOut(duration: 0.48).repeatForever().delay(0.14 * Double(index)),
                        value: pulse
                    )
            }
        }
        .onChange(of: reduceMotion, initial: true) { pulse = !reduceMotion }
        .padding(.horizontal, 14)
        .frame(maxHeight: .infinity)
        .background(Color(.systemGray6), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agentName) is typing")
    }
}

private struct Bubble: View {
    let message: Snapshot.Message
    let agentName: String
    let tint: ChatTint
    let draft: MessageDraft
    let api: ChatAPI?
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        let outgoing = message.role == "user"
        let content = outgoing ? AttributedString(message.text) : .reply(message.text)

        VStack(alignment: .leading, spacing: 4) {
            if !message.text.isEmpty {
                Text(content)
                    .textSelection(.enabled)
            }

            if message.state == "error" {
                Text("\(agentName) couldn’t finish this reply.").font(.footnote)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: outgoing ? nil : minimumReplyHeight)
        .foregroundStyle(outgoing ? tint.foreground : .primary)
        .background(
            outgoing ? tint.color : Color(.systemGray6),
            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel(outgoing ? "You" : agentName)
        .accessibilityValue(Text((message.state == "error" ? "Incomplete reply. " : "") + String(content.characters)))
        .overlay(alignment: .bottomLeading) {
            if outgoing, let requestId = message.requestId,
               let item = draft.pending.first(where: { $0.message.requestId == requestId }),
               case .failed(let error) = item.delivery {
                Menu {
                    Text(error == .unavailable ? "Send not confirmed" : error.localizedDescription)
                    Button("Retry") { if let api { draft.retry(item.key, to: api) } }
                        .disabled(api == nil)
                    Button("Discard", role: .destructive) { draft.discard(item.key) }
                } label: {
                    Image(systemName: "exclamationmark.circle.fill")
                        .foregroundStyle(.red)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Send not confirmed. Message options")
                .offset(x: direction == .leftToRight ? -44 : 44)
            }
        }
        .frame(maxWidth: .infinity, alignment: outgoing ? .trailing : .leading)
        .padding(outgoing ? .leading : .trailing, 48)
    }
}
