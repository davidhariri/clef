import SwiftUI

@main
struct ScrollProbe: App {
    @State private var paused = false
    let connection = try! JSONDecoder().decode(Connection.self, from: Data(CommandLine.arguments[1].utf8))

    var body: some Scene {
        WindowGroup {
            ChatView(connection: connection, paused: $paused, connected: { _ in })
        }
    }
}
