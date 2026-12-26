import SwiftUI

struct NewRoutine: View {
    let api: ChatAPI
    @Environment(\.dismiss) private var dismiss
    @State private var key = UUID()
    @State private var prompt = ""
    @State private var minutes = 1440
    @State private var script = ""
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        Form {
            Section {
                TextField("Message to send", text: $prompt, axis: .vertical)
                    .lineLimit(3...10)
                    .privacySensitive()
                Picker("Repeat", selection: $minutes) {
                    ForEach([15, 30, 60, 180, 360, 720, 1440, 10080], id: \.self) { value in
                        Text(Routine.frequency(value)).tag(value)
                    }
                }
            } footer: {
                Text("This routine starts paused. Open it after saving to turn it on.")
            }
            Section {
                TextField("Shell script (optional)", text: $script, axis: .vertical)
                    .font(.body.monospaced())
                    .lineLimit(2...10)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .privacySensitive()
            } header: {
                Text("Preflight")
            } footer: {
                Text("Exit 0 to send or 1 to skip. Errors also skip the message. The script has 3 seconds and 16 KB of output. Clef discards the output. Don’t include secrets.")
            }
            if tooLong {
                Text("Keep the message and script to 4,096 characters each.").foregroundStyle(.secondary)
            }
        }
        .disabled(saving)
        .navigationTitle("New Routine")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving)
        .interactiveDismissDisabled(saving || !prompt.isEmpty || !script.isEmpty)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save", action: save)
                    .disabled(saving || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || tooLong)
            }
        }
        .routineError($failure)
    }

    private var tooLong: Bool {
        prompt.utf16.count > 4096 || script.utf16.count > 4096
    }

    private func save() {
        saving = true
        let empty = script.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let change = RoutineChange.create(key, prompt: prompt, minutes: minutes, script: empty ? nil : script)
        Task {
            defer { saving = false }
            do {
                _ = try await api.routines(change)
                dismiss()
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}
