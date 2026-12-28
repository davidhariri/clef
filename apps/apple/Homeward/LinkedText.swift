import SwiftUI

struct LinkAttribute: TextAttribute {
    let url: URL
}

struct LinkedText: View {
    let content: AttributedString

    var body: some View {
        #if os(iOS)
        text.modifier(LinkTargets())
        #else
        Text(content)
        #endif
    }

    #if os(iOS)
    private var text: Text {
        content.runs[\.link].reduce(Text(verbatim: "")) { text, run in
            let part = Text(AttributedString(content[run.1]))
            guard let url = run.0 else { return Text("\(text)\(part)") }

            return Text("\(text)\(part.customAttribute(LinkAttribute(url: url)))")
        }
    }
    #endif
}
