import SwiftUI

private let minimumReplyHeight: CGFloat = 40

struct ChatView: View {
    let connection: Connection
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    @Environment(\.colorScheme) private var scheme
    private let notifications = ReplyNotifications.shared
    private var nerdMode: Bool { Preferences.shared.nerdMode }
    private var tint: ChatTint { Preferences.shared.tint }
    @State private var composerHeight: CGFloat = 0
    @State private var settings = false
    @State private var activityDetail: ActivityDetail?
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.detail
    @State private var current: Conversation?
    @State private var draft = MessageDraft()
    @State private var drafts: [String: MessageDraft] = [:]
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var connectionError: ChatError?
    @State private var responding = false

    var body: some View {
        let title = current?.name ?? "Clef"

        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $compactColumn) {
            ChatsView(connection: connection, current: current, lastMessageID: messages.last(where: \.isChat)?.id, select: select)
                .navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 400)
        } detail: {
            conversation
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        Text(verbatim: title)
                            .font(.headline)
                            .lineLimit(1)
                            .accessibilityAddTraits(.isHeader)
                            .padding(.horizontal, 30)
                            .overlay(alignment: .trailing) { activity.frame(width: 22) }
                    }

                    ToolbarItem(placement: .primaryAction) {
                        Button("Settings", systemImage: "gearshape") { settings = true }
                    }
                }
                .sheet(item: $activityDetail) { detail in
                    if let message = messages.first(where: { $0.id == detail.id }) {
                        ActivitySheet(title: detail.title, message: message)
                    }
                }
                .sheet(isPresented: $settings) {
                    ConnectionView(current: connection, notice: connectionError, connected: connected)
                }
        }
        .navigationSplitViewStyle(.balanced)
        .tint(tint.accent(in: scheme))
        .task(id: api != nil) {
            if api != nil { await connection.remember() }
        }
        .task(id: phase) {
            if phase == .active { await notifications.refresh(connection) }
        }
        .onChange(of: current?.id, initial: true) {
            notifications.visibleChat = current?.id
        }
        .task(id: phase == .active ? notifications.target : nil) {
            guard phase == .active, let id = notifications.target else { return }
            guard let chats = try? await ChatAPI.conversations(connection), !Task.isCancelled else { return }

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
        .task(id: Stream(chat: current?.id, active: phase == .active, nerdMode: nerdMode)) {
            guard phase == .active else { return }
            await listen(nerdMode: nerdMode)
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
        } else if api == nil {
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
        ScrollView {
            LazyVStack(spacing: 10) {
                ForEach(messages) { message in
                    if message.isChat {
                        Bubble(message: message, tint: tint)
                            .transition(entrance(outgoing: message.role == "user"))
                    } else {
                        ActivityRow(message: message) { activityDetail = $0 }
                    }
                }

                if responding, messages.last(where: \.isChat)?.role != "assistant" {
                    Color.clear.frame(height: minimumReplyHeight)
                        .overlay(alignment: .leading) {
                            if api != nil { TypingIndicator() }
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
        .id(messages.first?.id)
        .scrollDismissesKeyboard(.interactively)
    }

    private var movement: Animation? {
        reduceMotion ? nil : .smooth(duration: 0.28)
    }

    private func entrance(outgoing: Bool) -> AnyTransition {
        guard !reduceMotion else { return .identity }

        let leading: CGFloat = direction == .leftToRight ? -1 : 1
        let arrival = AnyTransition.offset(x: outgoing ? leading * 24 : 0, y: outgoing ? 72 : 8)
            .combined(with: .scale(scale: 0.96, anchor: outgoing ? .bottomTrailing : .bottomLeading))
            .combined(with: .opacity)

        return .asymmetric(insertion: arrival, removal: .opacity)
    }

    private var composer: some View {
        MessageComposer(draft: draft, api: api, responding: responding, tint: tint)
            .id(ObjectIdentifier(draft))
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
    }

    private func select(_ chat: Conversation, created: Bool) {
        compactColumn = .detail
        guard chat.id != current?.id else {
            current = chat
            return
        }

        if let current, !draft.text.isEmpty { drafts[current.id] = draft }
        draft = drafts.removeValue(forKey: chat.id) ?? MessageDraft()
        draft.focusOnOpen = created
        api = nil
        messages = []
        responding = false
        connectionError = nil
        current = chat
    }

    private func receive(_ snapshot: Snapshot, from client: ChatAPI) {
        let animation = api == nil ? nil : movement
        if api == nil {
            api = client
            connectionError = nil
        }

        if let title = snapshot.title, title != current?.title { current?.title = title }
        withAnimation(animation) {
            messages = snapshot.messages
            responding = snapshot.status == "responding"
        }
    }

    private func listen(nerdMode: Bool) async {
        api = nil
        connectionError = nil
        var delay = 1

        while !Task.isCancelled {
            do {
                guard let id = current?.id else {
                    let chats = try await ChatAPI.conversations(connection)
                    try Task.checkCancellation()
                    current = chats.first
                    return
                }

                let client = ChatAPI(connection: connection, id: id)
                try await client.listen(nerdMode: nerdMode) { snapshot in
                    guard !Task.isCancelled, current?.id == id, self.nerdMode == nerdMode else { return }

                    delay = 1
                    receive(snapshot, from: client)
                }
            } catch {
                guard !Task.isCancelled else { return }

                api = nil
                connectionError = error as? ChatError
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
        .accessibilityLabel("Clef is typing")
    }
}

private struct Bubble: View {
    let message: Snapshot.Message
    let tint: ChatTint

    var body: some View {
        let outgoing = message.role == "user"
        let content = outgoing ? AttributedString(message.text) : .reply(message.text)

        VStack(alignment: .leading, spacing: 4) {
            if !message.text.isEmpty {
                Text(content)
                    .textSelection(.enabled)
            }

            if message.state == "error" {
                Text("Clef couldn’t finish this reply.").font(.footnote)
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
        .accessibilityLabel(outgoing ? "You" : "Clef")
        .accessibilityValue(Text((message.state == "error" ? "Incomplete reply. " : "") + String(content.characters)))
        .frame(maxWidth: .infinity, alignment: outgoing ? .trailing : .leading)
        .padding(outgoing ? .leading : .trailing, 48)
    }
}
