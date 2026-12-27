import SwiftUI

struct ChatView: View {
    let connection: Connection
    @Binding var paused: Bool
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    private let notifications = ReplyNotifications.shared
    private var nerdMode: Bool { Preferences.shared.nerdMode }
    @State private var openingReply: String?
    @State private var historyCount = 0
    @State private var composerMotion = ComposerMotion()
    @State private var settings = false
    @State private var agentSettings: Conversation?
    @State private var activityDetail: ActivityDetail?
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.detail
    @State private var summaries: [Conversation] = []
    @State private var current: Conversation?
    @State private var draft = MessageDraft()
    @State private var drafts: [String: MessageDraft] = [:]
    @State private var recent = RecentChats()
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var connectionError: ChatError?
    @State private var highlighted: String?
    @State private var responding = false
    @State private var backgroundWork: BackgroundWork?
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
                messages.removeAll { !$0.isAlwaysShown }
                recent.hideDiagnostics()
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
            .toolbar { settingsButton(.primaryAction) }
        }
    }

    private func settingsButton(_ placement: ToolbarItemPlacement) -> some ToolbarContent {
        ToolbarItem(placement: placement) {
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
                .toolbar { settingsButton(.topBarLeading) }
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
                    if let activeWork {
                        ToolbarItem(placement: .topBarTrailing) {
                            workMenu(activeWork)
                        }
                    }
                }
                .sheet(item: $activityDetail) { detail in
                    if let row = TranscriptRow.make(messages).first(where: { $0.id == detail.id }) {
                        switch row {
                        case .message(let message, _): ActivitySheet(messages: [message])
                        case .activity(let group, _): ActivitySheet(messages: group.messages)
                        }
                    }
                }
        }
        .navigationSplitViewStyle(.balanced)
    }

    private var agentButton: some View {
        Button { agentSettings = current } label: {
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    if let current { AgentAvatar(agent: current, size: 24) }
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text(verbatim: agentName)
                            .font(.headline)
                            .lineLimit(1)
                        if let current {
                            Text(verbatim: current.id)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize()
                        }
                    }
                    if current != nil {
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                }

                if let label = activeWork?.label {
                    Text(label)
                        .font(.caption)
                        .lineLimit(1)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(current == nil)
        .accessibilityLabel("\(agentName)\(current.map { " #\($0.id)" } ?? ""), agent settings")
        .accessibilityValue(activeWork?.label ?? "")
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, 30)
        .overlay(alignment: .trailing) { activity.frame(width: 22) }
    }

    private struct BackgroundWork {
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

    private var activeWork: BackgroundWork? { api == nil ? nil : backgroundWork }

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

    private func workMenu(_ work: BackgroundWork) -> some View {
        Menu {
            Section("Stops replies and background work in this chat.") {
                Button("Stop All Work", systemImage: "stop.circle", role: .destructive) {
                    stopAll(work.id)
                }
            }
        } label: {
            Image(systemName: "stop.circle")
        }
        .disabled(work.stop == .stopping)
        .accessibilityLabel("Stop all work")
    }

    private func stopAll(_ id: UUID) {
        guard active, let api, backgroundWork?.id == id, backgroundWork?.stop != .stopping else { return }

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
            DelayedProgress(size: .small, delay: .milliseconds(600))
                .accessibilityLabel(messages.isEmpty ? "Connecting" : "Reconnecting")
        }
    }

    private var conversation: some View {
        chatLayout
            .modifier(BubbleFlights())
    }

    @ViewBuilder
    private var chatLayout: some View {
        if #available(iOS 27.1, *) {
            GeometryReader { geometry in
                let stacked = geometry.reservedRegions(kind: .division).isEmpty

                ArrangementView {
                    composer.frame(maxHeight: .infinity, alignment: .bottom)
                } secondary: {
                    transcript(bottom: stacked ? composerMotion.height : 0)
                }
                .arrangementViewStyle(.overlay)
            }
        } else if #available(iOS 26, *) {
            transcript(bottom: composerMotion.height).overlay(alignment: .bottom) { composer }
        } else {
            GeometryReader { geometry in
                transcript(bottom: composerMotion.height + geometry.safeAreaInsets.bottom)
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottom) { composer }
            }
        }
    }

    private func transcript(bottom: CGFloat) -> some View {
        let rows = messages + draft.pending.map(\.message)
        let receipt = draft.pending.last { $0.delivery == .accepted || $0.delivery == .queued }?.message
            ?? messages.last { $0.role == "user" }

        return ScrollViewReader { proxy in
            history(rows, receipt: receipt, bottom: bottom)
                .task(id: highlighted) {
                    guard let highlighted else { return }
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
                        proxy.scrollTo(highlighted, anchor: .center)
                    }
                    do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) { self.highlighted = nil }
                }
        }
    }

    private func history(_ rows: [Snapshot.Message], receipt: Snapshot.Message?, bottom: CGFloat) -> some View {
        let presented = TranscriptRow.make(rows)
        let split = presented.firstIndex { $0.end > historyCount } ?? presented.count
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                transcriptRows(presented.prefix(split), receipt: receipt)
                VStack(alignment: .leading, spacing: 10) {
                    transcriptRows(presented.dropFirst(split), receipt: receipt)

                    if responding, rows.last(where: \.isIncoming)?.isFinalReply != true {
                        Color.clear.frame(height: minimumReplyHeight)
                            .overlay(alignment: .leading) {
                                if api != nil { TypingIndicator(agentName: agentName) }
                            }
                            .transition(.identity)
                    }
                }
            }
            .frame(maxWidth: readingWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, transcriptMargin)
            .padding(.vertical, 8)
            .padding(.bottom, bottom)
        }
        .defaultScrollAnchor(.bottom)
        .contentMargins(.bottom, bottom, for: .scrollIndicators)
        .modifier(TranscriptLift(replying: draft.reply != nil, navigating: highlighted != nil, bottom: bottom))
        .opacity(draft.reply == nil ? 1 : 0)
        .allowsHitTesting(draft.reply == nil)
        .accessibilityHidden(draft.reply != nil)
        .overlay {
            if let reply = draft.reply {
                ReplyFocus(message: reply, agentName: agentName, tint: current?.tint ?? .blue, draft: draft, api: api) {
                    withAnimation(movement) { draft.reply = nil }
                }
                .frame(maxWidth: readingWidth)
                .padding(.bottom, bottom)
                .transition(.opacity)
            }
        }
        .id(current?.id)
        .scrollDismissesKeyboard(.interactively)
    }

    private func transcriptRows(_ rows: ArraySlice<TranscriptRow>, receipt: Snapshot.Message?) -> some View {
        ForEach(rows) { row in
            switch row {
            case .message(let message, _):
                if message.isChat {
                    chatRow(message, showReceipt: message.displayID == receipt?.displayID)
                        .transition(message.id == openingReply ? .replyExpansion(toEdge: message.rich?.links.isEmpty == false) : .identity)
                } else if message.isRoutine {
                    RoutineLabel(name: message.text)
                } else if message.isSetting {
                    SettingChange(message: message) { agentSettings = current }
                } else if let sent = message.agent {
                    let agent = summaries.first { $0.id == sent.id }
                    let reference = currentName(sent)
                    if message.role == "fromAgent" {
                        IncomingAgentMessage(text: message.text, reference: reference, agent: agent) { select($0, created: false) }
                    } else {
                        ContactedAgent(reference: reference, agent: agent) { select($0, created: false) }
                    }
                } else {
                    ActivityRow(row: row) { activityDetail = $0 }
                }
            case .activity:
                ActivityRow(row: row) { activityDetail = $0 }
            }
        }
    }

    private func currentName(_ reference: AgentReference) -> AgentReference {
        let agent = summaries.first { $0.id == reference.id }
        return AgentReference(id: reference.id, name: agent?.name ?? reference.name)
    }

    private func chatRow(_ message: Snapshot.Message, showReceipt: Bool) -> some View {
        let outgoing = message.role == "user"

        return VStack(alignment: outgoing ? .trailing : .leading, spacing: 4) {
            if let id = message.replyTo, let original = messages.first(where: { $0.id == id && $0.isChat }) {
                QuotedMessage(original: original, agentName: agentName) { highlighted = original.displayID }
                    .padding(outgoing ? .leading : .trailing, 64)
            }

            Bubble(message: message, agentName: agentName, tint: current?.tint ?? .blue, draft: draft,
                   api: api, highlighted: message.displayID == highlighted, origin: composerMotion.departures[message.displayID])

            if let rich = message.rich, message.role == "assistant", message.state == "complete" {
                RichReplyView(reply: rich, draft: draft, message: message, tint: current?.tint ?? .blue, api: api)
            }

            if let id = message.routineId, !outgoing, message.state == "complete", let api {
                RoutineReview(api: api, id: id)
                    .padding(.trailing, bubbleGutter)
            }

            if let request = message.secretRequest, !outgoing, message.state == "complete", let api {
                AddRequestedSecret(api: api, request: request)
                    .padding(.trailing, bubbleGutter)
            }

            if let agent = message.agent, message.state == "complete" {
                Text("Sent to \(currentName(agent).text(number: .caption2))")
                    .accessibilityLabel("Sent to \(currentName(agent).label)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.leading, 14)
            }

            if showReceipt {
                let queued = draft.pending.contains { $0.message.displayID == message.displayID && $0.delivery == .queued }
                Text(message.delivery == "seen" ? "Seen" : "Delivered")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.trailing, 5)
                    .opacity(queued ? 0 : 1)
                    .accessibilityHidden(queued)
                    .transition(.opacity)
            }
        }
        .animation(movement, value: showReceipt)
    }

    private var movement: Animation? {
        reduceMotion ? nil : .messageMovement
    }

    @ViewBuilder
    private var composer: some View {
        if paused {
            Color.clear.frame(height: composerMotion.height)
        } else {
            MessageComposer(draft: draft, api: api, agents: summaries, currentID: current?.id,
                            tint: current?.tint ?? .blue, motion: $composerMotion)
                .id(ObjectIdentifier(draft))
                .frame(maxWidth: readingWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, transcriptMargin)
                .padding(.vertical, 8)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    withAnimation(composerMotion.height == 0 ? nil : movement) {
                        composerMotion.measure(height, empty: draft.text.isEmpty && draft.attachments.files.isEmpty)
                    }
                }
        }
    }

    private func updateChats(_ chats: [Conversation]) {
        summaries = chats.sorted { ($0.activity ?? 0) > ($1.activity ?? 0) }
        let ids = Set(chats.map(\.id))
        if !drafts.isEmpty { drafts = drafts.filter { ids.contains($0.key) } }
        recent.keep(ids)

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

        if let current {
            if !draft.isEmpty { drafts[current.id] = draft }
            recent.remember(messages, in: current.id)
        }
        open(chat, created: created)
    }

    private func open(_ chat: Conversation, created: Bool) {
        activityDetail = nil
        highlighted = nil
        draft = drafts.removeValue(forKey: chat.id) ?? MessageDraft(previews: draft.attachments.previews)
        draft.focusOnOpen = created
        api = nil
        messages = recent.messages(in: chat.id)
        historyCount = max(0, messages.count - 3)
        openingReply = nil
        responding = false
        backgroundWork = nil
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

        updateBackgroundWork(snapshot.backgroundStatus)

        let animation = api == nil && draft.pending.isEmpty ? nil : movement
        if api == nil, snapshot.canGreet == true, snapshot.messages.isEmpty, snapshot.status == "idle", draft.pending.isEmpty {
            Task { try? await client.greet() }
        }

        let arriving = !reduceMotion && responding && messages.last(where: \.isIncoming)?.isFinalReply != true
        let last = snapshot.messages.last(where: \.isIncoming)
        let opening = arriving && last?.isFinalReply == true ? last?.id : nil
        withAnimation(animation) {
            if api == nil {
                historyCount = max(0, snapshot.messages.count - 3)
                api = client
                connectionError = nil
            }
            if let title = snapshot.title, title != current?.title { current?.title = title }

            if let opening { openingReply = opening }
            messages = snapshot.messages
            draft.reconcile(snapshot.messages)
            responding = snapshot.status == "responding"
        } completion: {
            if let opening, openingReply == opening { openingReply = nil }
            guard messages.count - historyCount > 12, composerMotion.departures.isEmpty,
                  messages.count == snapshot.messages.count, current?.id == client.id else { return }
            historyCount = messages.count - 3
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
                guard !Task.isCancelled, !paused else { return }
                api = nil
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
    let replying: Bool
    let navigating: Bool
    let bottom: CGFloat
    @State private var reading = false
    @State private var scrolling = false
    @State private var readingOffset: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position = ScrollPosition(edge: .bottom)

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .overlay(alignment: .bottom) {
                if reading {
                    Button {
                        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
                            position.scrollTo(edge: .bottom)
                        }
                    } label: {
                        Image(systemName: "arrow.down")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 34, height: 34)
                            .modifier(GlassCircle(tint: nil, interactive: true))
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Jump to latest message")
                    .padding(.bottom, bottom)
                }
            }
            .onScrollPhaseChange { _, phase in
                if #unavailable(iOS 26), phase == .animating { return }
                scrolling = phase != .idle
            }
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { old, new in
                let y = new.contentOffset.y + new.contentInsets.top
                let remaining = new.contentSize.height - y - new.containerSize.height
                if #available(iOS 26, *) { readingOffset = remaining > 0.5 ? y : nil }

                if #unavailable(iOS 26), !scrolling, !reading, !replying, !navigating {
                    if old.contentSize.height < new.contentSize.height, remaining > 0.5 {
                        withAnimation(reduceMotion ? nil : .messageMovement) {
                            position.scrollTo(y: new.contentSize.height - new.containerSize.height)
                        }
                    }
                    return
                }

                if reading != (remaining > 80) { reading = remaining > 80 }
            }
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { old, new in
                guard #available(iOS 26, *), new > old, !replying, !scrolling, let readingOffset else { return }

                withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) {
                    position.scrollTo(y: readingOffset + (new - old))
                }
            }
    }
}

