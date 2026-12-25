import SwiftUI

struct SettingsView: View {
    let connection: Connection
    let status: String
    let notice: ChatError?
    let paused: Bool
    let reconnecting: Bool
    let toggleConnection: () -> Void
    let connected: (Connection) -> Void
    @Environment(\.dismiss) private var dismiss
    @Bindable private var preferences = Preferences.shared

    var body: some View {
        NavigationStack {
            Form {
                server
                if !paused {
                    Section {
                        NavigationLink("Custom instructions") {
                            CustomInstructions(connection: connection)
                        }
                    }
                    WebSettings(connection: connection)
                }

                Section {
                    ColorPicker("Tint color", selection: $preferences.tint.color, supportsOpacity: false)
                } footer: {
                    Text("Tint color and Nerd Mode sync across your devices with iCloud.")
                }

                if !paused { NotificationSettings() }

                Section {
                    Toggle("Nerd Mode", isOn: $preferences.nerdMode)
                } header: {
                    Text("Advanced")
                } footer: {
                    Text("Show tool calls, results, available thinking blocks, and token and cache usage.")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private var server: some View {
        Section {
            LabeledContent("Status", value: status)
            address
            LabeledContent("Access token") {
                Text("••••••••").accessibilityLabel("Saved")
            }
            NavigationLink("Change Server or Token") {
                ConnectionView(server: connection.server) { next in
                    connected(next)
                    dismiss()
                }
            }
            .disabled(reconnecting)
            if paused {
                Button("Reconnect", action: toggleConnection)
                    .disabled(reconnecting)
            } else {
                Button("Disconnect", action: toggleConnection)
                    .tint(.red)
            }
        } header: {
            Text("Server")
        } footer: {
            if let notice {
                Text(notice.localizedDescription).foregroundStyle(.red)
            } else if paused {
                Text("Your address and token are saved on this device.")
            } else {
                Text("Disconnecting affects only this device. Your address and token stay saved.")
            }
        }
    }

    private var address: some View {
        let value = Text(verbatim: connection.server.absoluteString).foregroundStyle(.secondary)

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
