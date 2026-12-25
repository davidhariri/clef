import SwiftUI

struct AgentsView: View {
    let connection: Connection
    let current: Conversation?
    let lastMessageID: String?
    @Binding var agents: [Conversation]
    let select: (Conversation, Bool) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @State private var loadID: UUID?
    @State private var saving = false
    @State private var error: String?
    @State private var naming = false
    @State private var renaming: Conversation?
    @State private var deleting: Conversation?
    @State private var name = ""

    var body: some View {
        List(agents) { agent in
            row(agent)
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 8, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(sidebarColor)
        .disabled(saving)
        .overlay {
            if agents.isEmpty && loading { ProgressView("Loading agents") }
            if saving { ProgressView("Saving") }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New Agent", systemImage: "person.badge.plus") {
                    name = ""
                    renaming = nil
                    naming = true
                }
                .disabled(loading || saving || agents.isEmpty)
            }
        }
        .task(id: refreshID) {
            guard phase == .active, current != nil else { return }
            await load()

            while !Task.isCancelled && agents.contains(where: { $0.status == "responding" && $0.id != current?.id }) {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await load()
            }
        }
        .refreshable { await load() }
        .alert(renaming == nil ? "New Agent" : "Rename Agent", isPresented: $naming) {
            TextField("Agent name", text: $name)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button(renaming == nil ? "Create" : "Save") {
                guard let title = validatedName else { return }
                Task { [renaming] in await saveName(title, for: renaming) }
            }
            .disabled(validatedName == nil)
        } message: {
            Text("Enter a name up to 80 characters long.")
        }
        .alert("Delete Agent?", isPresented: Binding(
            get: { deleting != nil },
            set: { if !$0 { deleting = nil } }
        ), presenting: deleting) { agent in
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await delete(agent) }
            }
        } message: { agent in
            Text("This removes “\(agent.name)” from Clef on all devices. The server keeps the history and instructions.")
        }
        .alert("Couldn’t update agents", isPresented: Binding(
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
        guard (1...80).contains(title.utf16.count), !title.contains(where: \.isNewline) else { return nil }

        return title
    }

    private func row(_ agent: Conversation) -> some View {
        let selected = agent.id == current?.id

        return Button {
            select(agent, false)
        } label: {
            HStack(spacing: 12) {
                AgentAvatar(agent: agent, size: 42)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: agent.name).font(.headline).lineLimit(1)
                    Group {
                        if agent.status == "responding" {
                            Text("Typing…")
                        } else if let preview = agent.lastMessage, !preview.isEmpty {
                            Text(verbatim: String(AttributedString.reply(preview).characters)).lineLimit(2)
                        }
                    }
                    .foregroundStyle(selected ? .primary : .secondary)
                    .opacity(selected ? 0.75 : 1)
                }
                .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(RoundedRectangle(cornerRadius: 16).fill(selected ? Color(.systemFill) : .clear))
        .listRowSeparator(selected ? .hidden : .automatic)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Delete", systemImage: "trash") { deleting = agent }
                .tint(.red)
                .disabled(loading)

            Button("Rename", systemImage: "pencil") {
                name = agent.name
                renaming = agent
                naming = true
            }
            .tint(.blue)
            .disabled(loading)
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
            agents = result
        } catch {
            if !Task.isCancelled && agents.isEmpty { self.error = error.localizedDescription }
        }
    }

    private func saveName(_ title: String, for agent: Conversation?) async {
        guard !saving else { return }

        loadID = nil
        saving = true
        defer { saving = false }

        do {
            if let agent {
                let updated = try await ChatAPI(connection: connection, id: agent.id).rename(title)
                guard let index = agents.firstIndex(where: { $0.id == agent.id }) else { return }
                agents[index] = updated
            } else {
                let created = try await ChatAPI.create(connection, title: title)
                agents.insert(created, at: 0)
                select(created, true)
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete(_ agent: Conversation) async {
        guard !saving else { return }

        loadID = nil
        saving = true
        defer { saving = false }

        do {
            agents = try await ChatAPI(connection: connection, id: agent.id).delete()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
