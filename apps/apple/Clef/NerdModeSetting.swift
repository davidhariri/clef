import SwiftUI

struct NerdModeSetting: View {
    @Bindable private var preferences = Preferences.shared

    var body: some View {
        Section {
            Toggle("Nerd Mode", isOn: $preferences.nerdMode)
        } header: {
            #if os(iOS)
            Text("Advanced")
            #endif
        } footer: {
            Text("Show tool calls, results, available thinking blocks, and token and cache usage. Nerd Mode syncs with iCloud.")
        }
    }
}
