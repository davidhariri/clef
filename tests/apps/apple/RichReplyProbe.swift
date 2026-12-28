import Foundation

@main
struct RichReplyProbe {
    static func decode(_ url: String, options: [String], picture: String? = nil) throws -> RichReply {
        var link: [String: Any] = ["title": "Trail map", "description": "An easy river walk.", "url": url]
        link["picture"] = picture.map { ["type": "image/webp", "width": 800, "height": 1000, "source": $0] }
        let data = try JSONSerialization.data(withJSONObject: ["links": [link], "options": options])
        return try JSONDecoder().decode(RichReply.self, from: data)
    }

    static func main() throws {
        let url = "https://trails.example.org/routes#river"
        let options = ["Walk", "Cycle"]
        let valid = try decode(url, options: options)
        precondition(valid.links.first?.url.absoluteString == url)
        precondition(valid.links.first?.host == "trails.example.org")
        precondition(valid.options == options && valid.links.first?.picture == nil)

        let source = "https://photos.example.org/river.png?size=large"
        let illustrated = try decode(url, options: options, picture: source)
        precondition(illustrated.links.first?.picture?.source == source)
        precondition(illustrated.links.first?.picture?.shape == 0.8)
        precondition(illustrated.links.first?.host == valid.links.first?.host)

        for unsafe in [
            "file:///tmp/example", "javascript:alert(1)", "http://example.org", "https://127.0.0.1",
            "https://[::1]", "https://private.local", "https://a.ts.net", "https://user@example.org",
            "https://example.org:8080", "https://example.org/" + String(repeating: "x", count: 2048)
        ] {
            let reply = try decode(unsafe, options: options)
            precondition(reply.links.isEmpty && reply.options == options)
        }

        for invalid in [
            ["One"], ["One", "One"], ["One", " "], ["One", "Two\u{202E}"], ["One", "Two\nThree"],
            ["One", String(repeating: "x", count: 61)], ["A", "B", "C", "D", "E"]
        ] {
            let reply = try decode(url, options: invalid)
            precondition(reply.links == valid.links && reply.options.isEmpty)
        }

        print("Rich reply decoding checks passed")
    }
}
