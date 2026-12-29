import SwiftUI

struct PersonAvatar: View {
    let name: String
    let size: CGFloat

    var body: some View {
        Text(verbatim: name.first.map { String($0).uppercased() } ?? "")
            .font(.system(size: size * 0.44, weight: .semibold, design: .rounded))
            .foregroundStyle(Color.ink)
            .frame(width: size, height: size)
            .background(Color.selectedRow, in: Circle())
            .accessibilityHidden(true)
    }
}
