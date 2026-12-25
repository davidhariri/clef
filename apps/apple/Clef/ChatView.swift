import SwiftUI

struct ChatView: View {
    let connection: Connection
    let connected: (Connection) -> Void
    @Environment(\.scenePhase) private var phase
    @ScaledMetric(relativeTo: .body) private var readingWidth = 720
    @State private var composerHeight: CGFloat = 0
    @State private var settings = false
    @State private var messages: [Snapshot.Message] = []
    @State private var api: ChatAPI?
    @State private var status: String?
    @State private var responding = false
    @State private var sending = false
    @State private var draft = ""
    @State private var sendError: String?
    @State private var sendKey = UUID()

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
        } else {
            transcript.safeAreaInset(edge: .bottom, spacing: 0) { composer }
        }
    }

    private var transcript: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 6) {
                    ForEach(messages) { message in
                        Bubble(message: message)
                    }

                    if responding {
                        Image(systemName: "ellipsis")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                            .padding(12)
                            .background(Color(.secondarySystemBackground), in: Capsule())
                            .accessibilityLabel("Clef is typing")
                            .frame(maxWidth: .infinity, alignment: .leading)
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
            .onChange(of: messages.last?.id) { reader.scrollTo("bottom", anchor: .bottom) }
            .onChange(of: responding) { reader.scrollTo("bottom", anchor: .bottom) }
        }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if let note = sendError ?? status {
                Text(note).font(.footnote).foregroundStyle(.secondary)
            }

            HStack(alignment: .bottom, spacing: 4) {
                TextField("Message", text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .padding(.vertical, 12)
                    .disabled(sending)
                    .onChange(of: draft) {
                        sendKey = UUID()
                        sendError = nil
                    }

                Button {
                    Task { await send() }
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 33))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Send")
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(api == nil || sending || responding || text.isEmpty)
            }
            .padding(.leading, 16)
            .background(.background, in: RoundedRectangle(cornerRadius: 23))
            .overlay(RoundedRectangle(cornerRadius: 23).strokeBorder(.quaternary))
        }
        .frame(maxWidth: readingWidth)
        .frame(maxWidth: .infinity)
        .padding(.horizontal)
        .padding(.vertical, 6)
        .background(.bar)
    }

    private var text: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func send() async {
        guard let api, !sending, !responding, !text.isEmpty else { return }

        sending = true
        sendError = nil
        defer { sending = false }

        do {
            try await api.send(text, key: sendKey)
            draft = ""
        } catch {
            sendError = (error as? ChatError)?.errorDescription ?? "Send not confirmed. Tap Send to retry."
        }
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
                    if api == nil {
                        api = client
                        status = nil
                    }

                    messages = snapshot.messages
                    responding = snapshot.status == "responding"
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
        .padding(.vertical, 9)
        .foregroundStyle(outgoing ? Color.white : .primary)
        .background(outgoing ? Color(red: 0.02, green: 0.38, blue: 0.83) : Color(.secondarySystemBackground),
                    in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(outgoing ? "You" : "Clef")
        .accessibilityValue(message.state == "error" ? "Incomplete reply. " + message.text : message.text)
        .frame(maxWidth: .infinity, alignment: outgoing ? .trailing : .leading)
        .padding(outgoing ? .leading : .trailing, 42)
    }
}
