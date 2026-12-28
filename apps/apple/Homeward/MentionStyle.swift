import SwiftUI

#if os(macOS)
typealias PlatformColor = NSColor
typealias PlatformFont = NSFont
#else
typealias PlatformColor = UIColor
typealias PlatformFont = UIFont
#endif

extension NSTextStorage {
    func style(_ mention: AgentMention, size: CGFloat, color: PlatformColor) {
        let hidden: [NSAttributedString.Key: Any] = [
            .font: PlatformFont.systemFont(ofSize: 0.1), .foregroundColor: PlatformColor.clear,
        ]
        let name = NSRange(location: mention.offset + 1, length: mention.name.utf16.count)
        let sign = NSRange(location: name.upperBound + 1, length: 1)
        let number = NSRange(location: sign.upperBound, length: mention.range.upperBound - sign.upperBound)

        addAttributes(hidden, range: NSRange(location: mention.offset, length: 1))
        addAttributes(hidden, range: sign)
        addAttributes([.font: PlatformFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: color], range: name)
        addAttribute(.font, value: PlatformFont.systemFont(ofSize: size * 0.3), range: NSRange(location: name.upperBound, length: 1))
        addAttributes(
            [.font: PlatformFont.systemFont(ofSize: size * 0.72, weight: .medium), .foregroundColor: color.withAlphaComponent(0.8)],
            range: number
        )
    }
}
