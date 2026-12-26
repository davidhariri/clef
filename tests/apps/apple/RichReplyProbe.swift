import Foundation

@main
struct RichReplyProbe {
    static func decode(_ url: String, options: [String], image: String? = nil) throws -> RichReply {
        var link = ["title": "Trail map", "description": "An easy river walk.", "url": url]
        link["imageUrl"] = image
        let data = try JSONSerialization.data(withJSONObject: ["links": [link], "options": options])
        return try JSONDecoder().decode(RichReply.self, from: data)
    }

    static func main() throws {
        let url = "https://trails.example.org/routes#river"
        let options = ["Walk", "Cycle"]
        let valid = try decode(url, options: options)
        precondition(valid.links.first?.url.absoluteString == url)
        precondition(valid.links.first?.host == "trails.example.org")
        precondition(valid.options == options && valid.links.first?.photoHost == nil)

        let illustrated = try decode(url, options: options, image: "https://photos.example.org/river.jpeg")
        precondition(illustrated.links.first?.photoHost == "photos.example.org")
        precondition(illustrated.links.first?.host == valid.links.first?.host)
        for image in ["https://example.org/photo.svg", "https://example.org/photo.jpg?private", "https://example.org/photo.jpg#part"] {
            let reply = try decode(url, options: options, image: image)
            precondition(reply.links.count == 1 && reply.links.first?.photoHost == nil)
        }

        for unsafe in [
            "file:///tmp/example", "javascript:alert(1)", "http://example.org", "https://127.0.0.1",
            "https://[::1]", "https://private.local", "https://a.ts.net", "https://user@example.org",
            "https://example.org:8080", "https://example.org/" + String(repeating: "x", count: 2048)
        ] {
            let reply = try decode(unsafe, options: options)
            precondition(reply.links.isEmpty && reply.options == options)
            let card = try decode(url, options: options, image: unsafe + "/photo.jpg")
            precondition(card.links.first?.photoHost == nil)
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
