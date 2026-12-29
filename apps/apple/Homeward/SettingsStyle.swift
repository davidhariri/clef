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

struct SettingsRow<Accessory: View>: View {
    var symbol: String?
    let title: Text
    var detail: Text?
    @ViewBuilder let accessory: Accessory
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 12) {
            if let symbol { MessageCardTile(content: Text(Image(systemName: symbol))) }
            VStack(alignment: .leading, spacing: 1) {
                title.foregroundStyle(Color.ink)
                if let detail {
                    detail.font(settingsDetail).foregroundStyle(Color.quiet).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            Spacer(minLength: 0)
            accessory.foregroundStyle(Color.quiet)
        }
    }
}

extension SettingsRow where Accessory == EmptyView {
    init(symbol: String? = nil, title: Text, detail: Text? = nil) {
        self.init(symbol: symbol, title: title, detail: detail) { EmptyView() }
    }
}

struct SettingsLink<Value: Hashable, Label: View>: View {
    let value: Value
    @ViewBuilder let label: Label

    var body: some View {
        NavigationLink(value: value) {
            #if os(macOS)
            DisclosureRow { label }
            #else
            label
            #endif
        }
        .rowButton()
    }
}

struct DisclosureRow<Label: View>: View {
    @ViewBuilder let label: Label

    var body: some View {
        HStack(spacing: 10) {
            label.frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.forward")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.quiet.opacity(0.6))
                .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
    }
}

struct SettingsPicker<Value: Hashable, Options: View>: View {
    let title: LocalizedStringKey
    let value: String
    @Binding var selection: Value
    @ViewBuilder let options: Options

    var body: some View {
        #if os(macOS)
        LabeledContent(title) {
            Menu {
                Picker(title, selection: $selection) { options }.pickerStyle(.inline).labelsHidden()
            } label: {
                HStack(spacing: 6) {
                    Text(verbatim: value)
                    Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.semibold))
                }
                .foregroundStyle(Color.quiet)
                .contentShape(Rectangle())
            }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel(title)
            .accessibilityValue(value)
        }
        #else
        Picker(title, selection: $selection) { options }
            .pickerStyle(.menu)
            .tint(Color.quiet)
        #endif
    }
}

struct SettingsLoading: View {
    let label: LocalizedStringKey

    var body: some View {
        ProgressView()
            .controlSize(.small)
            .frame(maxWidth: .infinity, minHeight: 80)
            .accessibilityLabel(label)
            .bareRow()
    }
}

#if os(macOS)
let settingsDetail = Font.subheadline
#else
let settingsDetail = Font.footnote
#endif

extension ContainerValues {
    @Entry var isBareRow = false
}

extension View {
    @ViewBuilder
    func bareRow() -> some View {
        #if os(macOS)
        containerValue(\.isBareRow, true)
        #else
        listRowBackground(Color.clear).listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
        #endif
    }

    @ViewBuilder
    func rowButton() -> some View {
        #if os(macOS)
        buttonStyle(RowButtonStyle())
        #else
        self
        #endif
    }

    @ViewBuilder
    func rowAction(_ color: Color = .brand) -> some View {
        #if os(macOS)
        buttonStyle(RowButtonStyle(color: color))
        #else
        modifier(RowText(color: color))
        #endif
    }

    func destructiveText() -> some View {
        rowAction(.red)
    }

    @ViewBuilder
    func sheetTitle(_ title: LocalizedStringKey, back: Bool? = nil) -> some View {
        #if os(macOS)
        navigationTitle(title)
            .toolbar(removing: .title)
            .navigationBarBackButtonHidden(true)
            .safeAreaInset(edge: .top, spacing: 0) { SheetHeader(title: title, back: back) }
        #else
        navigationTitle(title).toolbarTitleDisplayMode(.inline).navigationBarBackButtonHidden(back == false)
        #endif
    }

    @ViewBuilder
    func softTopEdge() -> some View {
        #if os(macOS)
        toolbarBackgroundVisibility(.hidden, for: .windowToolbar).overlay(alignment: .top) { TopFade() }
        #else
        self
        #endif
    }

