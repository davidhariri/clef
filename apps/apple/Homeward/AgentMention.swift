import Foundation

struct AgentReference: Decodable, Equatable, Sendable {
    let id: String
    let name: String

    var mention: String { "@\(name)\u{A0}#\(id)" }
}

struct AgentMention: Encodable, Equatable, Sendable {
    let id: String
    let name: String
    let offset: Int
    var numbered = true

    private enum CodingKeys: CodingKey {
        case id, name, offset
    }

    var reference: AgentReference { AgentReference(id: id, name: name) }
    var text: String { numbered ? reference.mention : "@\(name)" }
    var range: NSRange { NSRange(location: offset, length: text.utf16.count) }

    func adjusted(for edit: NSRange, delta: Int, in text: String) -> Self? {
        let end = range.upperBound
        guard edit.upperBound <= offset || edit.location >= end else { return nil }

        let start = edit.upperBound <= offset ? offset + delta : offset
        let moved = NSRange(location: start, length: end - offset)
        guard let token = Range(moved, in: text), text[token].utf8.elementsEqual(self.text.utf8),
              text[..<token.lowerBound].last?.blocksMention != true,
              text[token.upperBound...].first?.isMentionLetter != true else { return nil }

        return Self(id: id, name: name, offset: start, numbered: numbered)
    }
}

extension [AgentMention] {
    func covering(_ edit: NSRange) -> NSRange {
        reduce(edit) { edit, mention in
            NSIntersectionRange(edit, mention.range).length > 0 ? NSUnionRange(edit, mention.range) : edit
        }
    }

    func snapping(_ selection: NSRange, from previous: NSRange) -> NSRange {
        let start = snapping(selection.location, from: previous.location)
        let end = selection.length == 0 ? start : snapping(selection.upperBound, from: previous.upperBound)
        return NSRange(location: start, length: Swift.max(0, end - start))
    }

    private func snapping(_ position: Int, from previous: Int) -> Int {
        guard let range = first(where: { $0.offset < position && position < $0.range.upperBound })?.range else {
            return position
        }
        if previous >= range.upperBound, previous - position == 1 { return range.location }
        if previous <= range.location, position - previous == 1 { return range.upperBound }
        return position - range.location < range.upperBound - position ? range.location : range.upperBound
    }
}

struct MentionQuery: Equatable {
    let range: NSRange
    let search: String

    init?(text: String, selection: NSRange, mentions: [AgentMention]) {
        guard selection.length == 0, mentions.count < 4, let caret = Range(selection, in: text)?.lowerBound,
              let start = text[..<caret].suffix(81).lastIndex(of: "@"),
              text[..<start].last?.blocksMention != true else { return nil }

        let query = text[text.index(after: start)..<caret]
        guard !query.contains(where: \.isNewline) else { return nil }

        range = NSRange(start..<caret, in: text)
        search = String(query)
        guard !mentions.contains(where: { $0.offset == range.location }) else { return nil }
    }

    func completion(for mention: AgentMention, in text: String) -> (range: NSRange, replacement: String, caret: Int) {
        let start = String.Index(utf16Offset: range.location, in: text)
        var end = String.Index(utf16Offset: range.upperBound, in: text)
        for name in [mention.text, "@\(mention.name) #\(mention.id)", "@\(mention.name)"] {
            guard let match = text[start...].range(of: name, options: [.anchored, .caseInsensitive]),
                  end <= match.upperBound, text[match.upperBound...].first?.isMentionLetter != true else { continue }

            end = match.upperBound
            break
        }

        let following = text[end...].first
        let separated = following.map { $0.isWhitespace || ($0.isPunctuation && !$0.isMentionLetter) } ?? false
        let space = separated ? "" : " "
        let replacement = "\(mention.text)\(space)"
        let caret = range.location + replacement.utf16.count + (following == " " ? 1 : 0)

        return (NSRange(start..<end, in: text), replacement, caret)
    }
}

private extension Character {
    var blocksMention: Bool {
        guard let last = unicodeScalars.last else { return false }
        return CharacterSet.alphanumerics.union(.nonBaseCharacters).contains(last) || "_@.+%-".unicodeScalars.contains(last)
    }

    var isMentionLetter: Bool { isLetter || isNumber || self == "_" || self == "@" }
}
