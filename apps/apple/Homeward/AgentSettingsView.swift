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
    let server: Server
    let api: ChatAPI
    let agentName: String
    let lookChanged: (AgentSettings) -> Void
    let finished: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var path: [AgentSettingsPage]
    @State private var saved: AgentSettings?
    @State private var draft: AgentSettings?
    @State private var saving = false
    @State private var loadFailed = false
    @State private var saveError: String?
    @State private var confirmSharing = false
    @State private var showingImageGenerator = false
    @State private var pickingLook = false

    init(server: Server, api: ChatAPI, agentName: String, path: [AgentSettingsPage] = [],
         lookChanged: @escaping (AgentSettings) -> Void, finished: @escaping () -> Void) {
        self.server = server
        self.api = api
        self.agentName = agentName
        self.lookChanged = lookChanged
        self.finished = finished
        _path = State(initialValue: path)
    }

    var body: some View {
        NavigationStack(path: $path) {
            SettingsForm {
                Section {
                    NavigationLink("Custom instructions", value: AgentSettingsPage.instructions)
                    NavigationLink("Routines", value: AgentSettingsPage.routines)
                    if let saved { lookButton(saved) }
                }

                if let saved, let draft = Binding($draft) {
                    modelChoices(draft, saved: saved).tint(Color.quiet)
                    tools(draft)
                    if let model = saved.imageModel, saved.provider == .openai,
                       saved.selection == draft.wrappedValue.selection {
                        Section {
                            Button("Generate Image…", systemImage: "photo") { showingImageGenerator = true }
                                .sheet(isPresented: $showingImageGenerator) {
                                    ImageGenerator(api: api, model: model)
                                }
                        }
                    }
                } else if loadFailed {
                    Button("Retry loading agent settings") { Task { await load() } }
                } else {
                    ProgressView("Loading agent settings")
                }
            }
            .disabled(saving)
            .navigationTitle(agentName)
            .toolbarTitleDisplayMode(.inline)
            .navigationDestination(for: AgentSettingsPage.self) { destination($0) }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save", action: requestSave)
                        .disabled(saving || draft == saved)
                }
            }
            .alert("Use \(recipient) for \(agentName)?", isPresented: $confirmSharing) {
                Button("Cancel", role: .cancel) {}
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
            .task(id: saving) {
                if saving { await save() }
            }
        }
        .sheetSize()
        .interactiveDismissDisabled(saving || draft != saved)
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

    private func lookButton(_ saved: AgentSettings) -> some View {
        Button { pickingLook = true } label: {
            HStack {
                Text("Look").foregroundStyle(Color.ink)
                Spacer()
                AgentIcon(look: saved.look, size: 36)
                Image(systemName: "chevron.forward")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.quiet)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Look")
        .accessibilityValue("\(saved.look.color.label) \(saved.look.shape.label)")
        .sheet(isPresented: $pickingLook) {
            LookPicker(look: saved.look, choosesShape: saved.shape != nil) { look in
                let settings = try await api.settings(change: saved.change(to: look))
                self.saved?.copyLook(from: settings)
                draft?.copyLook(from: settings)
                lookChanged(settings)
            }
        }
    }

    private func tools(_ draft: Binding<AgentSettings>) -> some View {
        Section {
            NavigationLink("Connections", value: AgentSettingsPage.connections)
            NavigationLink("Secrets", value: AgentSettingsPage.secrets)
            NavigationLink("Apple data", value: AgentSettingsPage.appleData)
            if let internet = Binding(draft.internet) { Toggle("Internet access", isOn: internet) }
        } footer: {
            if draft.wrappedValue.internet != nil {
                Text("Internet access lets this agent search the web, read public pages and use its connections. Exa receives its searches. Your server reads pages directly, so sites can see its IP address.")
            }
        }
    }

    private func modelChoices(_ draft: Binding<AgentSettings>, saved: AgentSettings) -> some View {
        let provider = draft.wrappedValue.provider
        let choices = [saved.selection] + saved.models.filter { $0 != saved.selection }
        let providers = Set(choices.map(\.provider))
        let models = choices.filter { $0.provider == provider }
        let selection = Binding {
            draft.wrappedValue.selection
        } set: { model in
            draft.wrappedValue.select(model, saved: saved)
        }

        return Section {
            if !saved.models.contains(draft.wrappedValue.selection) {
                Text("This model is no longer available. Choose another to continue.")
                    .foregroundStyle(Color.quiet)
            }
            if selection.wrappedValue.supportsTools == false {
                Text("This model doesn’t support tools. Choose another model to chat.")
                    .foregroundStyle(Color.quiet)
            }
            Picker("Provider", selection: Binding {
                provider
            } set: { next in
                guard next != provider, let model = choices.first(where: { $0.provider == next && $0.supportsTools != false }) else { return }
                selection.wrappedValue = model
            }) {
                ForEach(providers.sorted(by: { $0.name < $1.name }), id: \.self) { option in
                    Text(option.name)
                        .disabled(!choices.contains { $0.provider == option && $0.supportsTools != false })
                }
            }
            Picker("Model", selection: selection) {
                ForEach(models, id: \.self) { model in
                    let name = model.displayName ?? model.model
                    Text(verbatim: model.supportsTools == false ? "\(name) (No tools)" : name)
                        .disabled(model.supportsTools == false)
                }
            }
            if saved.models.contains(selection.wrappedValue), selection.wrappedValue.supportsTools != false {
                thinkingPicker(draft, levels: selection.wrappedValue.thinkingLevels ?? [])
            }
        }
    }

    @ViewBuilder
    private func thinkingPicker(_ draft: Binding<AgentSettings>, levels: [String]) -> some View {
        let current = draft.wrappedValue.thinkingLevel ?? "off"
        let options = levels.filter { $0 != "off" }
        let toggle = draft.wrappedValue.provider == .ollama && levels == ["off", "medium"]

        if !options.isEmpty || current != "off" {
            Picker("Thinking", selection: Binding {
                draft.wrappedValue.thinkingLevel ?? "off"
            } set: { level in
                draft.wrappedValue.thinkingLevel = level
            }) {
                Text(levels.isEmpty || levels.contains("off") ? "Off" : "Model Default").tag("off")
                ForEach(options, id: \.self) { level in
                    Text(toggle ? "On" : level == "xhigh" ? "Extra High" : level.capitalized)
                }
                if current != "off" && !options.contains(current) {
                    Text("Unavailable").tag(current).disabled(true)
                }
            }
        }
    }

    private var recipient: String {
        draft?.provider.recipient ?? ""
    }

    private func requestSave() {
        if draft?.provider.recipient != nil && draft?.selection != saved?.selection {
            confirmSharing = true
        } else {
            saving = true
        }
    }

    private func load() async {
        guard saved == nil else { return }
        loadFailed = false

        do {
            let settings = try await api.settings()
            guard !Task.isCancelled else { return }

            saved = settings
            draft = settings
        } catch {
            loadFailed = true
        }
    }

    private func save() async {
        defer { saving = false }
        guard let saved, let draft, draft != saved else { return }

        do {
            let settings = try await api.settings(change: draft.changes(from: saved))
            guard !Task.isCancelled else { return }

            lookChanged(settings)
            finished()
        } catch {
            saveError = (error as? ChatError ?? .unavailable).localizedDescription
        }
    }
}
