import SwiftUI

struct WebSettings: View {
    let connection: Connection
    @Environment(\.scenePhase) private var phase
    @State private var internet: Bool?
    @State private var saving = false
    @State private var failed = false
    @State private var revision = 0

    var body: some View {
        Section {
            if internet != nil {
                Toggle("Internet access", isOn: setting)
            } else if failed {
                Button("Retry loading Internet access") { Task { await refresh() } }
            } else {
                ProgressView("Loading Internet access")
            }
        } footer: {
            if failed {
                Text("Couldn’t confirm Internet access. Check your connection and server version.")
            } else {
                Text("Applies to all agents on this server. Mwmbl receives search queries. Your server reads public pages directly, so sites can see its IP address.")
            }
        }
        .disabled(saving)
        .task(id: phase) {
            if phase == .active { await refresh() }
        }
    }

    private var setting: Binding<Bool> {
        Binding {
            internet ?? false
        } set: { value in
            guard !saving, internet != value else { return }

            revision += 1
            internet = value
            saving = true
            Task { await refresh(change: value) }
        }
    }

    private func refresh(change: Bool? = nil) async {
        guard !saving || change != nil else { return }
        defer { if change != nil { saving = false } }

        let requestedRevision = revision
        let latest = try? await ChatAPI.internetAccess(connection, change: change)
        guard !Task.isCancelled, requestedRevision == revision else { return }

        internet = latest
        failed = latest == nil
    }
}
