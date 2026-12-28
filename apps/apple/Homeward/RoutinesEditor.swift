import SwiftUI

struct NewRoutine: View {
    let api: ChatAPI
    @Environment(\.dismiss) private var dismiss
    @State private var key = UUID()
    @State private var name = ""
    @State private var prompt = ""
    @State private var minutes = 0
    @State private var time = Date.now
    @State private var script = ""
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        SettingsForm {
            Section {
                TextField("Name (optional)", text: $name)
                    .privacySensitive()
                TextField("What should the agent do?", text: $prompt, axis: .vertical)
                    .lineLimit(3...10)
                    .privacySensitive()
                Picker("Repeat", selection: $minutes) {
                    Text("Daily").tag(0)
                    ForEach([15, 30, 60, 180, 360, 720, 1440, 10080], id: \.self) { value in
                        Text(Routine.frequency(value)).tag(value)
                    }
                }
                .tint(Color.quiet)
                if minutes == 0 {
                    DatePicker("Time", selection: $time, displayedComponents: .hourAndMinute)
                    LabeledContent("Time zone", value: TimeZone.current.identifier)
                }
            } footer: {
                Text("This routine starts paused. Open it after saving to turn it on.")
            }
            Section {
                TextField("Shell script (optional)", text: $script, axis: .vertical)
                    .font(.body.monospaced())
                    .lineLimit(2...10)
                    #if os(iOS)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()
                    .privacySensitive()
            } header: {
                Text("Check script")
            } footer: {
                Text("Runs first, to avoid using the model for no reason. Exit 0 to run the routine or 1 to skip it. The agent sees anything the script prints. Limits: 10 seconds and 16 KB. Don’t include secrets.")
            }
            if tooLong {
                Text("Keep the name to 60 characters, and the instructions and script to 4,096 each.").foregroundStyle(Color.quiet)
            }
        }
        .disabled(saving)
        .navigationTitle("New Routine")
        .toolbarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving)
        .interactiveDismissDisabled(saving || !name.isEmpty || !prompt.isEmpty || !script.isEmpty)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save", action: save)
                    .disabled(saving || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || tooLong)
            }
        }
        .routineError($failure)
    }

    private var tooLong: Bool {
        name.utf16.count > 60 || prompt.utf16.count > 4096 || script.utf16.count > 4096
    }

    private func save() {
        saving = true
        let empty = script.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let clock = Calendar.current.dateComponents([.hour, .minute], from: time)
        let daily = minutes == 0 ? String(format: "%02d:%02d", clock.hour ?? 0, clock.minute ?? 0) : nil
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let change = RoutineChange.create(key, name: label.isEmpty ? nil : label, prompt: prompt, minutes: daily == nil ? minutes : 1440,
                                          dailyTime: daily, script: empty ? nil : script)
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
