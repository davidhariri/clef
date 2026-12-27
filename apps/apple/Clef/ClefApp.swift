import SwiftUI

@main
struct ClefApp: App {
    @Environment(\.scenePhase) private var phase
    #if os(macOS)
    @NSApplicationDelegateAdaptor(NotificationDelegate.self) private var delegate
    #else
    @UIApplicationDelegateAdaptor(NotificationDelegate.self) private var delegate
    #endif
    @State private var server: Server

    init() {
        let server = Server()
        _server = State(initialValue: server)
        #if os(macOS)
        ReplyWatch(server: server).start()
        #endif
    }

    var body: some Scene {
        WindowGroup(id: RootView.window) { RootView(server: server) }
            #if os(macOS)
            .defaultSize(width: 980, height: 680)
            .commands { ClefCommands() }
            #endif
            .onChange(of: phase, initial: true) {
                if phase == .active { Preferences.shared.refresh() }
            }

        #if os(macOS)
        Settings { SettingsWindow(server: server) }
        #endif
    }
}
