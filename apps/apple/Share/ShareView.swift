import SwiftUI

struct ShareView: View {
    @State var draft: ShareDraft
    let finish: (Bool) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if draft.connected { content } else { disconnected }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.surface)
            .navigationTitle("Send to Agent")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { finish(false) }
                }
                ToolbarItem(placement: .confirmationAction) { sendButton }
            }
        }
        .tint(Color.brand)
        .task { await draft.load() }
        .alert("Couldn’t send message", isPresented: Binding(
            get: { draft.sendError != nil },
            set: { if !$0 { draft.sendError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(draft.sendError ?? "")
        }
    }

    @ViewBuilder
    private var content: some View {
        switch draft.state {
        case .loading:
            ProgressView()
        case .failed(let reason):
            ContentUnavailableView {
                Label("Couldn’t share", systemImage: "exclamationmark.bubble")
            } description: {
                Text(reason)
            } actions: {
                Button("Try Again") { Task { await draft.load() } }.prominentButton()
            }
        case .ready, .sending:
            form.disabled(draft.sending)
        }
    }

    private var form: some View {
        SettingsForm {
            Section {
                SharedItems(content: draft.content)
                TextField("Add a message", text: $draft.note, axis: .vertical)
                    .lineLimit(1...5)
            }

            Section("Send to") {
                ForEach(draft.agents) { row($0) }
            }
        }
    }

    private var disconnected: some View {
        ContentUnavailableView {
            Label("Not connected", systemImage: "network.slash")
        } description: {
            Text("Open Homeward and connect to your server. Then share again.")
        }
    }

    @ViewBuilder
    private var sendButton: some View {
        if draft.sending {
            ProgressView()
        } else {
            Button("Send") {
                Task { if await draft.send() { finish(true) } }
            }
            .disabled(!draft.canSend)
        }
    }

    private func row(_ agent: Conversation) -> some View {
        let selected = draft.selection == agent.id

        return Button { draft.selection = agent.id } label: {
            HStack(spacing: 12) {
                AgentAvatar(agent: agent, size: 40)
                Text(verbatim: agent.name).font(.headline).lineLimit(1)
                Spacer(minLength: 0)
                if selected {
                    Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct SharedItems: View {
    let content: SharedContent

    var body: some View {
        if !content.files.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 10) {
                    ForEach(content.files) { file($0) }
                }
            }
            .scrollIndicators(.hidden)
        }
        ForEach(content.texts, id: \.self) { Text(verbatim: $0).lineLimit(4) }
        ForEach(content.links, id: \.self) { url in
            Label {
                Text(verbatim: url.absoluteString).lineLimit(2)
            } icon: {
                Image(systemName: "link").foregroundStyle(Color.brand)
            }
        }
    }

    @ViewBuilder
    private func file(_ file: MessageAttachment) -> some View {
        if let thumbnail = file.thumbnail {
            Image(decorative: thumbnail, scale: 1)
                .resizable()
                .scaledToFill()
                .frame(width: 72, height: 72)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityElement()
                .accessibilityLabel(file.name)
        } else {
            Label(file.name, systemImage: "doc.text")
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(height: 72)
                .background(Color.incomingBubble, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }
}
