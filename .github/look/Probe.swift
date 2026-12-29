import SwiftUI

let probeConnection = try! JSONDecoder().decode(Connection.self, from: Data(#"{"server":"\#(UserDefaults.standard.string(forKey: "address") ?? "http://127.0.0.1:1")","token":"fixture"}"#.utf8))

struct ProbeView: View {
    let server: Server

    var body: some View { RootView(server: server) }
}
