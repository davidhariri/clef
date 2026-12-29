import SwiftUI

struct ProviderRow<Controls: View>: View {
    let name: String
    let detail: Text
    var failure: String?
    let working: Bool
    @ViewBuilder let controls: Controls

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).font(.headline)
                detail.font(settingsDetail).foregroundStyle(Color.quiet).privacySensitive()
                if let failure { Text(failure).font(settingsDetail).foregroundStyle(.red) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)

            if working {
                ProgressView().controlSize(.small)
            } else {
                controls
                    #if os(iOS)
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    #endif
            }
        }
    }
}

struct ProviderMenu<Items: View>: View {
    let name: String
    @ViewBuilder let items: Items

    var body: some View {
        Menu("Manage") { items }
            .fixedSize()
            .accessibilityLabel("Manage \(name)")
    }
}
