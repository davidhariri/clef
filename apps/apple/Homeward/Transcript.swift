import SwiftUI

struct Transcript: View {
    let chat: ChatSession
    let bottom: CGFloat
    let openAgentSettings: ([AgentSettingsPage]) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var readingWidth = transcriptWidth

    var body: some View {
        let rows = chat.messages + chat.draft.pending.map(\.message)
        let receipt = chat.draft.pending.last { $0.delivery == .accepted || $0.delivery == .queued }?.message
            ?? chat.messages.last { $0.isMine }

        return ScrollViewReader { proxy in
            history(rows, receipt: chat.isShared ? nil : receipt)
                .task(id: chat.highlighted) {
                    guard let highlighted = chat.highlighted else { return }
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
                        proxy.scrollTo(highlighted, anchor: .center)
                    }
                    do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) { chat.highlighted = nil }
                }
        }
    }

    private func history(_ rows: [Snapshot.Message], receipt: Snapshot.Message?) -> some View {
        let presented = TranscriptRow.make(rows)
        #if os(macOS)
        let split = presented.count
        #else
        let split = presented.firstIndex { $0.end > chat.historyCount } ?? presented.count
        #endif
        let runs = AuthorRuns(chat.isShared ? rows : [])
        let typing = chat.responding && rows.last(where: \.isIncoming)?.isFinalReply != true
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                transcriptRows(presented.prefix(split), receipt: receipt, runs: runs)
                #if os(macOS)
                if typing { typingRow(named: runs.last != .agent) }
                #else
                VStack(alignment: .leading, spacing: 10) {
                    transcriptRows(presented.dropFirst(split), receipt: receipt, runs: runs)
                    if typing { typingRow(named: runs.last != .agent) }
                }
                #endif
            }
            .frame(maxWidth: readingWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, transcriptMargin)
            .padding(.vertical, 8)
            .padding(.bottom, bottom)
        }
        #if os(iOS)
        .modifier(SoftTopEdge())
        #endif
        .defaultScrollAnchor(.bottom)
        .contentMargins(.bottom, bottom, for: .scrollIndicators)
        .modifier(TranscriptLift(replying: chat.draft.reply != nil, navigating: chat.highlighted != nil, bottom: bottom))
        .opacity(chat.draft.reply == nil ? 1 : 0)
        .allowsHitTesting(chat.draft.reply == nil)
        .accessibilityHidden(chat.draft.reply != nil)
        .overlay {
            if chat.server.unreachable, rows.isEmpty {
                ContentUnavailableView("Not Loaded Yet", systemImage: "bubble.left.and.bubble.right",
                                       description: Text("This chat will appear when Homeward reconnects."))
                    .padding(.bottom, bottom)
            }
        }
        .overlay {
            if let reply = chat.draft.reply {
                ReplyFocus(message: reply, agentName: chat.agentName, tint: chat.tint, draft: chat.draft, api: chat.api) {
                    withAnimation(movement) { chat.draft.reply = nil }
                }
                .frame(maxWidth: readingWidth)
                .padding(.bottom, bottom)
                .transition(.opacity)
            }
        }
        .id(chat.agentID)
        .scrollDismissesKeyboard(.interactively)
    }

    private func typingRow(named: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if chat.isShared, named, chat.api != nil { AuthorName(name: chat.agentName) }
            Color.clear.frame(height: minimumReplyHeight)
                .overlay(alignment: .leading) {
                    if chat.api != nil { TypingIndicator(agentName: chat.agentName) }
                }
        }
        .modifier(AuthorColumn(shown: chat.isShared) {
            if let agent = chat.agent, chat.api != nil { AgentAvatar(agent: agent, size: authorSize) }
        })
        .transition(.identity)
    }

    private func transcriptRows(_ rows: ArraySlice<TranscriptRow>, receipt: Snapshot.Message?, runs: AuthorRuns) -> some View {
        ForEach(rows) { row in
            VStack(alignment: .leading, spacing: 0) { content(row, receipt: receipt, runs: runs) }
                #if os(macOS)
                .geometryGroup()
                #endif
                .transition(transition(row))
        }
    }

    private func transition(_ row: TranscriptRow) -> AnyTransition {
        guard case .message(let message, _) = row, message.isChat, message.id == chat.openingReply else { return .identity }
        return .replyExpansion(toEdge: message.rich?.links.isEmpty == false)
    }

    @ViewBuilder
    private func content(_ row: TranscriptRow, receipt: Snapshot.Message?, runs: AuthorRuns) -> some View {
        switch row {
        case .message(let message, _):
            if message.isChat {
                if chat.isShared, !message.isMine {
                    VStack(alignment: .leading, spacing: 4) {
                        if runs.first.contains(message.displayID) {
                            AuthorName(name: message.author(agent: chat.agentName))
                        }
                        chatRow(message, showReceipt: false)
                    }
                    .modifier(AuthorColumn(shown: true) {
                        if runs.final.contains(message.displayID) { avatar(of: message) }
                    })
                } else {
                    chatRow(message, showReceipt: message.displayID == receipt?.displayID)
                }
            } else if message.isRoutine {
                RoutineLabel(name: message.text) {
                    openAgentSettings(AgentSettingsPage.path(to: message.routineId))
                }
            } else if message.isSetting {
                SettingChange(message: message) {
                    openAgentSettings(message.isConnectionChange ? [.connections] : [])
                }
                .task {
                    if message.isConnectionChange, let api = chat.api { await chat.server.refreshConnections(of: api.id) }
                }
            } else if let sent = message.agent {
                let agent = chat.server.agent(sent.id)
                let reference = currentName(sent)
                if message.role == "fromAgent" {
                    IncomingAgentMessage(text: message.text, reference: reference, agent: agent) { chat.select($0.id) }
                } else {
                    ContactedAgent(reference: reference, agent: agent) { chat.select($0.id) }
                }
            } else {
                ActivityRow(row: row) { chat.activityDetail = $0 }
            }
        case .activity:
            ActivityRow(row: row) { chat.activityDetail = $0 }
        }
    }

    @ViewBuilder
    private func avatar(of message: Snapshot.Message) -> some View {
        if let person = message.from {
            PersonAvatar(name: person.name, size: authorSize)
        } else if let agent = chat.agent {
            AgentAvatar(agent: agent, size: authorSize)
        }
    }

    private func currentName(_ reference: AgentReference) -> AgentReference {
        AgentReference(id: reference.id, name: chat.server.agent(reference.id)?.name ?? reference.name)
    }

    private func chatRow(_ message: Snapshot.Message, showReceipt: Bool) -> some View {
        let outgoing = message.isMine
        let manages = chat.agent?.isManaged != false

        return VStack(alignment: outgoing ? .trailing : .leading, spacing: 4) {
            if let id = message.replyTo, let original = chat.messages.first(where: { $0.id == id && $0.isChat }) {
                QuotedMessage(original: original, agentName: chat.agentName) { chat.highlighted = original.displayID }
                    .frame(maxWidth: bubbleWidth, alignment: outgoing ? .trailing : .leading)
                    .padding(outgoing ? .leading : .trailing, 64)
            }

            MessageBubble(message: message, agentName: chat.agentName, tint: chat.tint, draft: chat.draft,
                          api: chat.api, highlighted: message.displayID == chat.highlighted, origin: chat.motion.departures[message.displayID]) { [chat] in chat.links = $0 }

            if let rich = message.rich, message.role == "assistant", message.state == "complete" {
                RichReplyView(reply: rich, draft: chat.draft, message: message, latest: message.id == chat.openQuestion,
                              shared: chat.isShared, api: chat.api)
            }

            if let id = message.routineId, !outgoing, manages, message.state == "complete" {
                RoutineReview(api: chat.api, id: id)
                    .padding(.trailing, bubbleGutter)
            }

            if let request = message.secretRequest, !outgoing, manages, message.state == "complete" {
                AddRequestedSecret(api: chat.api, request: request)
                    .padding(.trailing, bubbleGutter)
            }

            if let offer = message.connection, !outgoing, manages, message.state == "complete" {
                ConnectionCard(offer: offer, entry: message.id, agent: chat.agentID, api: chat.api, server: chat.server)
                    .padding(.trailing, bubbleGutter)
            }

            if let agent = message.agent, message.state == "complete" {
                Text("Sent to \(currentName(agent).name)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(Color.quiet)
                    .padding(.leading, bubblePadding.leading)
            }

            if showReceipt {
                let queued = chat.draft.pending.contains { $0.message.displayID == message.displayID && $0.delivery == .queued }
                Text(message.delivery == "seen" ? "Seen" : "Delivered")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(Color.quiet)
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

}

#if os(iOS)
private struct SoftTopEdge: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.scrollEdgeEffectStyle(.soft, for: .top)
        } else {
            content
        }
    }
}
#endif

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
                            .modifier(GlassCircle())
                            .frame(width: targetSize, height: targetSize)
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
        .background(Color.incomingBubble, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agentName) is typing")
    }
}
