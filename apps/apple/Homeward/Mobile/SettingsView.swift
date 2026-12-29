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
                    if server.isMine {
                        Section {
                            NavigationLink { ProviderSettings(server: server, connection: connection) } label: {
                                SettingsRow(symbol: "sparkles", title: Text("Providers"), detail: Text("ChatGPT, Claude, Gemini and web search"))
                            }
                        }
                    }
                    NotificationSettings()
                }

                NerdModeSetting()
                if !server.isMine, !server.paused { LeaveServer(server: server) }
            }
            .task { try? await server.refreshPeople() }
            .navigationTitle("Settings")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private func names(_ people: PeopleOverview) -> String {
        people.others.isEmpty ? "Only you" : people.others.map(\.name).formatted(.list(type: .and))
    }

    private func details(_ connection: Connection) -> some View {
        Section {
            ServerStatus(server: server, name: connection.server.host() ?? connection.server.absoluteString)
            if !server.paused, let people = server.people {
                if people.isMine {
                    NavigationLink { PeopleSettings(server: server, connection: connection) } label: {
                        SettingsRow(symbol: "person.2", title: Text("People"), detail: Text(verbatim: names(people)))
                    }
                } else if let me = people.me {
                    LabeledContent("Signed in as") { Text(verbatim: me.name) }
                }
                NavigationLink { DeviceSettings(server: server, connection: connection) } label: {
                    SettingsRow(symbol: "macbook.and.iphone", title: Text("Your Devices"))
                }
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
