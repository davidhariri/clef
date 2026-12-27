import SwiftUI

struct MessageCard: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        content
            .background(Color(.secondarySystemGroupedBackground), in: shape)
            .clipShape(shape)
            .overlay {
                shape.strokeBorder(Color(.separator).opacity(0.8)).allowsHitTesting(false)
            }
    }
}

struct MessageCardTile: View {
    let content: Text
    var fill = Color(.tertiarySystemFill)
    var foreground = Color.secondary
    @ScaledMetric(relativeTo: .body) private var size = 28

    var body: some View {
        content
            .font(.subheadline.weight(.medium))
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .foregroundStyle(foreground)
            .frame(width: size, height: size)
            .background(fill, in: RoundedRectangle(cornerRadius: size * 0.29, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct MessageActionCard: View {
    let symbol: String
    let title: String
    let detail: String
    let action: String
    let label: String
    var finished = false
    let perform: () -> Void

    var body: some View {
        Button(action: perform) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) {
                    description
                    Spacer(minLength: 8)
                    status
                }

                VStack(alignment: .leading, spacing: 10) {
                    description
                    status
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(14)
            .contentShape(Rectangle())
        }
        .buttonStyle(MessageCardButtonStyle())
        .disabled(finished)
        .frame(maxWidth: 380)
        .modifier(MessageCard())
        .accessibilityLabel(label)
        .accessibilityValue("\(title), \(detail)")
    }

    private var description: some View {
        HStack(spacing: 10) {
            MessageCardTile(content: Text(Image(systemName: symbol)))

            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: title).font(.subheadline.weight(.semibold))
                Text(verbatim: detail)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .multilineTextAlignment(.leading)
        }
    }

    @ViewBuilder
    private var status: some View {
        if finished {
            Label(action, systemImage: "checkmark")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(.vertical, 7)
        } else {
            Text(action)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color(.systemBackground))
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Color.primary, in: Capsule())
        }
    }
}

struct MessageCardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(Color(.tertiarySystemFill).opacity(configuration.isPressed ? 1 : 0))
    }
}
