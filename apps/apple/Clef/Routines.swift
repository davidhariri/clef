import SwiftUI

struct Routine: Decodable, Identifiable, Sendable {
    struct Run: Decodable, Sendable {
        let at: Date
        let status: String

        var outcome: String { Routine.outcome(status) }
    }

    let id: UUID
    let name: String?
    let prompt: String
    let intervalMinutes: Int
    let dailyTime: String?
    let timeZone: String?
    let script: String?
    let nextAt: Date?
    let lastAt: Date?
    let status: String?
    let needsApproval: Bool?
    let history: [Run]?

    var title: String { name ?? prompt }
    var isRunning: Bool { status == "checking" || status == "queued" }

    var frequency: String {
        guard let dailyTime else { return Self.frequency(intervalMinutes) }
        return "Every day at \(Self.clock(dailyTime))"
    }

    var latest: String { Self.outcome(status) }

    static func outcome(_ status: String?) -> String {
        switch status {
        case "done": "Succeeded"
        case "checking": "Running check script"
        case "placed", "queued": "Running"
        case "skip": "Nothing to do"
        case "busy": "Skipped while busy"
        case "stopped": "Stopped"
        case "unavailable": "Failed: model unavailable"
        case "interrupted": "Failed: interrupted"
        case "timeout": "Failed: check script took too long"
        case "outputLimit": "Failed: too much script output"
        case "scriptError": "Failed: check script error"
        case "error": "Failed: no reply"
        default: "No reply"
        }
    }

    static func clock(_ value: String) -> String {
        let parts = value.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2,
              let date = Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: .now)
        else { return value }
        return date.formatted(date: .omitted, time: .shortened)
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
    case missing, conflict, changed

    var errorDescription: String? {
        switch self {
        case .missing: "This routine or agent is no longer available. Check that your server supports routines."
        case .conflict: "Check the list before adding a new routine. Each agent can have up to 16."
        case .changed: "This routine changed or is already running. Pull to refresh, then try again."
        }
    }
}

enum RoutineChange: Sendable {
    case create(UUID, name: String?, prompt: String, minutes: Int, dailyTime: String?, script: String?)
    case enable(UUID, confirmScript: Bool, script: String?, installation: String?, timeZone: String?)
    case pause(UUID)
    case test(UUID)
    case delete(UUID)

