#if os(macOS)
import SwiftUI
import UniformTypeIdentifiers

enum LogReport {
    static let directory = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/Homeward")
    static let serverLog = directory.appending(path: "server.log")
    static let previousServerLog = directory.appending(path: "server-previous.log")

    @MainActor
    static func save() {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "Homeward Logs \(Date.now.formatted(.iso8601.year().month().day())).txt"
        panel.allowedContentTypes = [.plainText]
        panel.message = "Logs show when Homeward started, stopped, or failed. They don’t include messages or keys."
        let place = LocalServer.manages(.saved()) ? "On this Mac" : "On another computer"

        Task {
            guard await panel.begin() == .OK, let file = panel.url else { return }

            do {
                try await Data(text(server: place).utf8).write(to: file, options: .atomic)
                NSWorkspace.shared.activateFileViewerSelecting([file])
            } catch {
                NSAlert(error: error).runModal()
            }
        }
    }

    @concurrent
    private static func text(server: String) async -> String {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = "\(info["CFBundleShortVersionString"] ?? "") (\(info["CFBundleVersion"] ?? ""))"

        return """
        Homeward \(version)
        macOS \(ProcessInfo.processInfo.operatingSystemVersionString)
        Server: \(server)

        == App, last 3 days ==
        \(appLog())

        == Server, previous ==
        \(contents(of: previousServerLog))

        == Server ==
        \(contents(of: serverLog))
        """
    }

    private static func contents(of file: URL) -> String {
        (try? String(contentsOf: file, encoding: .utf8)) ?? "None"
    }

    private static func appLog() -> String {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(filePath: "/usr/bin/log")
        process.arguments = [
            "show", "--last", "3d", "--style", "compact", "--predicate", "subsystem == \"\(Log.subsystem)\""
        ]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice

        do {
            try process.run()
            let data = try output.fileHandleForReading.readToEnd() ?? Data()
            process.waitUntilExit()
            return String(decoding: data, as: UTF8.self)
        } catch {
            return "Unavailable"
        }
    }
}
#endif
