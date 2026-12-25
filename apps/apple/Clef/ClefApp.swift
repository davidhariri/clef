import SwiftUI

@main
struct ClefApp: App {
    @Environment(\.scenePhase) private var phase
    @State private var connection = Connection.saved()
    @State private var session = UUID()

    var body: some Scene {
        WindowGroup {
            if let connection {
                ChatView(connection: connection) {
                    self.connection = $0
                    session = UUID()
                }
                .id(session)
            } else {
                ConnectionView { connection = $0 }
            }
        }
        .onChange(of: phase, initial: true) {
            if phase == .active { Preferences.shared.refresh() }
            if phase == .background { Preferences.shared.flushTint() }
        }
    }
}
