import SwiftUI

struct ChatView: View {
    @Bindable var chat: ChatSession
    let openSettings: () -> Void
    let openConnections: () -> Void
    let openAgentSettings: ([AgentSettingsPage]) -> Void

    var body: some View {
        ChatLayout(chat: chat, openConnections: openConnections, openAgentSettings: openAgentSettings)
            #if os(macOS)
            .homewardText()
            #endif
            .modifier(BubbleFlights())
            .pageBackground()
            .navigationTitle(chat.agentName)
            .toolbarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            #if os(macOS)
            .toolbar(removing: .title)
            .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
            .dropDestination(for: URL.self) { files, _ in
                chat.draft.attachments.add(files.filter(\.isFileURL))
                return true
            }
            #endif
            .sheet(item: $chat.links) { LinkSheet(links: $0, api: chat.api) }
            .sheet(item: $chat.activityDetail) { detail in
                if let row = TranscriptRow.make(chat.messages).first(where: { $0.id == detail.id }) {
                    switch row {
                    case .message(let message, _): ActivitySheet(messages: [message])
                    case .activity(let group, _): ActivitySheet(messages: group.messages)
                    }
                }
            }
            #if os(iOS)
            .modifier(LinkBrowser(page: $chat.page))
            #endif
    }

    #if os(macOS)
    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .navigation) { agentTitle }
        ToolbarSpacer(.flexible)
        if let work = chat.activeWork {
            ToolbarItem(placement: .primaryAction) { workMenu(work) }
        }
        ToolbarItem(placement: .primaryAction) {
            Button("Agent Settings", systemImage: "info.circle") { openAgentSettings([]) }
                .disabled(chat.agent == nil || chat.server.unreachable)
        }
    }

    private var agentTitle: some View {
        HStack(spacing: 8) {
            if let agent = chat.agent { AgentAvatar(agent: agent, size: 32) }
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: chat.agentName).font(.headline).lineLimit(1)
                if let label = chat.status {
                    Text(label).font(.caption).foregroundStyle(Color.quiet).lineLimit(1)
                }
            }
            activity
        }
        .padding(.leading, 4)
        .padding(.trailing, 12)
        .homewardText()
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isHeader)
    }
    #else
    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) { agentButton }
        if let work = chat.activeWork {
            ToolbarItem(placement: .primaryAction) { workMenu(work) }
        }
    }

    private var agentButton: some View {
        Button { openAgentSettings([]) } label: {
            HStack(spacing: 8) {
                if let agent = chat.agent { AgentAvatar(agent: agent, size: 32) }
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: chat.agentName)
                        .font(.headline)
                        .lineLimit(1)
                    if let label = chat.status {
                        Text(label)
                            .font(.caption)
                            .foregroundStyle(Color.quiet)
                            .lineLimit(1)
                    }
                }
            }
            .padding(.leading, 8)
            .padding(.trailing, 16)
            .frame(minHeight: targetSize)
            .modifier(TitleGlass())
        }
        .buttonStyle(.plain)
        .disabled(chat.agent == nil || chat.server.unreachable)
        .accessibilityLabel("\(chat.agentName), agent settings")
        .accessibilityValue(chat.status ?? "")
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, 30)
        .overlay(alignment: .trailing) { activity.frame(width: 22) }
    }
    #endif

    private func workMenu(_ work: ChatSession.BackgroundWork) -> some View {
        Menu {
            Section("Stops replies and background work in this chat.") {
                Button("Stop All Work", systemImage: "stop.circle", role: .destructive) {
                    chat.stopAll(work.id)
                }
            }
        } label: {
            Image(systemName: "stop.circle")
        }
        .disabled(work.stop == .stopping)
        .accessibilityLabel("Stop all work")
    }

    @ViewBuilder
    private var activity: some View {
        if chat.server.error == .unauthorized {
            Button { openSettings() } label: {
                Image(systemName: "exclamationmark.triangle")
            }
            .accessibilityLabel("Check access token in Settings")
        } else if chat.api == nil && !chat.server.paused {
            DelayedProgress(size: .small, delay: .milliseconds(600))
                .accessibilityLabel(chat.messages.isEmpty ? "Connecting" : "Reconnecting")
        }
    }
}

#if os(iOS)
private struct TitleGlass: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
                .contentShape(Capsule())
                .background { Color.clear.glassEffect(.regular.interactive(), in: Capsule()) }
        } else {
            content.contentShape(Rectangle())
        }
    }
}
#endif

private struct ChatLayout: View {
    @Bindable var chat: ChatSession
    let openConnections: () -> Void
    let openAgentSettings: ([AgentSettingsPage]) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var readingWidth = transcriptWidth

    #if os(macOS)
    var body: some View {
        transcript(bottom: chat.motion.height)
            .overlay(alignment: .top) { topFade }
            .overlay(alignment: .bottom) { composer }
    }

    private var topFade: some View {
        Color.clear
            .frame(height: 16)
            .background {
                ZStack {
                    Rectangle().fill(.ultraThinMaterial)
                    Color.surface.opacity(0.7)
                }
                .mask {
                    LinearGradient(stops: [.init(color: .black, location: 0.3), .init(color: .clear, location: 1)],
                                   startPoint: .top, endPoint: .bottom)
                }
                .ignoresSafeArea(edges: .top)
            }
            .allowsHitTesting(false)
    }
    #else
    var body: some View {
        if #available(iOS 27.1, *) {
            GeometryReader { geometry in
                let stacked = geometry.reservedRegions(kind: .division).isEmpty

                ArrangementView {
                    composer.frame(maxHeight: .infinity, alignment: .bottom)
                } secondary: {
                    transcript(bottom: stacked ? chat.motion.height : 0)
                }
                .arrangementViewStyle(.overlay)
            }
        } else if #available(iOS 26, *) {
            transcript(bottom: chat.motion.height).overlay(alignment: .bottom) { composer }
        } else {
            GeometryReader { geometry in
                transcript(bottom: chat.motion.height + geometry.safeAreaInsets.bottom)
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottom) { composer }
            }
        }
    }
    #endif

    private func transcript(bottom: CGFloat) -> some View {
        Transcript(chat: chat, bottom: bottom, openAgentSettings: openAgentSettings, openConnections: openConnections)
    }

    @ViewBuilder
    private var composer: some View {
        if chat.server.paused {
            Color.clear.frame(height: chat.motion.height)
        } else {
            MessageComposer(draft: chat.draft, api: chat.api, waiting: chat.server.unreachable, agents: chat.server.agents.filter { $0.id != chat.agentID },
                            tint: chat.tint, motion: $chat.motion)
                .id(ObjectIdentifier(chat.draft))
                .frame(maxWidth: readingWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, transcriptMargin)
                .padding(.vertical, 8)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    withAnimation(chat.motion.height == 0 || reduceMotion ? nil : .messageMovement) {
                        chat.motion.measure(height, empty: chat.draft.text.isEmpty && chat.draft.attachments.files.isEmpty)
                    }
                }
        }
    }
}
