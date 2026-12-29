import Foundation

struct ToolCall {
    let title: String
    let subject: String?
    let input: String?

    init(_ message: Snapshot.Message) {
        let name = message.name ?? "tool"
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let fields = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
        let path = fields?["path"] as? String

        switch name {
        case "bash":
            title = "Command"
            subject = nil
            input = fields?["command"] as? String ?? text
        case "codemode":
            title = "Script"
            subject = nil
            input = text
        case "read":
            title = "Read file"
            subject = path
            input = path == nil ? text : nil
        case "write":
            title = "Wrote file"
            subject = path
            input = fields?["content"] as? String ?? text
        case "edit":
            title = "Edited file"
            subject = path
            input = text
        default:
            title = Self.readable(name)
            subject = nil
            input = fields?.isEmpty == true || text.isEmpty ? nil : text
        }
    }

    static func readable(_ name: String) -> String {
        let words = name.replacing("_", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }
}
