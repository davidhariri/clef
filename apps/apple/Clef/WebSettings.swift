import SwiftUI

struct WebPermissions: Decodable, Sendable {
    var webSearch: Bool
    var webRead: Bool
}

struct WebSettings: View {
    let connection: Connection
    @Environment(\.scenePhase) private var phase
    @State private var permissions: WebPermissions?
    @State private var saving = false
    @State private var failed = false

    var body: some View {
        Section {
            if permissions != nil {
                Toggle("Web search", isOn: setting("webSearch", \.webSearch))
                Toggle("Read web pages", isOn: setting("webRead", \.webRead))
            } else if failed {
                Button("Retry loading permissions") { Task { await refresh() } }
            } else {
                ProgressView("Loading permissions")
            }
        } header: {
            Text("Web access")
        } footer: {
            if failed {
                Text("Couldn’t confirm permissions. Check your connection and server version.")
            } else {
                Text("Applies to all chats on this server. Searches send queries to Mwmbl. Reading pages sends public URLs to Jina Reader.")
            }
        }
        .disabled(saving)
        .task(id: phase) {
            if phase == .active { await refresh() }
        }
    }

    private func setting(_ key: String, _ field: WritableKeyPath<WebPermissions, Bool>) -> Binding<Bool> {
        Binding {
            permissions?[keyPath: field] ?? false
        } set: { value in
            guard !saving, permissions?[keyPath: field] != value else { return }

            permissions?[keyPath: field] = value
            saving = true
            Task { await refresh(change: [key: value]) }
        }
    }

    private func refresh(change: [String: Bool]? = nil) async {
        guard !saving || change != nil else { return }
        defer { if change != nil { saving = false } }

        do {
            let latest = try await ChatAPI.permissions(connection, change: change)
            try Task.checkCancellation()
            permissions = latest
            failed = false
        } catch {
            guard !Task.isCancelled else { return }

            permissions = nil
            failed = true
        }
    }
}
