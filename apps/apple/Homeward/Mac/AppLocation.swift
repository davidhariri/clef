#if os(macOS)
import AppKit

enum AppLocationError: LocalizedError {
    case failed

    var errorDescription: String? {
        "Homeward couldn’t move itself. Quit Homeward, drag it to your Applications folder in Finder, then open it again."
    }
}

@MainActor
enum AppLocation {
    static var isTemporary: Bool { Bundle.main.bundlePath.contains("/AppTranslocation/") }

    static func moveToApplications() async throws {
        let app = URL(filePath: "/Applications/Homeward.app")

        do {
            try await Task.detached { try install(at: app) }.value
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.createsNewApplicationInstance = true
            try await NSWorkspace.shared.openApplication(at: app, configuration: configuration)
        } catch {
            Log.server.error("Move failed: \(error.localizedDescription, privacy: .public)")
            throw AppLocationError.failed
        }
        NSApp.terminate(nil)
    }

    private nonisolated static func install(at app: URL) throws {
        let files = FileManager.default
        if files.fileExists(atPath: app.path) { try files.trashItem(at: app, resultingItemURL: nil) }
        try files.copyItem(at: Bundle.main.bundleURL, to: app)

        removexattr(app.path, "com.apple.quarantine", XATTR_NOFOLLOW)
        for case let file as URL in files.enumerator(at: app, includingPropertiesForKeys: nil) ?? .init() {
            removexattr(file.path, "com.apple.quarantine", XATTR_NOFOLLOW)
        }
    }
}
#endif