private struct TypingIndicator: View {
    let agentName: String

    var body: some View {
        TypingDots()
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
    let highlighted: Bool
    let origin: CGRect?
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        let outgoing = message.role == "user"
        let item = outgoing ? draft.pending.first { $0.message.requestId == message.requestId } : nil

        MessageBody(message: message, agentName: agentName, tint: tint, draft: draft, api: api, origin: origin)
            .modifier(MessageActions(message: message, draft: draft, api: api,
                                     highlighted: highlighted, pending: item != nil))
            .overlay(alignment: .bottomLeading) {
                if let item, case .failed(let error) = item.delivery {
                    Menu {
                        Text(error == .unavailable ? "Send not confirmed" : error.localizedDescription)
                        Button(error == .mentionUnavailable ? "Send Without Mentions" : "Retry") {
                            if let api { draft.retry(item.key, to: api) }
                        }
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
            .frame(maxWidth: outgoing ? .infinity : nil, alignment: .trailing)
            .padding(outgoing ? .leading : .trailing, bubbleGutter)
    }
}

struct MessageBody: View {
    let message: Snapshot.Message
    let agentName: String
    let tint: ChatTint
    let draft: MessageDraft
    let api: ChatAPI?
    let origin: CGRect?

    var body: some View {
        let outgoing = message.role == "user"
        let content = outgoing ? message.userText(tint.foreground) : .reply(message.text)

        VStack(alignment: outgoing ? .trailing : .leading, spacing: 5) {
            if let items = message.attachments, !items.isEmpty {
                TranscriptAttachments(message: message, items: items, draft: draft, api: api)
            }

            if !message.text.isEmpty || message.state == "error" {
                bubble(content, outgoing: outgoing)
            }

            if let picture = message.picture {
                MessagePicture(message: message, picture: picture, draft: draft, api: api)
            }
        }
    }

    private var failure: String {
        if message.error?.localizedCaseInsensitiveContains("does not support tools") == true {
            return "This model doesn’t support tools. Choose another model in Agent Settings."
        }
        return "\(agentName) couldn’t finish this reply."
    }

    private func bubble(_ content: AttributedString, outgoing: Bool) -> some View {
        let text = VStack(alignment: .leading, spacing: 4) {
            if !message.text.isEmpty {
                Text(content)
            }

            if message.state == "error" {
                Text(failure).font(.footnote)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: outgoing ? nil : minimumReplyHeight)

        return Group {
            if message.agent != nil {
                text.modifier(AgentExchangeBubble())
            } else {
                text
                    .foregroundStyle(outgoing ? tint.foreground : .primary)
                    .background(outgoing ? tint.color : Color(.systemGray6), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            }
        }
        .modifier(BubbleDestination(message: message, tint: tint, origin: origin))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(outgoing ? "You" : agentName)
        .accessibilityValue(Text((message.state == "error" ? failure + " " : "") + String(content.characters)))
    }
}
