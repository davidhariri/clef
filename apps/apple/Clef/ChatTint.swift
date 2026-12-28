import SwiftUI

struct ChatTint: RawRepresentable, Decodable, Equatable, Sendable {
    var rawValue: Int

    static let standard = ChatTint(rawValue: 0x007893)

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

    private static func luminance(_ color: Color) -> Float {
        let rgb = color.resolve(in: EnvironmentValues())
        return 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue
    }

    var foreground: Color {
        Self.luminance(color) > 0.3 ? .black : .white
    }

    func readable(dark: Bool) -> Color {
        let end: Color = dark ? .white : .black
        return stride(from: 0.0, to: 1, by: 0.1).lazy.map { color.mix(with: end, by: $0) }.first {
            dark ? Self.luminance($0) >= 0.29 : Self.luminance($0) <= 0.18
        } ?? end
    }
}
