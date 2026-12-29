import SwiftUI

@main
enum Launch {
    static func main() {
        #if os(macOS)
        if CommandLine.arguments.contains(ServerProcess.argument) { ServerProcess.run() }
        #endif
        HomewardApp.main()
    }
}

struct HomewardApp: App {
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
        Updates.start()
        if LocalServer.manages(server.connection) {
            Task { _ = try? await LocalServer.start() }
        }
        #else
        NavigationTitles.style()
        #endif
    }

    private var linked: Connection? {
        #if os(iOS)
        if phase == .background { return nil }
        #endif
        return server.paused ? nil : server.connection
    }

    var body: some Scene {
        WindowGroup(id: RootView.window) {
            RootView(server: server)
                .homewardStyle()
                #if os(macOS)
                .buttonBorderShape(.capsule)
                #endif
        }
            #if os(macOS)
            .defaultSize(width: 980, height: 680)
            .commands { HomewardCommands() }
            #endif
            .onChange(of: phase, initial: true) {
                if phase == .active { Preferences.shared.refresh() }
            }
            .onChange(of: linked, initial: true) { DeviceLink.shared.follow(linked) }

        #if os(macOS)
        Settings { SettingsWindow(server: server).homewardStyle().buttonBorderShape(.capsule) }
        #endif
    }
}
