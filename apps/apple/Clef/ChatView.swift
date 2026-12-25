import SwiftUI

struct ChatView: View {
    let connection: Connection
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    @State private var composerHeight: CGFloat = 0
    @State private var settings = false
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var status: String?
    @State private var responding = false

    var body: some View {
        NavigationStack {
            conversation
                .navigationTitle("Clef")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Connection", systemImage: "gearshape") { settings = true }
                    }
                }
                .sheet(isPresented: $settings) {
                    ConnectionView(current: connection, connected: connected)
                }
        }
        .task(id: api != nil) {
            if api != nil { await connection.remember() }
        }
        .task(id: phase == .active) {
            guard phase == .active else { return }
            await listen()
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
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(messages) { message in
                        Bubble(message: message)
                            .transition(entrance(outgoing: message.role == "user"))
                    }

                    if responding {
                        TypingIndicator()
                            .transition(.asymmetric(insertion: .opacity.animation(movement?.delay(0.1)), removal: .opacity))
                    }

                    Color.clear.frame(height: 1).id("bottom")
                }
                .frame(maxWidth: readingWidth)
                .frame(maxWidth: .infinity)
                .padding(.horizontal)
                .padding(.vertical, 8)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: responding ? "typing" : messages.last?.id) {
                reader.scrollTo("bottom", anchor: .bottom)
            }
        }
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
        MessageComposer(api: api, status: status, responding: responding)
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
    }

    private func listen() async {
        api = nil
        status = "Connecting…"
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
                        status = nil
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
                status = (error as? ChatError)?.errorDescription ?? "Reconnecting…"
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }
}

extension Color {
    static let sendBlue = Color(red: 0.02, green: 0.38, blue: 0.83)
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
        .frame(minHeight: 40)
        .background(Color(.systemGray6), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Clef is typing")
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct Bubble: View {
    let message: Snapshot.Message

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
        .foregroundStyle(outgoing ? Color.white : .primary)
        .background(
            outgoing ? Color.sendBlue : Color(.systemGray6),
            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel(outgoing ? "You" : "Clef")
        .accessibilityValue(message.state == "error" ? "Incomplete reply. " + message.text : message.text)
        .frame(maxWidth: .infinity, alignment: outgoing ? .trailing : .leading)
        .padding(outgoing ? .leading : .trailing, 48)
    }
}
