import SwiftUI

extension AttributedString {
    static func reply(_ source: String) -> AttributedString {
        guard let parsed = try? AttributedString(markdown: source), !parsed.characters.isEmpty else {
            return AttributedString(source)
        }

        var result = AttributedString()
        var previous: PresentationIntent?
        for (intent, range) in parsed.runs[\.presentationIntent] {
            var block = AttributedString(parsed[range])
            block.presentationIntent = nil
            block.imageURL = nil
            if let intent {
                block.style(intent)
                let separator = result.characters.isEmpty ? "" : intent.separator(after: previous)
                result.append(AttributedString(separator + intent.listMarker(after: previous)))
            }

            result.append(block)
            previous = intent
        }

        for (url, range) in result.runs[\.link] {
            guard let url else { continue }

            if ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil {
                result[range].underlineStyle = Text.LineStyle.single
            } else {
                result[range].link = nil
            }
        }

        for (style, range) in result.runs[\.inlinePresentationIntent].reversed() where style == .softBreak {
            result.replaceSubrange(range, with: AttributedString("\n"))
        }

        return result
    }

    private mutating func style(_ intent: PresentationIntent) {
        switch intent.components.first?.kind {
        case .header(let level):
            self.font = level <= 2 ? Font.title3.bold() : Font.headline
        case .codeBlock:
            self.font = Font.callout.monospaced()
            if characters.last == "\n" { characters.removeLast() }
        default:
            break
        }

        if intent.components.contains(where: { $0.kind == .tableHeaderRow }) {
            self.font = Font.headline
        }
        if intent.components.contains(where: { $0.kind == .blockQuote }) {
            self.font = Font.body.italic()
        }
    }
}

private extension PresentationIntent {
    func listMarker(after previous: PresentationIntent?) -> String {
        let items = components.filter {
            if case .listItem = $0.kind { return true }
            return false
        }
        guard let item = items.first, case .listItem(let number) = item.kind,
              previous?.components.contains(item) != true else { return "" }

        let list = components.first { $0.kind == .orderedList || $0.kind == .unorderedList }
        let indent = String(repeating: "\u{2003}", count: items.count - 1)
        return indent + (list?.kind == .orderedList ? "\(number). " : "• ")
    }

    func separator(after previous: PresentationIntent?) -> String {
        if case .tableCell(let column) = components.first?.kind, column > 0 { return "  ·  " }
        return components.last?.identity == previous?.components.last?.identity ? "\n" : "\n\n"
    }
}
