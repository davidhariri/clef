import SwiftUI

@main
struct FadeProbe: App {
    @State private var server = Server(
        connection: try! JSONDecoder().decode(Connection.self, from: Data(#"{"server":"http://127.0.0.1:18787","token":"fixture"}"#.utf8))
    )

    init() {
        #if os(macOS)
        NSLog("REDUCE %d", NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency ? 1 : 0)
        #else
        NavigationTitles.style()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView(server: server).homewardStyle()
                #if os(macOS)
                .buttonBorderShape(.capsule)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 980, height: 680)
        #endif
    }
}
