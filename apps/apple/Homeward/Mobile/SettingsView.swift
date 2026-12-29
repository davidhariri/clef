#if os(iOS)
import SwiftUI

struct SettingsView: View {
    let server: Server
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SettingsForm {
                if let connection = server.connection { details(connection) }
                if let connection = server.connection, !server.paused {
                    Section {
                        NavigationLink { ProviderSettings(server: server, connection: connection) } label: {
                            SettingsRow(symbol: "sparkles", title: Text("Providers"), detail: Text("ChatGPT, Claude, Gemini and web search"))
                        }
                    }
                    NotificationSettings()
                }

                NerdModeSetting()
            }
            .navigationTitle("Settings")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private func details(_ connection: Connection) -> some View {
        Section {
            ServerStatus(server: server, name: connection.server.host() ?? connection.server.absoluteString)
            NavigationLink("Change Server or Token") {
                ConnectionView(server: connection.server) { next in
                    server.connect(next)
                    dismiss()
                }
            }
            .disabled(server.reconnecting)
            if server.paused {
                Button("Reconnect", action: server.reconnect)
                    .disabled(server.reconnecting)
            } else {
                Button("Disconnect", action: server.disconnect)
                    .tint(.red)
            }
        } footer: {
            if let error = server.error {
                Text(error.localizedDescription).foregroundStyle(.red)
            } else if server.paused {
                Text("Your address and token are saved on this device.")
            } else {
                Text("Disconnecting affects only this device. Your address and token stay saved.")
            }
        }
    }
}
#endif
