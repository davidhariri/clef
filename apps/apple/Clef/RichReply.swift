import Foundation

struct RichReply: Decodable, Equatable, Sendable {
    struct Link: Decodable, Equatable, Sendable {
        let url: URL
        let imageUrl: URL?
        let title: String
        let description: String

        var host: String { url.host(percentEncoded: true) ?? "" }

        var photoHost: String? {
            guard let imageUrl, Self.supported(imageUrl), imageUrl.query == nil, imageUrl.fragment == nil,
                  ["jpg", "jpeg"].contains(imageUrl.pathExtension.lowercased()) else { return nil }
            return imageUrl.host(percentEncoded: true)?.lowercased()
        }

        var supported: Bool {
            Self.supported(url) && RichReply.label(title, limit: 80) && RichReply.label(description, limit: 160)
        }

        private static func supported(_ url: URL) -> Bool {
            guard url.absoluteString.utf16.count <= 2048, url.scheme?.lowercased() == "https",
                  url.user == nil, url.password == nil, url.port == nil,
                  let domain = url.host(percentEncoded: true)?.lowercased() else { return false }

            return domain.utf8.count <= 253
                && domain.wholeMatch(of: /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/) != nil
                && domain.firstMatch(of: /(?:^|\.)(?:localhost|local|internal|home|lan|arpa|onion|test|example|invalid|ts\.net)$/) == nil
        }
    }

    let options: [String]
    let links: [Link]

    private enum CodingKeys: CodingKey {
        case options, links
    }

    init(from decoder: Decoder) throws {
        let fields = try? decoder.container(keyedBy: CodingKeys.self)
        let choices = (try? fields?.decode([String].self, forKey: .options)) ?? []
        let cards = (try? fields?.decode([Link].self, forKey: .links)) ?? []
        options = (2...4).contains(choices.count) && Set(choices).count == choices.count
            && choices.allSatisfy { Self.label($0, limit: 60) } ? choices : []
        links = (1...5).contains(cards.count) && cards.allSatisfy(\.supported)
            && Set(cards.map(\.url)).count == cards.count ? cards : []
    }

    private static func label(_ text: String, limit: Int) -> Bool {
        text.utf16.count <= limit && text == text.trimmingCharacters(in: .whitespacesAndNewlines)
            && text.firstMatch(of: /[\p{L}\p{N}\p{S}]/) != nil
            && text.firstMatch(of: /[\p{Cc}\p{Zl}\p{Zp}]|(?!\p{Join_Control})\p{Cf}/) == nil
    }
}
