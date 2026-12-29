import SwiftUI

#if os(macOS)
let authorSize: CGFloat = 28
#else
let authorSize: CGFloat = 32
#endif

struct AuthorRuns {
    enum Author: Equatable {
        case agent, me, person(String)
    }

    private(set) var first: Set<String> = []
    private(set) var final: Set<String> = []
    private(set) var last: Author?

    init(_ messages: [Snapshot.Message]) {
        var previous: Snapshot.Message?
        for message in messages where message.isAlwaysShown {
            let author = Self.author(of: message)
            if author != last {
                first.insert(message.displayID)
                if let previous { final.insert(previous.displayID) }
            }
            last = author
            previous = message
        }
        if let previous { final.insert(previous.displayID) }
    }

    private static func author(of message: Snapshot.Message) -> Author? {
        guard message.isChat else { return nil }
        guard message.role == "user" else { return .agent }
        return message.from.map { .person($0.id) } ?? .me
    }
}

struct AuthorName: View {
    let name: String

    var body: some View {
        Text(verbatim: name)
            .font(.caption)
            .foregroundStyle(Color.quiet)
            .lineLimit(1)
            .padding(.leading, bubblePadding.leading)
            .accessibilityHidden(true)
    }
}

struct AuthorColumn<Avatar: View>: ViewModifier {
    let shown: Bool
    @ViewBuilder let avatar: Avatar

    func body(content: Content) -> some View {
        if shown {
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, authorSize + 6)
                .overlay(alignment: .bottomLeading) { avatar }
        } else {
            content
        }
    }
}
