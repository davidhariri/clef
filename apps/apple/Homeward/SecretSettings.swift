import SwiftUI

struct SecretSettings: View {
    private struct Editor: Identifiable {
        let id = UUID()
        let secret: SecretMetadata?
    }

    let api: ChatAPI
    @State private var secrets: [SecretMetadata]?
    @State private var editor: Editor?
    @State private var loading = false
    @State private var failure: String?

    var body: some View {
        let groups = Dictionary(grouping: secrets ?? [], by: \.collection)
        let collections = groups.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }

        SettingsForm {
            if secrets != nil {
                ForEach(collections, id: \.self) { collection in
                    Section {
                        ForEach((groups[collection] ?? []).sorted {
                            $0.name.localizedStandardCompare($1.name) == .orderedAscending
                        }) { secret in
                            Button { editor = Editor(secret: secret) } label: {
                                DisclosureRow { SettingsRow(symbol: "key", title: Text(verbatim: secret.name)) }
                                    .privacySensitive()
                            }
                            .rowButton()
                            .tint(Color.ink)
                            .accessibilityHint("Replace the value or delete this secret")
                        }
                    } header: {
                        Text(verbatim: collection).textCase(nil).privacySensitive()
                    }
                    .disabled(loading)
                }
                addSecret
            } else if let failure {
                Section {
                    Button("Try Again") { Task { await load() } }.rowAction()
                } footer: {
                    Text(failure)
                }
            } else {
                SettingsLoading(label: "Loading secrets")
            }
        }
        .navigationTitle("Secrets")
        .toolbarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .sheet(item: $editor) { editor in
            SecretEditor(api: api, secret: editor.secret, collections: collections) {
                secrets = $0
            }
        }
    }

    private var addSecret: some View {
        Section {
            Button("Add Secret…", systemImage: "plus") { editor = Editor(secret: nil) }.rowAction()
        } footer: {
            if secrets?.isEmpty == true {
                Text("Add your first secret to start a collection. Homeward encrypts values on your server. Only this agent can use them, in its commands and scripts.")
            } else {
                Text("Only this agent can use these secrets, in its commands and scripts. Anyone connected can see names, replace values or delete secrets. Homeward never shows saved values.")
            }
        }
        .disabled(loading)
    }

    private func load() async {
        guard !loading, editor == nil else { return }
        loading = true
        failure = nil
        defer { loading = false }

        do {
            let result = try await api.secrets()
            try Task.checkCancellation()
            secrets = result
        } catch {
            guard !Task.isCancelled else { return }
            secrets = nil
            failure = SecretError.message(for: error)
        }
    }
}
