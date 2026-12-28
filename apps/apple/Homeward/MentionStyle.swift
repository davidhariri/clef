import SwiftUI

#if os(macOS)
typealias PlatformFont = NSFont
#else
typealias PlatformFont = UIFont
#endif

extension NSTextStorage {
    func style(_ mention: AgentMention, size: CGFloat, color: PlatformColor) {
        let hidden: [NSAttributedString.Key: Any] = [
            .font: PlatformFont.systemFont(ofSize: 0.1), .foregroundColor: PlatformColor.clear,
        ]
        let name = NSRange(location: mention.offset + 1, length: mention.name.utf16.count)
        let number = NSRange(location: name.upperBound, length: mention.range.upperBound - name.upperBound)

        addAttributes(hidden, range: NSRange(location: mention.offset, length: 1))
        addAttributes(hidden, range: number)
        addAttributes([.font: PlatformFont.rounded(ofSize: size, weight: .semibold), .foregroundColor: color], range: name)
    }
}
