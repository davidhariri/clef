import SwiftUI

struct NerdModeSetting: View {
    @Bindable private var preferences = Preferences.shared

    var body: some View {
        Section {
            Toggle(isOn: $preferences.nerdMode) {
                SettingsRow(symbol: "eyeglasses", title: Text("Nerd Mode"),
                            detail: Text("Show tool calls, thinking and token use in chats"))
            }
        }
    }
}
