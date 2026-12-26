import SwiftUI

struct Routine: Decodable, Identifiable, Sendable {
    let id: UUID
    let prompt: String
    let intervalMinutes: Int
    let dailyTime: String?
    let timeZone: String?
    let script: String?
    let nextAt: Date?
    let lastAt: Date?
    let status: String?

    var frequency: String {
        guard let dailyTime else { return Self.frequency(intervalMinutes) }
        return "Daily at \(dailyTime)"
    }

    var latest: String {
        switch status {
        case "done": "Completed"
        case "checking": "Checking preflight"
        case "placed", "queued": "In progress"
        case "skip": "Skipped by preflight"
        case "busy": "Skipped while busy"
        case "unavailable": "Model unavailable"
        case "interrupted": "Interrupted"
        case "timeout": "Preflight timed out"
        case "outputLimit": "Too much script output"
        case "scriptError": "Preflight failed"
        case "error": "Couldn’t start"
        default: "No reply"
        }
    }

    static func frequency(_ minutes: Int) -> String {
        switch minutes {
        case 60: "Every hour"
        case 1440: "Every 24 hours"
        case 10080: "Every 7 days"
        case _ where minutes.isMultiple(of: 60): "Every \(minutes / 60) hours"
        default: "Every \(minutes) minutes"
        }
    }
}

enum RoutineError: LocalizedError {
    case missing, conflict

    var errorDescription: String? {
        switch self {
        case .missing: "This routine or agent is no longer available. Check that your server supports routines."
        case .conflict: "Check the list before adding a new routine. Each agent can have up to 16."
        }
    }
}

enum RoutineChange: Sendable {
    case create(UUID, prompt: String, minutes: Int, dailyTime: String?, script: String?)
    case enable(UUID, confirmScript: Bool, installation: String?, timeZone: String?)
    case pause(UUID)
    case delete(UUID)

    func apply(to request: inout URLRequest) throws {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        switch self {
        case let .create(key, prompt, minutes, dailyTime, script):
            request.httpMethod = "POST"
            request.setValue(key.uuidString, forHTTPHeaderField: "Idempotency-Key")
            var body: [String: Any] = ["prompt": prompt, "intervalMinutes": minutes]
            if let dailyTime {
                body["dailyTime"] = dailyTime
                body["timeZone"] = TimeZone.current.identifier
            }
            body["script"] = script
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        case let .enable(id, confirmScript, installation, timeZone):
            request.setValue(installation, forHTTPHeaderField: "X-Clef-Installation")
            request.url?.append(component: id.uuidString)
            request.httpMethod = "PATCH"
            var body: [String: Any] = ["enabled": true]
            if confirmScript { body["confirmScript"] = true }
            body["timeZone"] = timeZone
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        case .pause(let id):
            request.url?.append(component: id.uuidString)
            request.httpMethod = "PATCH"
            request.httpBody = try JSONEncoder().encode(["enabled": false])
        case .delete(let id):
            request.url?.append(component: id.uuidString)
            request.httpMethod = "DELETE"
        }
    }
}

struct Routines: View {
    let api: ChatAPI
    let agentName: String
    @Environment(\.scenePhase) private var phase
    @State private var items: [Routine]?
    @State private var failed = false

    var body: some View {
        Form {
            if let items {
                Section {
                    ForEach(items) { item in
                        NavigationLink {
                            RoutineDetails(api: api, id: item.id)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: item.prompt).lineLimit(2).privacySensitive()
                                Text(summary(item)).font(.subheadline).foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    NavigationLink {
                        NewRoutine(api: api)
                    } label: {
                        Label("New Routine", systemImage: "plus").foregroundStyle(.tint)
                    }
                    .disabled(items.count >= 16)
                } footer: {
                    if items.count >= 16 {
                        Text("Each agent can have up to 16 routines. Delete one to add another.")
                    } else {
                        Text("Schedule messages for \(agentName) on your server. Open a routine to turn it on or pause it.")
                    }
                }
            }
            if failed {
                Button("Retry loading routines") { Task { await load() } }
            } else if items == nil {
                ProgressView("Loading routines")
            }
        }
        .navigationTitle("Routines")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: phase) { if phase == .active { await load() } }
        .refreshable { await load() }
    }

    private func summary(_ item: Routine) -> String {
        let frequency = item.frequency
        if item.nextAt == nil { return "Paused · \(frequency)" }
        return item.lastAt == nil ? frequency : "\(frequency) · \(item.latest)"
    }

