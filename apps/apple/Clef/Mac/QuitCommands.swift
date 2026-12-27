#if os(macOS)
import SwiftUI

@MainActor
enum Quit {
    private static var stopping = false
    static var managesServer: Bool { !Connection.paused && LocalServer.manages(.saved()) }

    static func stoppingAgents() {
        stopping = true
        NSApp.terminate(nil)
    }

    static func reply(_ app: NSApplication) -> NSApplication.TerminateReply {
        let unused = !LocalServer.keepsRunning || !LocalServer.manages(.saved())
        guard LocalServer.isRunning, stopping || unused else { return .terminateNow }

        Task {
            await LocalServer.stop()
            app.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}

@MainActor
extension NotificationDelegate {
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        Quit.reply(sender)
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        guard Quit.managesServer else { return nil }

        let menu = NSMenu()
        let item = menu.addItem(withTitle: "Quit and Stop Agents", action: #selector(quitAndStopAgents), keyEquivalent: "")
        item.target = self
        return menu
    }

    @objc private func quitAndStopAgents() {
        Quit.stoppingAgents()
    }
}
#endif
