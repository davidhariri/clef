import SwiftUI

struct SecretEditor: View {
    private enum Field { case collection, name, value }
    private enum Action { case save, delete }

    let connection: Connection
    let secret: SecretMetadata?
    let collections: [String]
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
            Form {
                if let secret {
                    Section {
                        LabeledContent("Collection", value: secret.collection)
                        LabeledContent("Name", value: secret.name)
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
                    Text(secret == nil
                         ? "Clef encrypts the value on your server. You can replace it, but you can’t view it after saving."
                         : "Saving replaces the value for everyone on this server. You can’t undo this.")
                }

                if secret != nil {
                    Button(action == .delete ? "Deleting…" : "Delete Secret", role: .destructive) {
                        confirmDelete = true
                    }
                }
            }
            .disabled(action != nil)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle(secret == nil ? "New Secret" : "Edit Secret")
            .navigationBarTitleDisplayMode(.inline)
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
            .onAppear { focus = secret == nil ? .collection : .value }
            .onDisappear { value = "" }
            .task(id: action) {
                if let action { await perform(action) }
            }
        }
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
        return secret != nil || (!name.allSatisfy(\.isWhitespace) && !collection.allSatisfy(\.isWhitespace))
    }

    private func perform(_ action: Action) async {
        defer { self.action = nil }
        let change: SecretChange
        if let secret {
            change = action == .delete ? .delete(secret.id) : .replace(secret.id, value: value)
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
            if !Task.isCancelled { failure = SecretError.message(for: error) }
        }
    }
}
