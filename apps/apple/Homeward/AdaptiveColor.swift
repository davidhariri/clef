import SwiftUI

#if os(macOS)
typealias PlatformColor = NSColor
typealias PlatformFont = NSFont
#else
typealias PlatformColor = UIColor
typealias PlatformFont = UIFont
#endif

extension PlatformColor {
    convenience init(rgb: Int) {
        self.init(
            red: CGFloat(rgb >> 16 & 255) / 255,
            green: CGFloat(rgb >> 8 & 255) / 255,
            blue: CGFloat(rgb & 255) / 255,
            alpha: 1
        )
    }

    static func adaptive(light: Int, dark: Int) -> PlatformColor {
        #if os(macOS)
        PlatformColor(name: nil) {
            PlatformColor(rgb: $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light)
        }
        #else
        PlatformColor { PlatformColor(rgb: $0.userInterfaceStyle == .dark ? dark : light) }
        #endif
    }
}

extension Color {
    init(light: Int, dark: Int) {
        #if os(macOS)
        self.init(nsColor: .adaptive(light: light, dark: dark))
        #else
        self.init(uiColor: .adaptive(light: light, dark: dark))
        #endif
    }
}
