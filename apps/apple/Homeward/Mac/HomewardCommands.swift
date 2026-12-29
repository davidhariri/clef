#if os(macOS)
import SwiftUI

struct HomewardCommands: Commands {
    let server: Server
    @FocusedValue(ChatSession.self) private var chat
    @FocusedValue(AgentEditor.self) private var editor
    @Environment(\.openWindow) private var openWindow

    private var managesServer: Bool { !server.paused && server.runsHere }

    var body: some Commands {
        SidebarCommands()

        CommandGroup(after: .appInfo) {
            if let updater = Updates.updater {
                Button("Check for Updates…", systemImage: "arrow.down.circle", action: updater.checkForUpdates)
            }
        }

        CommandGroup(replacing: .newItem) {
            Button("New Agent…", systemImage: "plus") { editor?.create() }
                .keyboardShortcut("n")
                .disabled(editor == nil || chat?.server.readOnly != false || chat?.server.agents.isEmpty != false)
            Button("New Window", systemImage: "macwindow.badge.plus") { openWindow(id: RootView.window) }
                .keyboardShortcut("n", modifiers: [.command, .shift])
            Divider()
            Button("Connect iPhone or iPad…", systemImage: "iphone") { editor?.pairing = true }
                .disabled(editor == nil || chat?.server.reachable != true || !managesServer)
        }

        CommandGroup(after: .appTermination) {
            Button("Quit and Stop Agents", systemImage: "power", action: Quit.stoppingAgents)
                .disabled(!managesServer)
        }

        CommandMenu("Agent") {
            Group {
                Button("Agent Settings…", systemImage: "info.circle") { editor?.configure(chat?.agent) }
                    .keyboardShortcut("i")
                Button(chat?.agent?.pinned == nil ? "Pin" : "Unpin", systemImage: chat?.agent?.pinned == nil ? "pin" : "pin.slash") {
                    if let chat, let agent = chat.agent { editor?.togglePin(agent, on: chat.server) }
                }
                Button("Rename…", systemImage: "pencil") {
                    if let agent = chat?.agent { editor?.rename(agent) }
                }
                .disabled(chat?.agent?.isManaged == false)
                Button("Delete…", systemImage: "trash") { editor?.deleting = chat?.agent }
                    .disabled(chat?.agent?.isRemovable == false)
            }
            .disabled(editor == nil || chat?.agent == nil || chat?.server.readOnly != false)

            Divider()

            Button("Stop All Work", systemImage: "stop.circle") {
                if let chat, let work = chat.activeWork { chat.stopAll(work.id) }
            }
            .keyboardShortcut(".")
            .disabled(chat?.activeWork == nil)
        }

        CommandGroup(replacing: .help) {
            Button("Save Logs…", systemImage: "doc.text", action: LogReport.save)
        }
    }
}
#endif
