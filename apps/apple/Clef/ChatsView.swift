import SwiftUI

struct ChatsView: View {
    let connection: Connection
    let current: Conversation?
    let lastMessageID: String?
    @Binding var chats: [Conversation]
    let select: (Conversation, Bool) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @State private var loadID: UUID?
    @State private var saving = false
    @State private var error: String?
    @State private var renaming: Conversation?
    @State private var deleting: Conversation?
    @State private var name = ""

    var body: some View {
        List(chats) { chat in
            row(chat)
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 8, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(sidebarColor)
        .disabled(saving)
        .overlay {
            if chats.isEmpty && loading { ProgressView("Loading chats") }
            if saving { ProgressView("Saving") }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New Chat", systemImage: "square.and.pencil") {
                    Task { await create() }
                }
                .disabled(loading || saving || chats.first?.title == nil)
            }
        }
        .task(id: refreshID) {
            guard phase == .active, current != nil else { return }
            await load()

            while !Task.isCancelled && chats.contains(where: { $0.status == "responding" && $0.id != current?.id }) {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await load()
            }
        }
        .refreshable { await load() }
        .alert("Rename Chat", isPresented: Binding(
            get: { renaming != nil },
            set: { if !$0 { renaming = nil } }
        ), presenting: renaming) { chat in
            TextField("Chat name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                guard let title = validatedName else { return }
                Task { await rename(chat, to: title) }
            }
            .disabled(validatedName == nil)
        } message: { _ in
            Text("Enter a name up to 80 characters long.")
        }
        .alert("Delete Chat?", isPresented: Binding(
            get: { deleting != nil },
            set: { if !$0 { deleting = nil } }
        ), presenting: deleting) { chat in
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await delete(chat) }
            }
        } message: { chat in
            Text("This removes “\(chat.name)” from Clef on all devices. The server keeps a copy of the history.")
        }
        .alert("Couldn’t update chats", isPresented: Binding(
            get: { error != nil },
            set: { if !$0 { error = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(error ?? "")
        }
    }

    private var sidebarColor: Color {
        scheme == .dark ? Color(.systemGray6) : Color(.displayP3, red: 235 / 255, green: 238 / 255, blue: 242 / 255)
    }

    private var loading: Bool { loadID != nil }

    private var refreshID: String {
        [current?.id, current?.title, lastMessageID, phase == .active ? "active" : nil]
            .compactMap { $0 }.joined(separator: ":")
    }

    private var validatedName: String? {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return (1...80).contains(title.utf16.count) ? title : nil
    }

    private func row(_ chat: Conversation) -> some View {
        let selected = chat.id == current?.id

        return Button {
            select(chat, false)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: chat.name).font(.headline).lineLimit(1)
                Group {
                    if chat.status == "responding" {
                        Text("Clef is typing…")
                    } else if let preview = chat.lastMessage, !preview.isEmpty {
                        Text(verbatim: String(AttributedString.reply(preview).characters)).lineLimit(2)
                    }
                }
                .foregroundStyle(selected ? .primary : .secondary)
                .opacity(selected ? 0.75 : 1)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(RoundedRectangle(cornerRadius: 16).fill(selected ? Color(.systemFill) : .clear))
        .listRowSeparator(selected ? .hidden : .automatic)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Delete", systemImage: "trash") { deleting = chat }
                .tint(.red)
                .disabled(loading)

            if chat.title != nil {
                Button("Rename", systemImage: "pencil") {
                    name = chat.name
                    renaming = chat
                }
                .tint(.blue)
                .disabled(loading)
            }
        }
    }

    private func load() async {
        guard !saving else { return }

        let id = UUID()
        loadID = id
        defer { if loadID == id { loadID = nil } }

        do {
            let result = try await ChatAPI.conversations(connection)
            guard !Task.isCancelled, loadID == id else { return }
            chats = result
        } catch {
            if !Task.isCancelled && chats.isEmpty { self.error = error.localizedDescription }
        }
    }

    private func create() async {
        guard !saving else { return }

        saving = true
        defer { saving = false }

        do {
            let chat = try await ChatAPI.create(connection)
            chats.insert(chat, at: 0)
            select(chat, true)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func rename(_ chat: Conversation, to title: String) async {
        guard !saving, !loading else { return }

        saving = true
        defer { saving = false }

        do {
            let updated = try await ChatAPI(connection: connection, id: chat.id).rename(title)
            guard let index = chats.firstIndex(where: { $0.id == chat.id }) else { return }
            chats[index] = updated
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete(_ chat: Conversation) async {
        guard !saving else { return }

        loadID = nil
        saving = true
        defer { saving = false }

        do {
            chats = try await ChatAPI(connection: connection, id: chat.id).delete()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
