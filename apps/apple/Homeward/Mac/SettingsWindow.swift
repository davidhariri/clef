#if os(macOS)
import SwiftUI

struct SettingsWindow: View {
    let server: Server

    var body: some View {
        TabView {
            Tab("General", systemImage: "gearshape") {
                SettingsForm {
                    NotificationSettings()
                    NerdModeSetting()
                    if let updater = Updates.updater { UpdateSettings(updater: updater) }
                }
                .frame(height: 340)
            }
            Tab("Server", systemImage: "macmini") {
                Group {
                    if let connection = server.connection {
                        ServerSettings(server: server, connection: connection)
                    } else {
                        ContentUnavailableView("No Server", systemImage: "macmini",
                                               description: Text("Connect to a server in the main window."))
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: 480)
                .pageBackground()
            }
            Tab("Providers", systemImage: "sparkles") {
                connected { ProviderSettings(server: server, connection: $0) }
                    .frame(height: 480)
            }
        }
        .frame(width: 560)
        .toolbarBackground(Color.surface, for: .windowToolbar)
    }

    @ViewBuilder
    private func connected(@ViewBuilder content: (Connection) -> some View) -> some View {
        if let connection = server.connection, !server.paused {
            content(connection).id(connection)
        } else {
            ContentUnavailableView("Not Connected", systemImage: "network.slash",
                                   description: Text("Connect to your server to change this."))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .pageBackground()
        }
    }
}

private struct ServerSettings: View {
    let server: Server
    let connection: Connection
    @State private var changing = false
    @State private var pairing = false

    var body: some View {
        SettingsForm {
            if LocalServer.manages(connection) {
                LocalServerControls(server: server, pair: { pairing = true }, change: { changing = true })
            } else {
                remote
            }
        }
        .sheet(isPresented: $pairing) { PhonePairing(connection: connection) }
        .sheet(isPresented: $changing) {
            SetupView(current: connection, cancel: { changing = false }, connected: change)
        }
    }

    @ViewBuilder
    private var remote: some View {
        Section {
            LabeledContent {
                if server.paused {
                    Button("Reconnect", action: server.reconnect)
                } else {
                    Button("Disconnect", action: server.disconnect)
                }
            } label: {
                ServerStatus(server: server, name: connection.server.host() ?? connection.server.absoluteString)
            }
            LabeledContent("Address") {
                Text(verbatim: connection.server.absoluteString).textSelection(.enabled)
            }
            LabeledContent("Access token") {
                Text("••••••••").accessibilityLabel("Saved")
            }
        } footer: {
            if let error = server.error {
                Text(error.localizedDescription).foregroundStyle(.red)
            } else {
                Text("Disconnecting affects only this Mac. Your address and token stay saved.")
            }
        }
        .disabled(server.reconnecting)

        Section {
            Button("Change Server or Token…") { changing = true }.rowAction()
        }
        .disabled(server.reconnecting)
    }

    private func change(to next: Connection) {
        changing = false
        let leaving = LocalServer.manages(connection) && !LocalServer.manages(next)
        server.connect(next)
        if leaving { Task { await LocalServer.stop() } }
    }
}
#endif
