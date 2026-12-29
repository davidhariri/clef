import SwiftUI

struct UnreachableView: View {
    let server: Server
    let connection: Connection
    @State private var working = false
    @State private var failure: String?

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "wifi.exclamationmark")
        } description: {
            Text(failure ?? detail)
        } actions: {
            Button(action) { working = true }
                .prominentButton()
                .disabled(working)
        }
        .task(id: working) {
            if working { await recover() }
        }
    }

    private var runsHere: Bool {
        #if os(macOS)
        LocalServer.manages(connection)
        #else
        false
        #endif
    }

    private var title: LocalizedStringKey {
        runsHere ? "Your Agents Aren’t Running" : "Can’t Reach Your Server"
    }

    private var detail: String {
        runsHere
            ? "Homeward stopped working in the background on this Mac."
            : connection.unreachableAdvice ?? "Check your internet connection and that the server is on. Homeward will keep trying."
    }

    private var action: LocalizedStringKey {
        if runsHere { return working ? "Restarting…" : "Restart" }
        return working ? "Trying…" : "Try Again"
    }

    private func recover() async {
        failure = nil
        defer { working = false }

        #if os(macOS)
        if runsHere {
            do {
                try await LocalServer.relaunch()
            } catch {
                failure = error.localizedDescription
            }
        }
        #endif
        server.retry()
        try? await Task.sleep(for: .seconds(1))
    }
}
