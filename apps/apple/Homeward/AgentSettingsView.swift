import SwiftUI

enum AgentSettingsPage: Hashable {
    case instructions, routines, newRoutine, connections, secrets, appleData
    case routine(UUID)

    static func path(to routine: UUID?) -> [AgentSettingsPage] {
        guard let routine else { return [.routines] }
        return [.routines, .routine(routine)]
    }
}

struct AgentSettingsView: View {
    private struct Details {
        var instructions = " "
        var routines = " "
        var secrets = " "
    }

    let server: Server
    let api: ChatAPI
    let agentName: String
    let changed: (AgentSettings) -> Void
    private let managed: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var path: [AgentSettingsPage]
    @State private var saved: AgentSettings?
    @State private var pending: AgentSettings?
    @State private var details = Details()
    @State private var saving = false
    @State private var loadFailed = false
    @State private var saveError: String?
    @State private var confirmSharing = false
    @State private var showingImageGenerator = false
    @State private var pickingLook = false

    init(server: Server, api: ChatAPI, agentName: String, path: [AgentSettingsPage] = [],
         changed: @escaping (AgentSettings) -> Void) {
        self.server = server
        self.api = api
        self.agentName = agentName
        self.changed = changed
        managed = server.agent(api.id)?.isManaged != false
        _path = State(initialValue: managed ? path : [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            SettingsForm {
                Section { header.bareRow() }

                if let saved, saved.canManage == false {
                    SharedAgentDetails(server: server, api: api, agentName: agentName, settings: current(saved)) {
                        Task { try? await server.refresh() }
                        dismiss()
                    }
                } else if let saved {
                    let settings = Binding { pending ?? saved } set: { request($0) }

                    if saved.isShared || saved.canShare == true {
                        AgentSharing(server: server, api: api, agentName: agentName, settings: current(saved)) {
                            changed($0)
                            Task { try? await server.refresh() }
                        }
                    }
                    Section { modelChoices(settings, saved: saved) }
                    Section {
                        SettingsLink(value: AgentSettingsPage.instructions) {
                            SettingsRow(symbol: "text.quote", title: Text("Instructions"), detail: Text(verbatim: details.instructions))
                                .privacySensitive()
                        }
                        SettingsLink(value: AgentSettingsPage.routines) {
                            SettingsRow(symbol: "calendar.badge.clock", title: Text("Routines"), detail: Text(verbatim: details.routines))
                        }
                    }
                    access(settings)
                    if let model = saved.imageModel, saved.provider == .openai { imageButton(model) }
                } else if loadFailed {
                    Section {
                        Button("Try Again") { Task { await load() } }.rowAction()
                    } footer: {
                        Text("Homeward couldn’t load this agent’s settings.")
                    }
                } else {
                    SettingsLoading(label: "Loading agent settings")
                }
            }
            .disabled(saving)
            .navigationTitle(saved?.canManage == false ? agentName : "Agent Settings")
            .toolbarTitleDisplayMode(.inline)
            #if os(macOS)
            .toolbar(removing: .title)
            #endif
            .navigationDestination(for: AgentSettingsPage.self) { destination($0) }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.disabled(saving)
                }
            }
            .alert("Use \(recipient) for \(agentName)?", isPresented: $confirmSharing) {
                Button("Cancel", role: .cancel) { pending = nil }
                Button("Use \(recipient)") { saving = true }
            } message: {
                Text("Future replies will send conversation history, including attachments and Apple data, and custom instructions to \(recipient).")
            }
            .alert("Couldn’t save agent settings", isPresented: Binding(
                get: { saveError != nil },
                set: { if !$0 { saveError = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(saveError ?? "")
            }
            .task { await load() }
            .task(id: path.isEmpty) {
                if path.isEmpty, managed { await loadDetails() }
            }
            .task(id: saving) {
                if saving { await save() }
            }
        }
        .sheetSize()
        .interactiveDismissDisabled(saving)
    }

    private var header: some View {
        let look = saved?.look ?? server.agent(api.id)?.look ?? AgentLook()

        return VStack(spacing: 8) {
            if managed {
                Button { pickingLook = true } label: {
                    AgentIcon(look: look, size: 84)
                        .overlay(alignment: .bottomTrailing) {
                            Image(systemName: "pencil")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Color.ink)
                                .frame(width: 28, height: 28)
                                .modifier(GlassCircle())
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(saved == nil)
                .accessibilityLabel("Change look")
                .accessibilityValue("\(look.color.label) \(look.shape.label)")
            } else {
                AgentIcon(look: look, size: 84).accessibilityHidden(true)
            }

            Text(verbatim: agentName)
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)

            if !managed, let creator = saved?.creator {
                Text("Shared by \(creator.name)").font(settingsDetail).foregroundStyle(Color.quiet)
            }
        }
        .frame(maxWidth: .infinity)
        .sheet(isPresented: $pickingLook) {
            if let saved {
                LookPicker(look: saved.look, choosesShape: saved.shape != nil) { look in
                    let settings = try await api.settings(change: saved.change(to: look))
                    self.saved?.copyLook(from: settings)
                    changed(settings)
                }
            }
        }
    }

    @ViewBuilder
    private func destination(_ page: AgentSettingsPage) -> some View {
        switch page {
        case .instructions: CustomInstructions(api: api, agentName: agentName)
        case .routines: Routines(api: api, agentName: agentName)
        case .newRoutine: NewRoutine(api: api)
        case .connections: ConnectionSettings(server: server, api: api)
        case .secrets: SecretSettings(api: api)
        case .appleData: AppleDataSettings(api: api, agentName: agentName)
        case .routine(let id): RoutineDetails(api: api, id: id)
        }
    }

    private func access(_ settings: Binding<AgentSettings>) -> some View {
        Section {
            SettingsLink(value: AgentSettingsPage.connections) {
                SettingsRow(symbol: "powerplug", title: Text("Connections"), detail: Text(verbatim: connections))
            }
            SettingsLink(value: AgentSettingsPage.secrets) {
                SettingsRow(symbol: "key", title: Text("Secrets"), detail: Text(verbatim: details.secrets))
            }
            SettingsLink(value: AgentSettingsPage.appleData) {
                SettingsRow(symbol: "location", title: Text("Apple data"), detail: Text(verbatim: AppleData.summary))
            }
            if let internet = Binding(settings.internet) {
                Toggle(isOn: internet) {
                    SettingsRow(symbol: "globe", title: Text("Internet access"), detail: Text("Search, read pages and use connections"))
                }
            }
        } footer: {
            if settings.wrappedValue.internet != nil {
                Text("Exa receives searches. Sites this agent reads can see your server’s IP address.")
            }
        }
    }

    private func current(_ loaded: AgentSettings) -> Binding<AgentSettings> {
        Binding { saved ?? loaded } set: { saved = $0 }
    }

    private var connections: String {
        guard let services = server.connections(of: api.id) else { return " " }
        return services.isEmpty ? "None" : services.map(\.name).formatted(.list(type: .and, width: .narrow))
    }

    private func imageButton(_ model: String) -> some View {
        Section {
            Button("Generate Image…", systemImage: "photo") { showingImageGenerator = true }
                .rowAction()
                .sheet(isPresented: $showingImageGenerator) { ImageGenerator(api: api, model: model) }
        }
    }

    @ViewBuilder
    private func modelChoices(_ settings: Binding<AgentSettings>, saved: AgentSettings) -> some View {
        let choices = [saved.selection] + saved.models.filter { $0 != saved.selection }
        let providers = Set(choices.map(\.provider)).sorted { $0.name < $1.name }
        let selection = Binding {
            settings.wrappedValue.selection
        } set: { model in
            var next = settings.wrappedValue
            next.select(model, saved: saved)
            settings.wrappedValue = next
        }

        SettingsPicker(title: "Model", value: selection.wrappedValue.displayName ?? selection.wrappedValue.model, selection: selection) {
            ForEach(providers, id: \.self) { provider in
                Section(provider.name) {
                    ForEach(choices.filter { $0.provider == provider }, id: \.self) { model in
                        let name = model.displayName ?? model.model
                        Text(verbatim: model.supportsTools == false ? "\(name) (No tools)" : name)
                            .disabled(model.supportsTools == false)
                    }
                }
            }
        }

        if !saved.models.contains(selection.wrappedValue) {
            warning("This model is no longer available. Choose another to continue.")
        } else if selection.wrappedValue.supportsTools == false {
            warning("This model doesn’t support tools. Choose another model to chat.")
        } else {
            thinkingPicker(settings, levels: selection.wrappedValue.thinkingLevels ?? [])
        }
    }

    private func warning(_ text: LocalizedStringKey) -> some View {
        Label(text, systemImage: "exclamationmark.triangle")
            .font(settingsDetail)
            .foregroundStyle(Color.quiet)
    }

    @ViewBuilder
    private func thinkingPicker(_ draft: Binding<AgentSettings>, levels: [String]) -> some View {
        let current = draft.wrappedValue.thinkingLevel ?? "off"
        let options = levels.filter { $0 != "off" }
        let toggle = [.local, .ollama].contains(draft.wrappedValue.provider) && levels == ["off", "medium"]

        if !options.isEmpty || current != "off" {
            let base = levels.isEmpty || levels.contains("off") ? "Off" : "Model Default"
            let name = { (level: String) in toggle ? "On" : level == "xhigh" ? "Extra High" : level.capitalized }
            let value = current == "off" ? base : options.contains(current) ? name(current) : "Unavailable"

            SettingsPicker(title: "Thinking", value: value, selection: Binding {
                draft.wrappedValue.thinkingLevel ?? "off"
            } set: { level in
                draft.wrappedValue.thinkingLevel = level
            }) {
                Text(base).tag("off")
                ForEach(options, id: \.self) { Text(name($0)).tag($0) }
                if current != "off" && !options.contains(current) {
                    Text("Unavailable").tag(current).disabled(true)
                }
            }
        }
    }

    private var recipient: String {
        pending?.provider.recipient ?? ""
    }

    private func request(_ next: AgentSettings) {
        guard let saved, next != saved, !saving else { return }

        pending = next
        if next.provider != saved.provider, next.provider.recipient != nil {
            confirmSharing = true
        } else {
            saving = true
        }
    }

    private func load() async {
        guard saved == nil else { return }
        loadFailed = false
        try? await server.refreshPeople()

        do {
            let settings = try await api.settings()
            guard !Task.isCancelled else { return }

            saved = settings
        } catch {
            loadFailed = true
        }
    }

    private func loadDetails() async {
        async let instructions = api.customInstructions()
        async let routines = api.routines()
        async let secrets = api.secrets()
        await server.refreshConnections(of: api.id)

        if let text = try? await instructions {
            details.instructions = text.split(whereSeparator: \.isNewline).lazy
                .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "# ").union(.whitespaces)) }
                .first { !$0.isEmpty } ?? "None"
        }
        if let items = try? await routines {
            let running = items.filter { $0.nextAt != nil }.count
            let counts = [running > 0 ? "\(running) on" : nil, items.count > running ? "\(items.count - running) paused" : nil]
            details.routines = items.isEmpty ? "None" : counts.compactMap { $0 }.joined(separator: ", ")
        }
        if let items = try? await secrets { details.secrets = items.isEmpty ? "None" : "\(items.count) saved" }
    }

    private func save() async {
        defer {
            saving = false
            pending = nil
        }
        guard let saved, let pending, pending != saved else { return }

        do {
            let settings = try await api.settings(change: pending.changes(from: saved))
            guard !Task.isCancelled else { return }

            self.saved = settings
            changed(settings)
        } catch {
            saveError = (error as? ChatError ?? .unavailable).localizedDescription
        }
    }
}
