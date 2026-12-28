#if os(macOS)
import SwiftUI

struct SettingsWindow: View {
    let server: Server

    var body: some View {
        TabView {
            Tab("Server", systemImage: "network") {
                SettingsForm {
                    if let connection = server.connection {
                        ServerSettings(server: server, connection: connection)
                        if !server.readOnly { WebSettings(connection: connection) }
                    } else {
                        Text("Connect to a server in the main window.").foregroundStyle(Color.quiet)
                    }
                }
            }
            Tab("Providers", systemImage: "sparkles") {
                connected { ProviderSettings(server: server, connection: $0) }
            }
            Tab("Connections", systemImage: "powerplug") {
                connected { ConnectionSettings(server: server, connection: $0) }
            }
            Tab("Secrets", systemImage: "key") {
                connected { SecretSettings(connection: $0) }
            }
            Tab("Alerts", systemImage: "bell.badge") {
                SettingsForm { NotificationSettings() }
            }
            Tab("Advanced", systemImage: "gearshape.2") {
                SettingsForm {
                    NerdModeSetting()
                    if let updater = Updates.updater { UpdateSettings(updater: updater) }
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 540, height: 380)
        .toolbarBackground(Color.surface, for: .windowToolbar)
    }

    @ViewBuilder
    private func connected(@ViewBuilder content: (Connection) -> some View) -> some View {
        if let connection = server.connection, !server.paused {
            content(connection).id(connection)
        } else {
            ContentUnavailableView("Not Connected", systemImage: "network.slash",
                                   description: Text("Connect to your server to change this."))
        }
    }
}

private struct ServerSettings: View {
    let server: Server
    let connection: Connection
    @State private var changing = false
    @State private var pairing = false

    var body: some View {
        Group {
            if LocalServer.manages(connection) {
                Section {
                    LabeledContent("iPhone and iPad") {
                        Button("Connect…") { pairing = true }.disabled(!server.reachable)
                    }
                } footer: {
                    Text("Use your agents from your other devices with Tailscale.")
                }
                LocalServerControls(server: server)
                Section {
                    LabeledContent("Use a different server") {
                        Button("Change…") { changing = true }
                    }
                }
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
            LabeledContent("Status", value: server.status)
            LabeledContent("Address") {
                Text(verbatim: connection.server.absoluteString).textSelection(.enabled)
            }
            LabeledContent("Access token") {
                Text("••••••••").accessibilityLabel("Saved")
            }
            LabeledContent("Connection") {
                Button("Change…") { changing = true }
                if server.paused {
                    Button("Reconnect", action: server.reconnect)
                } else {
                    Button("Disconnect", action: server.disconnect)
                }
            }
            .disabled(server.reconnecting)
        } footer: {
            if let error = server.error {
                Text(error.localizedDescription).foregroundStyle(.red)
            } else if server.paused {
                Text("Your address and token are saved on this Mac.")
            } else {
                Text("Disconnecting affects only this Mac. Your address and token stay saved.")
            }
        }
    }

    private func change(to next: Connection) {
        changing = false
        let leaving = LocalServer.manages(connection) && !LocalServer.manages(next)
        server.connect(next)
        if leaving { Task { await LocalServer.stop() } }
    }
}
#endif
