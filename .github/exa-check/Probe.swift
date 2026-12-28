import SwiftUI

@main
struct ExaProbe: App {
    @State private var server = Server(
        connection: try! JSONDecoder().decode(Connection.self, from: Data(CommandLine.arguments[1].utf8))
    )

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                ProviderSettings(server: server, connection: server.connection!)
            }
            .homewardStyle()
        }
    }
}
