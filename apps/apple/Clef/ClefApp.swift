import SwiftUI

@main
struct ClefApp: App {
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
    }
}
