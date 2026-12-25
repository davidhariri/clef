import SwiftUI

struct CustomInstructions: View {
    let connection: Connection
    @Environment(\.dismiss) private var dismiss
    @State private var saved: String?
    @State private var draft = ""
    @State private var saving = false
    @State private var loadFailed = false
    @State private var saveError: String?

    var body: some View {
        Form {
            Section {
                if saved != nil {
                    TextEditor(text: $draft)
                        .frame(minHeight: 180, maxHeight: 240)
                        .accessibilityLabel("Custom instructions")
                        .privacySensitive()
                    Button("Clear", role: .destructive) { draft = "" }
                        .disabled(draft.isEmpty)
                } else if loadFailed {
                    Button("Retry loading custom instructions") { Task { await load() } }
                } else {
                    ProgressView("Loading custom instructions")
                }
            } footer: {
                Text("Applies to every chat. Saved in AGENTS.md in the Clef config directory on your server.")
            }
        }
        .disabled(saving)
        .navigationTitle("Custom instructions")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving)
        .interactiveDismissDisabled(saving || (saved != nil && draft != saved))
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save") { Task { await save() } }
                    .disabled(saving || saved == nil || draft == saved)
            }
        }
        .alert("Couldn’t save custom instructions", isPresented: Binding(
            get: { saveError != nil },
            set: { if !$0 { saveError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(saveError ?? "")
        }
        .task { await load() }
    }

    private func load() async {
        guard saved == nil else { return }
        loadFailed = false

        do {
            let text = try await ChatAPI.customInstructions(connection)
            saved = text
            draft = text
        } catch {
            loadFailed = true
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }

        do {
            saved = try await ChatAPI.customInstructions(connection, change: draft)
            dismiss()
        } catch ChatError.tooLong {
            saveError = "Shorten your instructions and try again."
        } catch {
            saveError = "Check your connection and server, then try again."
        }
    }
}