    private func load() async {
        do {
            let list = try await api.routines()
            guard !Task.isCancelled else { return }
            items = list
            failed = false
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

struct RoutineReview: View {
    let api: ChatAPI
    let id: UUID
    @State private var reviewing = false

    var body: some View {
        Button { reviewing = true } label: {
            Label("Review Routine", systemImage: "calendar.badge.clock")
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .sheet(isPresented: $reviewing) {
            NavigationStack {
                RoutineDetails(api: api, id: id, reviewing: true)
            }
        }
    }
}

struct RoutineDetails: View {
    let api: ChatAPI
    let id: UUID
    var reviewing = false
    @State private var routine: Routine?
    @State private var loadError: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var revision = 0
    @State private var confirmScript = false
    @State private var confirmDelete = false
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        Form {
            if let routine {
                details(routine)
            } else if let loadError {
                Section {
                    Button("Try Again") { Task { await refresh() } }
                } footer: {
                    Text(loadError)
                }
            } else {
                ProgressView("Loading routine")
            }
        }
        .disabled(saving)
        .navigationTitle("Routine")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving)
        .toolbar {
            if reviewing {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.disabled(saving)
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .routineError($failure)
        .refreshable { await refresh() }
        .task(id: phase) { if phase == .active { await refresh() } }
    }

    @ViewBuilder
    private func details(_ routine: Routine) -> some View {
        Group {
            Section("Message") {
                Text(verbatim: routine.prompt).textSelection(.enabled).privacySensitive()
            }
            Section {
                LabeledContent("Repeat", value: routine.frequency)
                if routine.dailyTime != nil {
                    LabeledContent("Time zone", value: routine.timeZone ?? TimeZone.current.identifier)
                }
                Toggle("Enabled", isOn: enabled(routine))
                if let next = routine.nextAt {
                    LabeledContent("Next", value: next.formatted(date: .abbreviated, time: .shortened))
                }
                if let last = routine.lastAt {
                    LabeledContent("Last run") {
                        VStack(alignment: .trailing) {
                            Text(routine.latest)
                            Text(last.formatted(date: .abbreviated, time: .shortened)).font(.footnote)
                        }
                    }
                }
            } footer: {
                Text("Runs use the current model and tools and may incur charges. Busy agents skip a run. Only one missed run starts after downtime. Reply alerts go to the device that enables the routine, if allowed.")
            }
            if let script = routine.script {
                Section("Preflight script") {
                    Text(verbatim: script).font(.body.monospaced()).textSelection(.enabled).privacySensitive()
                }
            }
            Button("Delete Routine", role: .destructive) { confirmDelete = true }
        }
        .alert("Run this script on your server?", isPresented: $confirmScript) {
            Button("Cancel", role: .cancel) {}
            Button("Enable Routine") { enable(routine) }
        } message: {
            Text("Before each message, the script runs in the agent’s workspace with the server user’s permissions. It can change files outside the workspace and access the network. Only enable scripts you trust.")
        }
        .alert("Delete Routine?", isPresented: $confirmDelete) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) { change(.delete(routine.id)) }
        } message: {
            Text("Messages already sent will stay in the conversation.")
        }
    }

    private func refresh() async {
        guard !saving else { return }
        revision += 1
        let current = revision
        loadError = nil
        do {
            let items = try await api.routines()
            guard !Task.isCancelled, current == revision else { return }
            guard let item = items.first(where: { $0.id == id }) else { throw RoutineError.missing }
            routine = item
        } catch {
            guard !Task.isCancelled, current == revision else { return }
            routine = nil
            loadError = error.localizedDescription
        }
    }

    private func enabled(_ routine: Routine) -> Binding<Bool> {
        Binding { routine.nextAt != nil } set: { value in
            if !value { change(.pause(routine.id)) }
            else if routine.script != nil { confirmScript = true }
            else { enable(routine) }
        }
    }

    private func enable(_ routine: Routine) {
        let local = routine.dailyTime != nil && routine.timeZone == nil
        change(.enable(routine.id, confirmScript: routine.script != nil, installation: ReplyNotifications.shared.installation,
                       timeZone: local ? TimeZone.current.identifier : nil))
    }

    private func change(_ change: RoutineChange) {
        guard !saving else { return }
        revision += 1
        saving = true
        Task {
            defer { saving = false }
            do {
                let items = try await api.routines(change)
                guard let updated = items.first(where: { $0.id == id }) else {
                    dismiss()
                    return
                }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { routine = updated }
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}

extension View {
    func routineError(_ error: Binding<String?>) -> some View {
        alert("Couldn’t save routine", isPresented: Binding(
            get: { error.wrappedValue != nil },
            set: { if !$0 { error.wrappedValue = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(error.wrappedValue ?? "")
        }
    }
}
