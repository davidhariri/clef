import SwiftUI

struct AgentSharing: View {
    let server: Server
    let api: ChatAPI
    let agentName: String
    @Binding var settings: AgentSettings
    let changed: (AgentSettings) -> Void
    @State private var confirming = false
    @State private var stopping = false
    @State private var saving = false
    @State private var failure: String?

    private var others: [String] { (server.people?.others ?? []).map(\.name) }

    var body: some View {
        Section {
            Toggle(isOn: shared) {
                SettingsRow(symbol: "person.2", title: Text("Shared"),
                            detail: Text(settings.isShared ? "\(others.formatted(.list(type: .and))) can chat with it" : "Only you can see this agent"))
            }
            if settings.isShared {
                AlertsToggle(on: settings.alerts != false) { save(["alerts": $0]) }
            }
        } footer: {
            if settings.isShared {
                Text("You can change this agent. Others can only chat with it. It can’t message your other agents.")
            }
        }
        .disabled(saving)
        .sheet(isPresented: $confirming) {
            ShareAgent(server: server, api: api, agentName: agentName, others: others) {
                receive(try await api.share(["shared": true]))
            }
        }
        .alert("Stop sharing \(agentName)?", isPresented: $stopping) {
            Button("Cancel", role: .cancel) {}
            Button("Stop Sharing", role: .destructive) { save(["shared": false]) }
        } message: {
            Text("Only you will see it. It keeps this chat and its memory, including what others wrote.")
        }
        .alert("Couldn’t save agent settings", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private var shared: Binding<Bool> {
        Binding { settings.isShared } set: { on in
            if on { confirming = true } else { stopping = true }
        }
    }

    private func save(_ change: [String: Bool]) {
        saving = true
        Task {
            defer { saving = false }
            do {
                receive(try await api.share(change))
            } catch {
                failure = (error as? LocalizedError ?? ChatError.unavailable).errorDescription
            }
        }
    }

    private func receive(_ next: AgentSettings) {
        settings = next
        changed(next)
    }
}

struct AlertsToggle: View {
    let on: Bool
    let change: (Bool) -> Void

    var body: some View {
        Toggle(isOn: Binding { on } set: { change($0) }) {
            SettingsRow(symbol: "bell", title: Text("Alerts"), detail: Text("When someone writes here"))
        }
    }
}

private struct ShareAgent: View {
    let server: Server
    let api: ChatAPI
    let agentName: String
    let others: [String]
    let share: () async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var secrets: [SecretMetadata] = []
    @State private var data: [AppleData] = []
    @State private var loaded = false
    @State private var working = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            SettingsForm {
                Section {
                    Text("\((others + ["anyone you add later"]).formatted(.list(type: .and))) can chat with it.")
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Color.quiet)
                        .frame(maxWidth: .infinity)
                        .bareRow()
                }

                Section("They will see") {
                    SettingsRow(symbol: "bubble.left", title: Text("This whole chat"), detail: Text("Including everything before today"))
                    SettingsRow(symbol: "eye", title: Text("Its memory"), detail: Text("What \(agentName) has learned from you"))
                }

                if loaded {
                    uses
                } else if let failure {
                    Section {
                        Button("Try Again") { Task { await load() } }.rowAction()
                    } footer: {
                        Text(failure)
                    }
                } else {
                    SettingsLoading(label: "Loading what it can use")
                }
            }
            .disabled(working)
            .sheetTitle("Share \(agentName)?")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(working)
                }
                #if os(macOS)
                ToolbarItem(placement: .confirmationAction) {
                    Button(working ? "Sharing…" : "Share") { Task { await confirm() } }.disabled(!loaded || working)
                }
                #endif
            }
            #if os(iOS)
            .safeAreaInset(edge: .bottom) {
                WideButton(title: working ? "Sharing…" : "Share") { Task { await confirm() } }
                    .disabled(!loaded || working)
                    .padding()
            }
            #endif
            .task { await load() }
        }
        .sheetSize()
        .interactiveDismissDisabled(working)
    }

    @ViewBuilder
    private var uses: some View {
        let connections = server.connections(of: api.id) ?? []

        if !connections.isEmpty || !secrets.isEmpty || !data.isEmpty {
            Section {
                ForEach(connections) { service in
                    SettingsRow(symbol: "powerplug", title: Text(verbatim: service.name),
                                detail: Text(service.signedIn ? "Signed in with your account" : service.url.host() ?? service.site))
                }
                if !secrets.isEmpty {
                    SettingsRow(symbol: "key", title: Text(secrets.count == 1 ? "1 secret" : "\(secrets.count) secrets"),
                                detail: Text(verbatim: secrets.map(\.name).formatted(.list(type: .and))))
                        .privacySensitive()
                }
                if !data.isEmpty {
                    SettingsRow(symbol: "location", title: Text("Your Apple data"),
                                detail: Text(verbatim: data.map(\.title).formatted(.list(type: .and))))
                }
            } header: {
                Text("They can ask it to use")
            } footer: {
                if let failure {
                    Text(failure).foregroundStyle(.red)
                } else {
                    Text("\(agentName) acts with your accounts, whoever asks.")
                }
            }
        } else if let failure {
            Section { Text(failure).foregroundStyle(.red).bareRow() }
        }
    }

    private func load() async {
        failure = nil
        do {
            async let secrets = api.secrets()
            async let allowed = api.appleData()
            try await server.loadConnections(of: api.id)
            self.secrets = try await secrets
            let readable = try await allowed
            data = AppleData.available.filter(readable.contains)
            loaded = true
        } catch {
            if !Task.isCancelled { failure = "Homeward couldn’t load what this agent can use." }
        }
    }

    private func confirm() async {
        working = true
        failure = nil
        defer { working = false }
        do {
            try await share()
            dismiss()
        } catch {
            failure = (error as? LocalizedError ?? ChatError.unavailable).errorDescription
        }
    }
}

#if os(iOS)
struct WideButton: View {
    let title: LocalizedStringKey
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.headline)
                .foregroundStyle(AgentColor.teal.foreground)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(AgentColor.teal.bubble, in: Capsule())
                .contentShape(Capsule())
                .opacity(enabled ? 1 : 0.5)
        }
        .buttonStyle(.plain)
    }
}
#endif
