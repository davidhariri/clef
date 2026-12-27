import SwiftUI

struct MessageCard: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous)

        content
            .background(Color.card, in: shape)
            .clipShape(shape)
            .overlay {
                shape.strokeBorder(.separator.opacity(0.8)).allowsHitTesting(false)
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

extension MessageActionCard where Icon == MessageCardTile {
    init(symbol: String, title: String, detail: String, action: String, outcome: String? = nil, label: String,
         finished: Bool = false, perform: @escaping () -> Void) {
        self.init(icon: MessageCardTile(content: Text(Image(systemName: symbol))), title: title, detail: detail,
                  action: action, outcome: outcome, label: label, finished: finished, perform: perform)
    }
}

struct MessageActionCard<Icon: View>: View {
    let icon: Icon
    let title: String
    let detail: String
    let action: String
    var outcome: String?
    let label: String
    var finished = false
    var working = false
    var checking = false
    let perform: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .footnote) private var detailWidth: CGFloat = 110

    var body: some View {
        Button(action: perform) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 18) {
                    description
                    status(.trailing)
                }

                VStack(alignment: .leading, spacing: 10) {
                    description
                    status(.leading)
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
            icon

            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: title).font(.subheadline.weight(.semibold))
                Text(verbatim: detail)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(idealWidth: detailWidth, maxWidth: .infinity, alignment: .leading)
            }
            .multilineTextAlignment(.leading)
        }
    }

    private func status(_ edge: HorizontalAlignment) -> some View {
        ZStack(alignment: Alignment(horizontal: edge, vertical: .center)) {
            if let outcome {
                HStack(spacing: 5) {
                    Image(systemName: "checkmark").font(.footnote.weight(.semibold))
                    Text(outcome).font(.subheadline)
                }
                .foregroundStyle(.secondary)
                .opacity(finished ? 1 : 0)
            }

            Text(action)
                .opacity(working ? 0 : 1)
                .overlay {
                    if working { ProgressView().controlSize(.small).environment(\.colorScheme, colorScheme == .dark ? .light : .dark) }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.surface)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Color.primary, in: Capsule())
                .opacity(finished ? 0 : 1)
        }
        .opacity(checking ? 0 : 1)
    }
}

struct MessageCardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(Color(.tertiarySystemFill).opacity(configuration.isPressed ? 1 : 0))
    }
}
