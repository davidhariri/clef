import SwiftUI

struct PersonRow<Accessory: View>: View {
    let person: Person
    let detail: String?
    @ViewBuilder let accessory: Accessory

    var body: some View {
        HStack(spacing: 12) {
            PersonAvatar(name: person.name, size: 34)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: person.name).foregroundStyle(Color.ink)
                if let detail { Text(verbatim: detail).font(settingsDetail).foregroundStyle(Color.quiet) }
            }
            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            Spacer(minLength: 0)
            accessory
        }
        .accessibilityElement(children: .combine)
    }
}

extension PersonRow where Accessory == EmptyView {
    init(person: Person, detail: String?) {
        self.init(person: person, detail: detail) { EmptyView() }
    }
}
