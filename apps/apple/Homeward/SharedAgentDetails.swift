import SwiftUI

struct SharedAgentDetails: View {
    let server: Server
    let api: ChatAPI
    let agentName: String
    @Binding var settings: AgentSettings
    let removed: () -> Void
    @State private var secrets: String?
    @State private var stopping = false
    @State private var saving = false
    @State private var failure: String?

    private var creator: String { settings.creator?.name ?? "Someone" }

    var body: some View {
        Section {
            AlertsToggle(on: settings.alerts != false) { on in
                save { settings = try await api.share(["alerts": on]) }
            }
        }
        .disabled(saving)
        .task {
            await server.refreshConnections(of: api.id)
            if let items = try? await api.secrets() { secrets = items.isEmpty ? "None" : "\(items.count) saved" }
        }
        .alert("Stop sharing \(agentName)?", isPresented: $stopping) {
            Button("Cancel", role: .cancel) {}
            Button("Stop Sharing", role: .destructive) {
                save {
                    _ = try await api.share(["shared": false])
                    removed()
                }
            }
        } message: {
            Text("Only \(creator) will see it.")
        }
        .alert("Couldn’t save agent settings", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }

        Section("People") {
            ForEach(server.people?.people ?? []) { person in
                PersonRow(person: person, detail: detail(person))
            }
        }

        Section {
            LabeledContent("Model") { Text(verbatim: settings.selection.displayName ?? settings.model) }
            SettingsRow(symbol: "powerplug", title: Text("Connections"), detail: Text(verbatim: connections))
            SettingsRow(symbol: "key", title: Text("Secrets"), detail: Text(verbatim: secrets ?? " "))
        } header: {
            Text("What it can use")
        } footer: {
            Text("\(creator) can change these. Everyone here can ask \(agentName) to use them.")
        }

        if settings.canRemove == true {
            Section {
                Button("Stop Sharing…") { stopping = true }.destructiveText()
            }
            .disabled(saving)
        }
    }

    private var connections: String {
        guard let services = server.connections(of: api.id) else { return " " }
        return services.isEmpty ? "None" : services.map(\.name).formatted(.list(type: .and, width: .narrow))
    }

    private func detail(_ person: Person) -> String? {
        let parts = [person.id == settings.creator?.id ? "Made this agent" : nil, person.id == server.people?.you ? "You" : nil]
        let text = parts.compactMap { $0 }.joined(separator: ", ")
        return text.isEmpty ? nil : text
    }

    private func save(_ change: @escaping () async throws -> Void) {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await change()
            } catch {
                failure = (error as? LocalizedError ?? ChatError.unavailable).errorDescription
            }
        }
    }
}
