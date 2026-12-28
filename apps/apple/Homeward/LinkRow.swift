import SwiftUI

struct LinkRow: View {
    let links: MessageLinks
    let ring: Color
    let api: ChatAPI?
    let open: () -> Void
    @ScaledMetric(relativeTo: .footnote) private var size: CGFloat = 20

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                HStack(spacing: -size * 0.3) {
                    ForEach(links.sites.prefix(3)) { page in
                        SiteIcon(host: page.host, name: page.site, size: size, source: api.map { .message($0, entry: links.entry) })
                            .background(Circle().fill(ring).padding(-2))
                    }
                }
                Text(links.count)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
            }
            .padding(.top, 6)
            .padding(.bottom, bubblePadding.bottom)
            .padding(.trailing, bubblePadding.trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(LinkRowPress())
        .padding(.bottom, 2 - bubblePadding.bottom)
        .padding(.trailing, -bubblePadding.trailing)
        .accessibilityLabel(links.count)
        .accessibilityHint("Shows the pages in this message")
    }
}

private struct LinkRowPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
    }
}

struct LinkSheet: View {
    let links: MessageLinks
    let api: ChatAPI?
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 28
    #if os(iOS)
    @State private var page: URL?
    #endif

    var body: some View {
        NavigationStack {
            SettingsForm {
                ForEach(links.pages) { page in
                    LinkSheetRow(page: page) { row(page) }
                }
            }
            .navigationTitle(links.count.capitalized)
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .sheetSize(height: min(460, 170 + 52 * CGFloat(links.pages.count)))
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #if os(iOS)
        .modifier(LinkBrowser(page: $page))
        #endif
    }

    private func row(_ page: MessageLinks.Page) -> some View {
        HStack(spacing: 12) {
            SiteIcon(host: page.host, name: page.site, size: size, source: api.map { .message($0, entry: links.entry) })
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: page.title)
                    .fontWeight(.medium)
                    .lineLimit(2)
                Text(verbatim: page.address)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct LinkSheetRow<Label: View>: View {
    let page: MessageLinks.Page
    @ViewBuilder let label: Label
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button { openURL(page.url) } label: { label }
            .buttonStyle(.plain)
            .accessibilityRemoveTraits(.isButton)
            .accessibilityAddTraits(.isLink)
            .accessibilityHint("Opens the page")
            #if os(iOS)
            .modifier(LinkMenu(url: page.url))
            #endif
    }
}
