import SwiftUI

struct ChatTint: RawRepresentable {
    var rawValue: Int

    static let blue = ChatTint(rawValue: 0x0561D4)

    var color: Color {
        get {
            Color(
                red: Double(rawValue >> 16 & 255) / 255,
                green: Double(rawValue >> 8 & 255) / 255,
                blue: Double(rawValue & 255) / 255
            )
        }
        set {
            let rgb = newValue.resolve(in: EnvironmentValues())
            rawValue = [rgb.red, rgb.green, rgb.blue].reduce(0) { value, channel in
                value << 8 | Int(UInt8(clamping: Int((channel * 255).rounded())))
            }
        }
    }

    private var luminance: Float {
        let rgb = color.resolve(in: EnvironmentValues())
        return 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue
    }

    var foreground: Color {
        luminance > 0.179 ? .black : .white
    }

    func accent(in scheme: ColorScheme) -> Color {
        if scheme == .dark, luminance < 0.2 { return color.mix(with: .white, by: 0.5) }
        if scheme == .light, luminance > 0.18 { return color.mix(with: .black, by: 0.5) }
        return color
    }
}
