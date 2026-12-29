#if os(macOS)
import ServiceManagement
import SwiftUI

struct LocalServerControls: View {
    let server: Server
    let pair: () -> Void
    let change: () -> Void
    @AppStorage(LocalServer.keepsRunningKey) private var keepsRunning = true
    @State private var copied = false
    @State private var restarting = false
    @State private var error: String?

    var body: some View {
        Section {
            LabeledContent {
                Button("Restart") { restarting = true }.disabled(restarting)
            } label: {
                ServerStatus(server: server, name: "This Mac", status: restarting ? "Restarting…" : summary)
            }
            if LocalServer.isBlocked {
                Button("Open Login Items…") { SMAppService.openSystemSettingsLoginItems() }.rowAction()
            }
            Toggle("Keep agents working when Homeward is closed", isOn: $keepsRunning)
        } footer: {
            if let error {
                Text(error).foregroundStyle(.red)
            } else {
                Text("Agents work while this Mac is awake. They can use your files and run commands.")
            }
        }
        .task(id: restarting) {
            if restarting { await restart() }
        }

        Section {
            LabeledContent {
                Button("Connect…", action: pair).disabled(!server.reachable)
            } label: {
                SettingsRow(symbol: "ipad.and.iphone", title: Text("iPhone and iPad"),
                            detail: Text("Use your agents anywhere with Tailscale"))
            }
        }

        Section("Advanced") {
            LabeledContent {
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([LocalServer.directory]) }
            } label: {
                SettingsRow(title: Text("Data folder"),
                            detail: Text(verbatim: (LocalServer.directory.path as NSString).abbreviatingWithTildeInPath))
            }
            LabeledContent {
                Button(copied ? "Copied" : "Copy", action: copyKeys)
            } label: {
                SettingsRow(title: Text("Server keys"),
                            detail: Text("For running this server without the app. Anyone with them can use your agents."))
            }
            LabeledContent("Use a different server") {
                Button("Change…", action: change)
            }
        }
    }

    private var summary: String {
        if LocalServer.isBlocked { return "Turned off in System Settings" }
        return server.reachable ? "Running on this Mac" : server.status
    }

    private func restart() async {
        error = nil
        defer { restarting = false }

        do {
            try await LocalServer.relaunch()
            server.retry()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func copyKeys() {
        guard let keys = try? LocalServerKeys.saved() else { return }

        Clipboard.copy("HOMEWARD_TOKEN=\(keys.token)\nHOMEWARD_PROVIDER_KEY=\(keys.provider)")
        copied = true
    }
}
#endif
