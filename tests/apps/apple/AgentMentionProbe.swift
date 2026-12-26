import Foundation

@main @MainActor
struct AgentMentionProbe {
    static func agent(_ id: String, _ name: String) -> Conversation {
        Conversation(id: id, title: name, status: "idle", lastMessage: nil, activity: nil)
    }

    static func replace(_ draft: MessageDraft, _ range: NSRange, with replacement: String) {
        let value = (draft.text as NSString).replacingCharacters(in: range, with: replacement)
        draft.edit(value, replacing: range)
        draft.move(to: NSRange(location: range.location + replacement.utf16.count, length: 0), composing: false)
    }

    static func insert(_ text: String, into draft: MessageDraft) {
        replace(draft, draft.selection, with: text)
    }

    static func plainText() throws {
        for prefix in ["user+", "a.", "a-", "a%", "abc_", "user@"] {
            let email = MessageDraft()
            insert(prefix + "@Scout", into: email)
            precondition(email.query == nil)
        }

        let draft = MessageDraft()
        insert("user@Scout", into: draft)
        precondition(draft.query == nil)
        insert("\n@Sc", into: draft)
        precondition(draft.query?.search == "Sc")
        draft.move(to: draft.selection, composing: true)
        precondition(draft.query == nil && draft.composing)
        draft.move(to: NSRange(location: 12, length: 2), composing: false)
        precondition(draft.query == nil)
        draft.setChoice(draft.text + " @Scout", after: draft.text)
        let input = try ChatAPI.MessageInput(text: draft.text, replyTo: nil, files: [], mentions: draft.mentions)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as! [String: Any]
        precondition(body["mentions"] == nil && body["confirmCloud"] == nil)
        precondition(body["text"] as? String == "user@Scout\n@Sc @Scout")
    }

    static func edits() {
        let draft = MessageDraft()
        insert("See @Sc and @Scout", into: draft)
        draft.move(to: NSRange(location: 7, length: 0), composing: false)
        draft.select(agent("2", "Scout"), for: draft.query!)
        precondition(draft.text == "See @Scout and @Scout" && draft.selection.location == 11)
        precondition(draft.mentions == [AgentMention(id: "2", name: "Scout", offset: 4)])
        replace(draft, NSRange(location: 0, length: 3), with: "🌊")
        precondition(draft.mentions.first?.offset == 3)
        replace(draft, NSRange(location: 4, length: 1), with: "S")
        precondition(draft.mentions.isEmpty)
        draft.move(to: NSRange(location: 9, length: 0), composing: false)
        draft.select(agent("3", "Scout"), for: draft.query!)
        replace(draft, NSRange(location: 9, length: 0), with: "s")
        precondition(draft.mentions.isEmpty)
    }

    static func middleCompletion() {
        let draft = MessageDraft()
        insert("With @Scout, please.", into: draft)
        draft.move(to: NSRange(location: 8, length: 0), composing: false)
        draft.select(agent("2", "Scout"), for: draft.query!)
        precondition(draft.text == "With @Scout, please." && draft.selection.location == 11)

        draft.move(to: NSRange(location: 13, length: 0), composing: false)
        insert("@ma", into: draft)
        draft.select(agent("3", "Map Maker"), for: draft.query!)
        insert("help ", into: draft)
        precondition(draft.text == "With @Scout, @Map Maker help please.")
        precondition(draft.mentions.map(\.offset) == [5, 13])

        replace(draft, NSRange(location: 14, length: 3), with: "map")
        draft.select(agent("3", "Map Maker"), for: draft.query!)
        precondition(draft.text == "With @Scout, @Map Maker help please." && draft.selection.location == 24)
    }

    static func distinctAgents() {
        let draft = MessageDraft()
        for id in 1...4 {
            insert("@", into: draft)
            draft.select(agent("\(id)", "Scout"), for: draft.query!)
            precondition(draft.query == nil)
        }
        insert("@", into: draft)
        precondition(draft.query == nil && draft.mentions.map(\.offset) == [0, 7, 14, 21])
        replace(draft, NSRange(location: 0, length: 7), with: "")
        draft.move(to: NSRange(location: draft.text.utf16.count, length: 0), composing: false)
        draft.select(agent("2", "Scout"), for: draft.query!)
        precondition(draft.mentions.map(\.id) == ["2", "3", "4"])
    }

    static func outgoing() async throws {
        let draft = MessageDraft()
        insert("  🌊 @map m", into: draft)
        draft.select(agent("2", "Map Maker"), for: draft.query!)
        let original = draft.text
        draft.setChoice(original + "Take the trail", after: original)
        draft.setChoice(original, after: original)
        draft.move(to: NSRange(location: 2, length: 0), composing: false)
        insert("@s", into: draft)
        draft.select(agent("3", "Scout"), for: draft.query!)
        precondition(draft.text == "  @Scout 🌊 @Map Maker ")
        precondition(draft.selection.location == 9 && draft.mentions.map(\.offset) == [2, 12])

        let info = AttachmentInfo(name: "route.txt", type: "text/plain", size: 4)
        let file = try await AttachmentProcessor.shared.received(Data("lake".utf8), info: info)
        let item = try MessageDraft.Outgoing(draft.text, replyTo: "42", files: [file], mentions: draft.mentions)
        replace(draft, NSRange(location: 0, length: draft.text.utf16.count), with: "@Scout")
        precondition(draft.mentions.isEmpty && item.message.text == "  @Scout 🌊 @Map Maker ")
        precondition(item.message.requestId == item.key.uuidString && item.message.replyTo == "42")
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(item.input)) as! [String: Any]
        let mentions = body["mentions"] as! [[String: Any]]
        precondition(mentions.count == 2 && mentions[0]["id"] as? String == "3")
        precondition(mentions[1]["name"] as? String == "Map Maker" && mentions[1]["offset"] as? Int == 12)
        precondition(body["text"] as? String == item.message.text && body["confirmCloud"] as? Bool == true)
        precondition(body["attachments"] != nil && body["replyTo"] as? String == "42" && body["targetId"] == nil)
        var retry = item.input
        retry.removeMentions()
        let plain = try JSONSerialization.jsonObject(with: JSONEncoder().encode(retry)) as! [String: Any]
        precondition(plain["mentions"] == nil && plain["confirmCloud"] == nil)
        precondition(plain["text"] as? String == item.message.text && plain["attachments"] != nil)
        precondition(plain["replyTo"] as? String == "42")
    }

    static func main() async throws {
        try plainText()
        edits()
        middleCompletion()
        distinctAgents()
        try await outgoing()
        print("Agent mention checks passed")
    }
}