    @ViewBuilder
    func sheetSize(height: CGFloat = 540) -> some View {
        #if os(macOS)
        frame(width: 480, height: height).homewardSheet()
        #else
        self
        #endif
    }
}

#if os(iOS)
private struct RowText: ViewModifier {
    let color: Color
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content.foregroundStyle(enabled ? color : Color.quiet)
    }
}
#endif

#if os(macOS)
private let rowInset = EdgeInsets(top: 9, leading: 14, bottom: 9, trailing: 14)

private struct SheetHeader: View {
    let title: LocalizedStringKey
    let back: Bool?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        HStack(spacing: 10) {
            if let back {
                Button { dismiss() } label: {
                    Image(systemName: "chevron.left")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.ink)
                        .frame(width: 30, height: 30)
                        .modifier(GlassCircle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut("[", modifiers: .command)
                .disabled(!back)
                .accessibilityLabel("Back")
            }
            Text(title).font(.title3.weight(.semibold)).lineLimit(1).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .frame(height: 48)
    }
}

struct TopFade: View {
    var body: some View {
        Color.clear
            .frame(height: 16)
            .background {
                ZStack {
                    Rectangle().fill(.ultraThinMaterial)
                    Color.surface.opacity(0.7)
                }
                .mask {
                    LinearGradient(stops: [.init(color: .black, location: 0.3), .init(color: .clear, location: 1)],
                                   startPoint: .top, endPoint: .bottom)
                }
                .ignoresSafeArea(edges: .top)
            }
            .allowsHitTesting(false)
    }
}

private struct CardFormStyle: FormStyle {
    func makeBody(configuration: Configuration) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                ForEach(sections: configuration.content) { FormCard(section: $0) }
            }
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
            .padding(20)
        }
        .scrollBounceBehavior(.basedOnSize)
        .labeledContentStyle(RowContentStyle())
        .toggleStyle(RowToggleStyle())
        .textFieldStyle(.plain)
    }
}

private struct FormCard: View {
    let section: SectionConfiguration

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        let bare = section.content.contains { $0.containerValues.isBareRow }

        VStack(alignment: .leading, spacing: 7) {
            if !section.header.isEmpty {
                section.header
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.quiet)
                    .padding(.horizontal, rowInset.leading)
                    .accessibilityAddTraits(.isHeader)
            }

            if bare {
                section.content.frame(maxWidth: .infinity)
            } else if !section.content.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(section.content) { row in
                        if row.id != section.content.first?.id {
                            Color.line.opacity(0.6).frame(height: 1).padding(.leading, rowInset.leading)
                        }
                        row
                            .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                            .padding(rowInset)
                    }
                }
                .background(Color.card, in: shape)
                .clipShape(shape)
                .overlay { shape.strokeBorder(Color.line.opacity(0.7)).allowsHitTesting(false) }
            }

            if !section.footer.isEmpty {
                section.footer
                    .font(.subheadline)
                    .foregroundStyle(Color.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, rowInset.leading)
            }
        }
    }
}

private struct RowContentStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) {
            configuration.label.foregroundStyle(Color.ink)
            Spacer(minLength: 0)
            HStack(spacing: 8) { configuration.content }.foregroundStyle(Color.quiet)
        }
    }
}

private struct RowToggleStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) {
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
            Toggle(isOn: configuration.$isOn) { configuration.label }
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.small)
                .tint(AgentColor.teal.bottom)
        }
    }
}

private struct RowButtonStyle: ButtonStyle {
    var color: Color = .ink
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(enabled ? color : Color.quiet)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(rowInset)
            .contentShape(Rectangle())
            .background(Color.incomingBubble.opacity(configuration.isPressed ? 1 : hovering && enabled ? 0.5 : 0))
            .padding(EdgeInsets(top: -rowInset.top, leading: -rowInset.leading, bottom: -rowInset.bottom, trailing: -rowInset.trailing))
            .onHover { hovering = $0 }
    }
}
#endif
