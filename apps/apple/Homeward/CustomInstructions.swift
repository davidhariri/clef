import SwiftUI

struct CustomInstructions: View {
    let api: ChatAPI
    let agentName: String
    @Environment(\.dismiss) private var dismiss
    @State private var saved: String?
    @State private var draft = ""
    @State private var saving = false
    @State private var loadFailed = false
    @State private var saveError: String?

    var body: some View {
        SettingsForm {
            Section {
                if saved != nil {
                    TextEditor(text: $draft)
                        .font(.body)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 180, maxHeight: 240)
                        .accessibilityLabel("Custom instructions for \(agentName)")
                        .privacySensitive()
                    Button("Clear", role: .destructive) { draft = "" }
                        .destructiveText()
                        .disabled(draft.isEmpty)
                } else if loadFailed {
                    Button("Retry loading custom instructions") { Task { await load() } }
                } else {
                    ProgressView("Loading custom instructions")
                }
            } header: {
                Text(verbatim: agentName).textCase(nil)
            } footer: {
                Text("Saved in AGENTS.md in this agent’s folder on your server.")
            }
        }
        .disabled(saving)
        .navigationTitle("Custom instructions")
        .toolbarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving)
        .interactiveDismissDisabled(saving || (saved != nil && draft != saved))
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save") { saving = true }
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
        .task(id: saving) {
            if saving { await save() }
        }
    }

    private func load() async {
        guard saved == nil else { return }
        loadFailed = false

        do {
            let text = try await api.customInstructions()
            guard !Task.isCancelled else { return }
            saved = text
            draft = text
        } catch {
            loadFailed = true
        }
    }

    private func save() async {
        defer { saving = false }

        do {
            saved = try await api.customInstructions(change: draft)
            if !Task.isCancelled { dismiss() }
        } catch ChatError.missingChat {
            saveError = ChatError.missingChat.localizedDescription
        } catch ChatError.tooLong {
            saveError = "Shorten your instructions and try again."
        } catch {
            saveError = "Check your connection and server, then try again."
        }
    }
}
