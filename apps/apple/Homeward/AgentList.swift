import SwiftUI

@MainActor @Observable
final class AgentEditor {
    var naming = false
    var name = ""
    var deleting: Conversation?
    var configuring: Conversation?
    var pairing = false
    var error: String?
    private(set) var renaming: Conversation?
    private(set) var settingsPath: [AgentSettingsPage] = []

    var title: String? {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...80).contains(title.utf16.count), !title.contains(where: \.isNewline) else { return nil }

        return title
    }

    func create() {
        name = ""
        renaming = nil
        naming = true
    }

    func rename(_ agent: Conversation) {
        name = agent.name
        renaming = agent
        naming = true
    }

    func togglePin(_ agent: Conversation, on server: Server) {
        let pinned = server.pinnedAgents.map(\.id)
        pin(pinned.contains(agent.id) ? pinned.filter { $0 != agent.id } : pinned + [agent.id], on: server)
    }

    func pin(_ ids: [String], on server: Server) {
        Task {
            do { try await server.pin(ids) } catch { self.error = error.localizedDescription }
        }
    }

    func configure(_ agent: Conversation?, path: [AgentSettingsPage] = []) {
        settingsPath = path
        configuring = agent
    }
}

struct AgentList: View {
    let server: Server
    @Bindable var editor: AgentEditor
    @Binding var selection: String?
    let open: String?
    let lastMessageID: String?
    let compact: Bool
    let created: (Conversation) -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        List(selection: $selection) {
            rows
        }
        .listStyle(.sidebar)
        .animation(reduceMotion ? nil : .default, value: server.pinnedAgents.map(\.id))
        .scrollContentBackground(.hidden)
        .pageBackground(compact ? .surface : .sidebar)
        .disabled(server.saving)
        .overlay {
            if server.agents.isEmpty && server.loading { ProgressView("Loading agents") }
            if server.saving { ProgressView("Saving") }
        }
        #if os(iOS)
        .navigationTitle("Agents")
        .toolbarTitleDisplayMode(.large)
        #else
        .toolbarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New Agent", systemImage: newAgentIcon, action: editor.create)
                    .symbolRenderingMode(.monochrome)
                    .disabled(server.saving || server.agents.isEmpty || server.readOnly)
            }
        }
        .task(id: refreshID) {
            guard phase == .active, open != nil else { return }
            await load()

            while !Task.isCancelled && server.agents.contains(where: { $0.status == "responding" && $0.id != open }) {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await load()
            }
        }
        .refreshable { await load() }
        .alert(editor.renaming == nil ? "New Agent" : "Rename Agent", isPresented: $editor.naming) {
            TextField("Agent name", text: $editor.name)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button(editor.renaming == nil ? "Create" : "Save") {
                guard let title = editor.title else { return }
                Task { [agent = editor.renaming] in await saveName(title, for: agent) }
            }
            .disabled(editor.title == nil)
        } message: {
            Text("Enter a name up to 80 characters long.")
        }
        .alert("Delete Agent?", isPresented: Binding(
            get: { editor.deleting != nil },
            set: { if !$0 { editor.deleting = nil } }
        ), presenting: editor.deleting) { agent in
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task { await save { try await server.delete(agent.id) } }
            }
        } message: { agent in
            Text("This erases “\(agent.name)” with its chat, routines and files, on all devices\(agent.isShared ? " and for everyone" : ""). You can’t undo this.")
        }
        .alert("Couldn’t update agents", isPresented: Binding(
            get: { editor.error != nil },
            set: { if !$0 { editor.error = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(editor.error ?? "")
        }
    }

    @ViewBuilder
    private var rows: some View {
        let pinned = server.pinnedAgents
        let recent = server.recentAgents
        let shared = server.sharedAgents

        if pinned.isEmpty {
            ForEach(recent) { row($0) }
        } else {
            Section {
                ForEach(pinned) { row($0) }
                    .onMove { movePins(from: $0, to: $1) }
                    .moveDisabled(server.readOnly)
            } header: {
                heading("Pinned")
            }

            if !recent.isEmpty {
                Section {
                    ForEach(recent) { row($0) }
                } header: {
                    heading("Recent")
                }
            }
        }

        if !shared.isEmpty {
            Section {
                ForEach(shared) { row($0) }
            } header: {
                heading("Shared")
            }
        }
    }

    private var refreshID: String {
        [open, server.agent(open)?.title, lastMessageID, phase == .active ? "active" : nil]
            .compactMap { $0 }.joined(separator: ":")
    }

    private var newAgentIcon: String {
        #if os(macOS)
        "plus"
        #else
        "person.badge.plus"
        #endif
    }

    private var avatarSize: CGFloat {
        #if os(macOS)
        42
        #else
        58
        #endif
    }

    private var textSpacing: CGFloat {
        #if os(macOS)
        2
        #else
        4
        #endif
    }

    private var previewLines: Int {
        #if os(macOS)
        1
        #else
        2
        #endif
    }

    private var rowPadding: CGFloat {
        #if os(macOS)
        5
        #else
        0
        #endif
    }

    @ViewBuilder
    private func row(_ agent: Conversation) -> some View {
        Group {
            if compact {
                Button { selection = agent.id } label: { summary(agent) }
                    .buttonStyle(RowPress())
                    .listRowInsets(EdgeInsets())
            } else {
                summary(agent)
            }
        }
        .modifier(RowBackground(selected: selection == agent.id, compact: compact))
        .contextMenu {
            pinButton(agent)
            if agent.isManaged { renameButton(agent) }
            if agent.isRemovable { deleteButton(agent) }
        }
        .swipeActions(edge: .leading) {
            pinButton(agent).tint(Color.brand)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if agent.isRemovable { deleteButton(agent).tint(.red) }
            if agent.isManaged { renameButton(agent).tint(Color.brand) }
        }
    }

    private func summary(_ agent: Conversation) -> some View {
        let unread = agent.unread ?? 0

        return HStack(spacing: 12) {
            AgentAvatar(agent: agent, size: avatarSize)
            VStack(alignment: .leading, spacing: textSpacing) {
                Text(verbatim: agent.name).font(.headline).lineLimit(1)
                Group {
                    if agent.status == "responding" {
                        Text("Typing…")
                    } else if let preview = agent.lastMessage, !preview.isEmpty {
                        let text = String(AttributedString.reply(preview).characters)
                        Text(verbatim: agent.sender.map { "\($0): \(text)" } ?? text).lineLimit(previewLines)
                    }
                }
                .foregroundStyle(unread > 0 ? Color.ink : Color.quiet)
            }
            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            Spacer(minLength: 0)
            if unread > 0 { UnreadCount(count: unread) }
        }
        .frame(minHeight: targetSize)
        .padding(.vertical, rowPadding)
        #if os(macOS)
        .homewardText()
        #endif
        .accessibilityElement(children: .combine)
    }

    private func heading(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.quiet)
            .textCase(nil)
            #if os(macOS)
            .padding(.leading, 8)
            #else
            .padding(.leading, compact ? -16 : 0)
            #endif
    }

    private func movePins(from source: IndexSet, to destination: Int) {
        var ids = server.pinnedAgents.map(\.id)
        ids.move(fromOffsets: source, toOffset: destination)
        editor.pin(ids, on: server)
    }

    private func pinButton(_ agent: Conversation) -> some View {
        Button(agent.pinned == nil ? "Pin" : "Unpin", systemImage: agent.pinned == nil ? "pin" : "pin.slash") {
            editor.togglePin(agent, on: server)
        }
        .disabled(server.readOnly)
    }

    private func renameButton(_ agent: Conversation) -> some View {
        Button("Rename…", systemImage: "pencil") { editor.rename(agent) }
            .disabled(server.readOnly)
    }

    private func deleteButton(_ agent: Conversation) -> some View {
        Button("Delete…", systemImage: "trash", role: .destructive) { editor.deleting = agent }
            .disabled(server.readOnly)
    }

    private func load() async {
        do {
            try await server.refresh()
        } catch {
            if !Task.isCancelled && server.agents.isEmpty { editor.error = error.localizedDescription }
        }
    }

    private func save(_ change: () async throws -> Void) async {
        do {
            try await change()
        } catch {
            editor.error = error.localizedDescription
        }
    }

    private func saveName(_ title: String, for agent: Conversation?) async {
        await save {
            if let agent {
                try await server.rename(agent.id, to: title)
            } else if let agent = try await server.create(title) {
                created(agent)
            }
        }
    }
}

