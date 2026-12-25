import SwiftUI

@main
struct ClefApp: App {
    @Environment(\.scenePhase) private var phase
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var delegate
    @State private var connection = Connection.saved()
    @State private var connectionID = UUID()
    @AppStorage(Connection.pauseKey) private var paused = false

    var body: some Scene {
        WindowGroup {
            if let connection {
                ChatView(connection: connection, paused: $paused, connected: connect)
                    .id(connectionID)
            } else {
                NavigationStack { ConnectionView(connected: connect) }
            }
        }
        .onChange(of: phase, initial: true) {
            if phase == .active { Preferences.shared.refresh() }
            if phase == .background { Preferences.shared.flushTint() }
        }
    }

    private func connect(_ next: Connection) {
        if let connection, next != connection {
            if !paused { ReplyNotifications.shared.disconnect(connection) }
            connectionID = UUID()
        }

        connection = next
        paused = false
    }
}