    func apply(to request: inout URLRequest) throws {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        switch self {
        case let .create(key, name, prompt, minutes, dailyTime, script):
            request.httpMethod = "POST"
            request.setValue(key.uuidString, forHTTPHeaderField: "Idempotency-Key")
            var body: [String: Any] = ["prompt": prompt, "intervalMinutes": minutes]
            if let dailyTime {
                body["dailyTime"] = dailyTime
                body["timeZone"] = TimeZone.current.identifier
            }
            body["name"] = name
            body["script"] = script
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        case let .enable(id, confirmScript, script, installation, timeZone):
            request.setValue(installation, forHTTPHeaderField: "X-Clef-Installation")
            request.url?.append(component: id.uuidString)
            request.httpMethod = "PATCH"
            var body: [String: Any] = ["enabled": true]
            if confirmScript { body["confirmScript"] = true }
            body["script"] = script
            body["timeZone"] = timeZone
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        case .pause(let id):
            request.url?.append(component: id.uuidString)
            request.httpMethod = "PATCH"
            request.httpBody = try JSONEncoder().encode(["enabled": false])
        case .test(let id):
            request.url?.append(component: id.uuidString)
            request.url?.append(component: "test")
            request.httpMethod = "POST"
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
                                Text(verbatim: item.title).lineLimit(2).privacySensitive()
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
                        Text("Ask \(agentName) in chat to set up or change a routine, or add one here.")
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
        .toolbarTitleDisplayMode(.inline)
        .task(id: phase) { if phase == .active { await load() } }
        .refreshable { await load() }
    }

    private func summary(_ item: Routine) -> String {
        let frequency = item.frequency
        if item.nextAt == nil { return item.needsApproval == true ? "Needs approval · \(frequency)" : "Paused · \(frequency)" }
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

struct RoutineLabel: View {
    let name: String

    var body: some View {
        Label {
            Text(verbatim: name).lineLimit(2).privacySensitive()
        } icon: {
            Image(systemName: "calendar.badge.clock")
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Routine: \(name)")
    }
}

struct RoutineReview: View {
    let api: ChatAPI?
    let id: UUID
    @State private var reviewing: ChatAPI?
    @State private var name: String?

    var body: some View {
        MessageActionCard(
            symbol: "calendar.badge.clock",
            title: "Routine",
            detail: name ?? "Schedule and details",
            action: "View",
            label: "View Routine"
        ) { reviewing = api }
        .disabled(api == nil)
        .task(id: api != nil && reviewing == nil) {
            guard reviewing == nil, let items = try? await api?.routines(), !Task.isCancelled else { return }
            name = items.first { $0.id == id }?.title
        }
        .sheet(item: $reviewing) { api in
            NavigationStack {
                RoutineDetails(api: api, id: id, reviewing: true)
            }
            .sheetSize()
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
    @State private var reviewed: Routine?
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
        .toolbarTitleDisplayMode(.inline)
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
        .task(id: routine?.isRunning) {
            while routine?.isRunning == true, !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                await refresh()
            }
        }
    }

    @ViewBuilder
    private func details(_ routine: Routine) -> some View {
        Group {
            Section(routine.name ?? "Job") {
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
                Button("Test Now") { change(.test(routine.id)) }
                    .disabled(routine.needsApproval == true || routine.isRunning)
            } footer: {
                Text("Runs use the current model and tools and may incur charges. If the agent is busy, a run waits its turn. Only one missed run starts after downtime. A test does the real job once. Reply alerts go to the device that enables the routine, if allowed.")
            }
            if let script = routine.script {
                Section("Check script") {
                    Text(verbatim: script).font(.body.monospaced()).textSelection(.enabled).privacySensitive()
                }
            }
            history(routine)
            Button("Delete Routine", role: .destructive) { confirmDelete = true }
        }
        .alert("Run this script on your server?", isPresented: Binding(get: { reviewed != nil }, set: { if !$0 { reviewed = nil } }), presenting: reviewed) { routine in
            Button("Cancel", role: .cancel) {}
            Button("Enable Routine") { enable(routine) }
        } message: { _ in
            Text("Before each run, the script runs in the agent’s workspace with the server user’s permissions. It can change files outside the workspace and access the network. The agent sees what it prints. Only enable scripts you trust.")
        }
        .alert("Delete Routine?", isPresented: $confirmDelete) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) { change(.delete(routine.id)) }
        } message: {
            Text("Messages already sent will stay in the conversation.")
        }
    }

    @ViewBuilder
    private func history(_ routine: Routine) -> some View {
        let runs = routine.history ?? []
        if routine.isRunning || !runs.isEmpty {
            Section("Recent runs") {
                if routine.isRunning, let started = routine.lastAt { run(started, routine.latest) }
                ForEach(Array(runs.enumerated()), id: \.offset) { _, item in run(item.at, item.outcome) }
            }
        }
    }

    private func run(_ date: Date, _ outcome: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(outcome)
            Text(date.formatted(date: .abbreviated, time: .shortened)).font(.footnote).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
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
            else if routine.needsApproval ?? (routine.script != nil) { reviewed = routine }
            else { enable(routine) }
        }
    }

    private func enable(_ routine: Routine) {
        let local = routine.dailyTime != nil && routine.timeZone == nil
        change(.enable(routine.id, confirmScript: routine.script != nil,
                       script: routine.needsApproval == nil ? nil : routine.script, installation: ReplyNotifications.shared.installation,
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
