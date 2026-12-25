import SwiftUI

struct ChatView: View {
    let connection: Connection
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    @Environment(\.colorScheme) private var scheme
    @AppStorage("chatTint") private var tint = ChatTint.blue
    @State private var composerHeight: CGFloat = 0
    @State private var settings = false
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var connectionError: ChatError?
    @State private var responding = false

    var body: some View {
        NavigationStack {
            conversation
                .navigationTitle("Clef")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        Text("Clef")
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                            .padding(.horizontal, 30)
                            .overlay(alignment: .trailing) { activity.frame(width: 22) }
                    }

                    ToolbarItem(placement: .primaryAction) {
                        Button("Settings", systemImage: "gearshape") { settings = true }
                    }
                }
                .sheet(isPresented: $settings) {
                    ConnectionView(current: connection, tint: $tint.color, notice: connectionError, connected: connected)
                }
        }
        .tint(tint.accent(in: scheme))
        .task(id: api != nil) {
            if api != nil { await connection.remember() }
        }
        .task(id: phase == .active) {
            guard phase == .active else { return }
            await listen()
        }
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
        } else if responding {
            TypingIndicator()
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
                    Bubble(message: message, tint: tint)
                        .transition(entrance(outgoing: message.role == "user"))
                }
            }
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal)
            .padding(.vertical, 8)
        }
        .defaultScrollAnchor(.bottom)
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
        MessageComposer(api: api, responding: responding, tint: tint)
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
    }

    private func listen() async {
        api = nil
        connectionError = nil
        var delay = 1

        while !Task.isCancelled {
            do {
                let client = try await ChatAPI.open(connection)
                try await client.listen { snapshot in
                    guard !Task.isCancelled else { return }

                    delay = 1
                    let animation = api == nil ? nil : movement
                    if api == nil {
                        api = client
                        connectionError = nil
                    }

                    withAnimation(animation) {
                        messages = snapshot.messages
                        responding = snapshot.status == "responding"
                    }
                }
            } catch {
                guard !Task.isCancelled else { return }

                api = nil
                responding = false
                connectionError = error as? ChatError
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }
}

private struct TypingIndicator: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3) { index in
                Circle()
                    .fill(.secondary)
                    .frame(width: 5, height: 5)
                    .opacity(pulse || reduceMotion ? 1 : 0.42)
                    .animation(
                        reduceMotion ? nil : .easeInOut(duration: 0.48).repeatForever().delay(0.14 * Double(index)),
                        value: pulse
                    )
            }
        }
        .onChange(of: reduceMotion, initial: true) { pulse = !reduceMotion }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Clef is typing")
    }
}

private struct Bubble: View {
    let message: Snapshot.Message
    let tint: ChatTint

    var body: some View {
        let outgoing = message.role == "user"
        VStack(alignment: .leading, spacing: 4) {
            if !message.text.isEmpty {
                Text(verbatim: message.text)
                    .textSelection(.enabled)
            }

            if message.state == "error" {
                Text("Clef couldn’t finish this reply.").font(.footnote)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .foregroundStyle(outgoing ? tint.foreground : .primary)
        .background(
            outgoing ? tint.color : Color(.systemGray6),
            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel(outgoing ? "You" : "Clef")
        .accessibilityValue(message.state == "error" ? "Incomplete reply. " + message.text : message.text)
        .frame(maxWidth: .infinity, alignment: outgoing ? .trailing : .leading)
        .padding(outgoing ? .leading : .trailing, 48)
    }
}
