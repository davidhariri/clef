import SwiftUI

struct SettingsForm<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        #if os(macOS)
        Form { content }
            .formStyle(CardFormStyle())
            .pageBackground()
            .softTopEdge()
        #else
        Form { Group { content }.listRowBackground(Color.card) }
            .scrollContentBackground(.hidden)
            .pageBackground()
            .toggleStyle(SwitchToggleStyle(tint: AgentColor.teal.bottom))
        #endif
    }
}
