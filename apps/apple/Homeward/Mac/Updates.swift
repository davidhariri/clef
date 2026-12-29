#if os(macOS)
import Sparkle
import SwiftUI

@MainActor
enum Updates {
    private static let controller = isSigned
        ? SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
        : nil

    static var updater: SPUUpdater? { controller?.updater }

    static func start() {
        _ = controller
    }

    private static var isSigned: Bool {
        let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String
        return key?.isEmpty == false
    }
}

struct UpdateSettings: View {
    let updater: SPUUpdater
    @State private var checks: Bool

    init(updater: SPUUpdater) {
        self.updater = updater
        _checks = State(initialValue: updater.automaticallyChecksForUpdates)
    }

    var body: some View {
        Section {
            Toggle(isOn: $checks) {
                SettingsRow(symbol: "arrow.down.circle", title: Text("Check for updates automatically"),
                            detail: Text("Once a day. Homeward asks before it installs one."))
            }
            .onChange(of: checks) { updater.automaticallyChecksForUpdates = checks }
        }
    }
}
#endif