private struct RowPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.vertical, 11)
            .contentShape(Rectangle())
            .background {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(configuration.isPressed ? Color.selectedRow : .clear)
                    .padding(.horizontal, -8)
            }
    }
}

private struct RowBackground: ViewModifier {
    let selected: Bool
    let compact: Bool

    func body(content: Content) -> some View {
        content
            .listRowSeparator(compact ? .hidden : .automatic)
            #if os(macOS)
            .background { HiddenSystemSelection() }
            .listRowBackground(shape(radius: 12).padding(.horizontal, 10))
            #else
            .listRowBackground(shape(radius: 24))
            #endif
    }

    private func shape(radius: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(selected && !compact ? Color.selectedRow : .clear)
    }
}

#if os(macOS)
private struct HiddenSystemSelection: NSViewRepresentable {
    func makeNSView(context: Context) -> Finder { Finder() }
    func updateNSView(_ view: Finder, context: Context) {}

    final class Finder: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let ancestors = sequence(first: self as NSView, next: \.superview)
            ancestors.lazy.compactMap { $0 as? NSTableView }.first?.selectionHighlightStyle = .none
        }
    }
}
#endif

private struct UnreadCount: View {
    let count: Int

    var body: some View {
        Text(verbatim: count > 99 ? "99+" : "\(count)")
            .font(.caption.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Color.badgeText)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(Color.badge, in: Capsule())
            .fixedSize()
            .accessibilityLabel("\(count) unread")
    }
}
