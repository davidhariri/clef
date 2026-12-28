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
                        NavigationLink("Providers") { ProviderSettings(server: server, connection: connection) }
                        NavigationLink("Connections") { ConnectionSettings(server: server, connection: connection) }
                        NavigationLink("Secrets") { SecretSettings(connection: connection) }
                    }

                    if !server.unreachable { WebSettings(connection: connection) }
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
            LabeledContent("Status", value: server.status)
            address(connection)
            LabeledContent("Access token") {
                Text("••••••••").accessibilityLabel("Saved")
            }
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
        } header: {
            Text("Server")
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

    private func address(_ connection: Connection) -> some View {
        let value = Text(verbatim: connection.server.absoluteString).foregroundStyle(Color.quiet)

        return ViewThatFits(in: .horizontal) {
            HStack {
                Text("Address").fixedSize()
                Spacer()
                value.fixedSize()
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Address")
                value.fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
#endif
