import SwiftUI
@main
struct LookProbe: App {
    @State private var server: Server
    @State private var editor = AgentEditor()
    @State private var selection: String?
    private let dark = UserDefaults.standard.bool(forKey: "dark")
    private let pad = UserDefaults.standard.bool(forKey: "pad")
    init() {
        #if os(macOS)
        _server = State(initialValue: Server(connection: try! Connection(address: "http://127.0.0.1:8799", token: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")))
        #else
        let server = Server(connection: try! Connection(address: "https://homeward.invalid", token: "look"))
        let rows = [("Chief", "Your week looks clear until Thursday."), ("Shopper", "Found two that ship by Friday."), ("Research", "Three papers are worth a read."), ("Trip planning", "The 9:40 train is the better choice."), ("Garden", "Water the tomatoes tonight.")]
        server.receive(rows.enumerated().map { index, row in
            Conversation(id: "\(index + 1)", title: row.0, tint: nil, shape: AgentShape.allCases[index % 4], status: "idle", lastMessage: row.1, activity: Double(index), unread: index == 3 ? 2 : 0, pinned: index == 0 ? 0 : index == 2 ? 1 : nil)
        })
        _server = State(initialValue: server)
        #endif
    }
    var body: some Scene {
        WindowGroup {
            Group {
                #if os(macOS)
                RootView(server: server).buttonBorderShape(.capsule).frame(width: 980, height: 680)
                    .task { await report() }
                #else
                if pad {
                    NavigationSplitView { list(false) } detail: { Color.surface.ignoresSafeArea() }
                } else {
                    NavigationStack { list(true) }
                }
                #endif
            }
            .homewardStyle()
            .preferredColorScheme(dark ? .dark : .light)
        }
        #if os(macOS)
        .commands { HomewardCommands() }
        #endif
    }
    #if os(iOS)
    func list(_ compact: Bool) -> some View {
        AgentList(server: server, editor: editor, selection: $selection, open: nil, lastMessageID: nil, compact: compact) { _ in }
    }
    #else
    func report() async {
        while true {
            try? await Task.sleep(for: .milliseconds(500))
            guard let window = NSApp.windows.first(where: { $0.isVisible && $0.frame.width > 500 }), let content = window.contentView else { continue }
            NSApp.activate()
            window.setFrameTopLeftPoint(NSPoint(x: 40, y: NSScreen.main!.frame.maxY - 60))
            func tables(_ view: NSView) -> [NSTableView] { (view as? NSTableView).map { [$0] } ?? view.subviews.flatMap(tables) }
            guard let table = tables(content.superview ?? content).first else { continue }
            let top = NSScreen.main!.frame.maxY
            let rows = (0..<table.numberOfRows).map { row -> String in
                let box = window.convertToScreen(table.convert(table.rect(ofRow: row), to: nil))
                return "\(Int(box.midX)) \(Int(top - box.midY)) \(Int(box.height))"
            }
            try? (["\(window.windowNumber)"] + rows).joined(separator: "\n").write(toFile: "/tmp/rows", atomically: true, encoding: .utf8)
        }
    }
    #endif
}
