import Foundation

struct MessageLinks: Identifiable {
    struct Page: Identifiable {
        let url: URL
        let title: String
        let host: String

        var id: URL { url }
        var site: String { host.hasPrefix("www.") ? String(host.dropFirst(4)) : host }

        var address: String {
            let text = url.absoluteString.replacing(/^https?:\/\/(www\.)?/.ignoresCase(), with: "")
            return text.hasSuffix("/") ? String(text.dropLast()) : text
        }

        init?(url: URL, words: String) {
            guard let host = url.host()?.lowercased(), !host.isEmpty else { return nil }
            self.url = url
            self.host = host

            let words = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            let named = !words.isEmpty && !words.lowercased().hasPrefix("http")
            title = named ? words.prefix(1).uppercased() + words.dropFirst() : host
        }
    }

    let entry: String
    let pages: [Page]

    var id: String { entry }
    var count: String { pages.count == 1 ? "1 link" : "\(pages.count) links" }

    var sites: [Page] {
        var seen = Set<String>()
        return pages.filter { seen.insert($0.site).inserted }
    }

    init?(entry: String, text: AttributedString) {
        var seen = Set<URL>()
        let pages = text.runs[\.link].compactMap { url, range -> Page? in
            guard let url, let page = Page(url: url, words: String(text[range].characters)),
                  seen.insert(url).inserted else { return nil }
            return page
        }
        guard !pages.isEmpty else { return nil }

        self.entry = entry
        self.pages = pages
    }
}
