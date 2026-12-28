import SwiftUI

struct AddRequestedSecret: View {
    let api: ChatAPI?
    let request: SecretRequest
    @State private var presenting: ChatAPI?
    @State private var saved = false

    var body: some View {
        MessageActionCard(
            symbol: "lock",
            title: request.name,
            detail: request.collection,
            action: "Add",
            outcome: "Saved",
            label: saved ? "Secret Saved" : "Add Secret",
            finished: saved
        ) { presenting = api }
        .disabled(api == nil)
        .privacySensitive()
        .sheet(item: $presenting) { api in
            SecretEditor(connection: api.connection, secret: nil, collections: [], requested: (api.id, request)) { _ in
                saved = true
            }
        }
    }
}

struct SecretEditor: View {
    private enum Field { case collection, name, value }
    private enum Action { case save, delete }

    let connection: Connection
    let secret: SecretMetadata?
    let collections: [String]
    var requested: (agent: String, labels: SecretRequest)? = nil
    let updated: ([SecretMetadata]) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var focus: Field?
    @State private var collection = ""
    @State private var name = ""
    @State private var value = ""
    @State private var action: Action?
    @State private var confirmDelete = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            SettingsForm {
                if secret != nil || requested != nil {
                    Section {
                        LabeledContent("Collection", value: secret?.collection ?? requested?.labels.collection ?? "")
                        LabeledContent("Name", value: secret?.name ?? requested?.labels.name ?? "")
                    }
                    .privacySensitive()
                } else {
                    names
                }

                Section {
                    SecureField(secret == nil ? "Value" : "New value", text: $value)
                        .accessibilityLabel(secret == nil ? "Value" : "New value")
                        .privacySensitive()
                        .opacity(scenePhase == .active ? 1 : 0)
                        .focused($focus, equals: .value)
                        .submitLabel(.done)
                        .onSubmit { focus = nil }
                } footer: {
                    if requested != nil {
                        Text("Homeward encrypts the value on your server. Your agents can use it in their commands and scripts. Homeward hides it in the output. Connected devices can see both names.")
                    } else {
                        Text(secret == nil
                             ? "Homeward encrypts the value on your server. Your agents can use it in their commands and scripts. You can replace it, but you can’t view it after saving."
                             : "Saving replaces the value for everyone on this server. You can’t undo this.")
                    }
                }

                if secret != nil {
                    Button(action == .delete ? "Deleting…" : "Delete Secret", role: .destructive) {
                        confirmDelete = true
                    }
                    .destructiveText()
                }
            }
            .disabled(action != nil)
            #if os(iOS)
            .textInputAutocapitalization(.never)
            #endif
            .autocorrectionDisabled()
            .navigationTitle(secret == nil ? "New Secret" : "Edit Secret")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(action != nil)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action == .save ? "Saving…" : "Save") { action = .save }
                        .disabled(!canSave || action != nil)
                }
            }
            .alert("Delete Secret?", isPresented: $confirmDelete) {
                Button("Cancel", role: .cancel) {}
                Button("Delete", role: .destructive) { action = .delete }
            } message: {
                Text("This removes the secret for everyone on this server. You can’t undo this.")
            }
            .alert("Couldn’t confirm changes", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
            .onAppear { focus = secret == nil && requested == nil ? .collection : .value }
            .onDisappear { value = "" }
            .task(id: action) {
                if let action { await perform(action) }
            }
        }
        .sheetSize()
        .interactiveDismissDisabled(action != nil || !value.isEmpty || !name.isEmpty || !collection.isEmpty)
    }

    private var names: some View {
        Section {
            HStack {
                TextField("Collection", text: $collection)
                    .accessibilityLabel("Collection")
                    .focused($focus, equals: .collection)
                    .submitLabel(.next)
                    .onSubmit { focus = .name }
                if !collections.isEmpty {
                    Menu("Choose Collection", systemImage: "chevron.up.chevron.down") {
                        ForEach(collections, id: \.self) { item in
                            Button(item) {
                                collection = item
                                focus = .name
                            }
                        }
                    }
                    .labelStyle(.iconOnly)
                }
            }
            TextField("Name", text: $name)
                .accessibilityLabel("Name")
                .focused($focus, equals: .name)
                .submitLabel(.next)
                .onSubmit { focus = .value }
        } footer: {
            Text("Anyone connected to this server can see both names. Put sensitive information only in the value field.")
        }
    }

    private var canSave: Bool {
        if value.allSatisfy(\.isWhitespace) { return false }
        return secret != nil || requested != nil || (!name.allSatisfy(\.isWhitespace) && !collection.allSatisfy(\.isWhitespace))
    }

    private func perform(_ action: Action) async {
        defer { self.action = nil }
        let change: SecretChange
        if let secret {
            change = action == .delete ? .delete(secret.id) : .replace(secret.id, value: value)
        } else if let requested {
            change = .add(collection: requested.labels.collection, name: requested.labels.name,
                          value: value, requestedBy: requested.agent)
        } else {
            change = .add(collection: collection, name: name, value: value)
        }

        do {
            let result = try await ChatAPI.secrets(connection, change: change)
            try Task.checkCancellation()
            value = ""
            updated(result)
            dismiss()
        } catch {
            if !Task.isCancelled {
                if requested != nil, error as? SecretError == .duplicate {
                    failure = "There’s already a secret with this name. Nothing was replaced. Check Settings → Secrets."
                } else {
                    failure = SecretError.message(for: error)
                }
            }
        }
    }
}
