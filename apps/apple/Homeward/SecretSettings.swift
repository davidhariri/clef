import SwiftUI

struct SecretSettings: View {
    private struct Editor: Identifiable {
        let id = UUID()
        let secret: SecretMetadata?
    }

    let connection: Connection
    @State private var secrets: [SecretMetadata]?
    @State private var editor: Editor?
    @State private var loading = false
    @State private var failure: String?

    var body: some View {
        let groups = Dictionary(grouping: secrets ?? [], by: \.collection)
        let collections = groups.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }

        SettingsForm {
            if secrets != nil {
                addSecret
                ForEach(collections, id: \.self) { collection in
                    Section {
                        ForEach((groups[collection] ?? []).sorted {
                            $0.name.localizedStandardCompare($1.name) == .orderedAscending
                        }) { secret in
                            #if os(macOS)
                            LabeledContent {
                                Button("Edit…") { editor = Editor(secret: secret) }
                                    .accessibilityLabel("Edit \(secret.name)")
                            } label: {
                                Text(verbatim: secret.name).privacySensitive()
                            }
                            #else
                            Button { editor = Editor(secret: secret) } label: {
                                HStack {
                                    Text(verbatim: secret.name).privacySensitive()
                                    Spacer()
                                    Image(systemName: "pencil").foregroundStyle(Color.quiet).accessibilityHidden(true)
                                }
                            }
                            .tint(Color.ink)
                            .accessibilityHint("Replace the value or delete this secret")
                            #endif
                        }
                    } header: {
                        Text(verbatim: collection).textCase(nil).privacySensitive()
                    }
                    .disabled(loading)
                }
            } else if let failure {
                Section {
                    Button("Try Again") { Task { await load() } }
                } footer: {
                    Text(failure)
                }
            } else {
                ProgressView("Loading secrets")
            }
        }
        .navigationTitle("Secrets")
        .toolbarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .sheet(item: $editor) { editor in
            SecretEditor(connection: connection, secret: editor.secret, collections: collections) {
                secrets = $0
            }
        }
    }

    private var addSecret: some View {
        Section {
            Button("Add Secret", systemImage: "plus") { editor = Editor(secret: nil) }
        } footer: {
            if secrets?.isEmpty == true {
                Text("Add your first secret to start a collection. Homeward encrypts values on your server. Your agents can use them in their commands and scripts.")
            } else {
                Text("Your agents can use these secrets in their commands and scripts. Anyone connected can see names, replace values or delete secrets. Homeward never shows saved values.")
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
            let result = try await ChatAPI.secrets(connection)
            try Task.checkCancellation()
            secrets = result
        } catch {
            guard !Task.isCancelled else { return }
            secrets = nil
            failure = SecretError.message(for: error)
        }
    }
}
