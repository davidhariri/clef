import SwiftUI

let probeConnection = try! JSONDecoder().decode(Connection.self, from: Data(#"{"server":"\#(UserDefaults.standard.string(forKey: "address") ?? "http://127.0.0.1:1")","token":"fixture"}"#.utf8))

struct ProbeView: View {
    let server: Server

    var body: some View {
        #if os(iOS)
        if UserDefaults.standard.bool(forKey: "settings") {
            SettingsView(server: server).task { await ReplyNotifications.shared.connect(probeConnection) }
        } else {
            RootView(server: server)
        }
        #else
        RootView(server: server)
        #endif
    }
}
