import Foundation

struct ServerCode: Hashable, Identifiable, Sendable {
    private static let page = URL(string: "https://homeward.dhariri.com/join/")!

    let server: URL
    let code: String

    var id: String { code }

    var link: URL {
        var details = URLComponents()
        details.queryItems = [URLQueryItem(name: "server", value: server.absoluteString), URLQueryItem(name: "code", value: code)]
        var link = URLComponents(url: Self.page, resolvingAgainstBaseURL: false)
        link?.percentEncodedFragment = details.percentEncodedQuery
        return link?.url ?? Self.page
    }

    init(server: URL, code: String) {
        self.server = server
        self.code = code
    }

    init?(_ link: String) {
        guard let parts = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }

        var details = URLComponents()
        switch parts.scheme?.lowercased() {
        case "homeward" where parts.host == "join": details.percentEncodedQuery = parts.percentEncodedQuery
        case "https" where parts.host == Self.page.host: details.percentEncodedQuery = parts.percentEncodedFragment
        default: return nil
        }

        let items = details.queryItems ?? []
        guard let address = items.first(where: { $0.name == "server" })?.value,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty,
              let server = try? Connection.server(at: address) else { return nil }
        self.init(server: server, code: code)
    }
}
