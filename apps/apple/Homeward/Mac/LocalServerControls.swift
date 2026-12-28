#if os(macOS)
import ServiceManagement
import SwiftUI

struct LocalServerControls: View {
    let server: Server
    @AppStorage(LocalServer.keepsRunningKey) private var keepsRunning = true
    @State private var copied = false
    @State private var restarting = false
    @State private var error: String?

    var body: some View {
        Section {
            LabeledContent("Status") {
                Text(restarting ? "Restarting…" : summary)
                Button("Restart") { restarting = true }.disabled(restarting)
            }
            if LocalServer.isBlocked {
                Button("Open Login Items…") { SMAppService.openSystemSettingsLoginItems() }
            }
            Toggle("Keep agents working when Homeward is closed", isOn: $keepsRunning)
            LabeledContent("Data") {
                Text(verbatim: (LocalServer.directory.path as NSString).abbreviatingWithTildeInPath)
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([LocalServer.directory]) }
            }
        } footer: {
            if let error {
                Text(error).foregroundStyle(.red)
            } else {
                Text("Homeward runs on this Mac and works while it’s awake. Agents can use your files and run commands.")
            }
        }
        .task(id: restarting) {
            if restarting { await restart() }
        }

        Section {
            LabeledContent("Server keys") {
                Button(copied ? "Copied" : "Copy", action: copyKeys)
            }
        } footer: {
            Text("To run this server without the app, use its data folder and these keys. Anyone with them can use your agents.")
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
