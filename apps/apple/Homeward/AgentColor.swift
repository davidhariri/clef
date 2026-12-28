import SwiftUI

enum AgentColor: Int, CaseIterable, Decodable, Sendable {
    case teal = 0x00728B
    case green = 0x28784C
    case yellow = 0xF3BF42
    case orange = 0xBA471B
    case purple = 0x7446B8
    case pink = 0xB54258

    struct Shades {
        let top: Int
        let bottom: Int
        let visor: Int
        let eyes: Int
        let bubble: Int
        let text: Int
        let name: Int
    }

    init(closestTo rgb: Int) {
        guard let hue = Self.hue(rgb) else {
            self = .teal
            return
        }

        self = Self.allCases.min { $0.distance(to: hue) < $1.distance(to: hue) } ?? .teal
    }

    init(from decoder: Decoder) throws {
        self.init(closestTo: try decoder.singleValueContainer().decode(Int.self))
    }

    var light: Shades {
        switch self {
        case .teal: Shades(top: 0x35B3C9, bottom: 0x00728B, visor: 0x04303E, eyes: 0xC9F3F7, bubble: rawValue, text: 0xFFFFFF, name: rawValue)
        case .green: Shades(top: 0x79C794, bottom: 0x2F8A58, visor: 0x103A25, eyes: 0xC4F0D0, bubble: rawValue, text: 0xFFFFFF, name: rawValue)
        case .yellow: Shades(top: 0xFFD968, bottom: 0xEEAE20, visor: 0x573A02, eyes: 0xFFE59A, bubble: rawValue, text: 0x382502, name: 0x855800)
        case .orange: Shades(top: 0xFF966C, bottom: 0xD4531F, visor: 0x561B06, eyes: 0xFFC7AE, bubble: rawValue, text: 0xFFFFFF, name: rawValue)
        case .purple: Shades(top: 0xBB98EF, bottom: 0x7A4BC0, visor: 0x2F1352, eyes: 0xE0CCFF, bubble: rawValue, text: 0xFFFFFF, name: rawValue)
        case .pink: Shades(top: 0xF8AAB0, bottom: 0xD65F70, visor: 0x541321, eyes: 0xFFD6DA, bubble: rawValue, text: 0xFFFFFF, name: rawValue)
        }
    }

    var dark: Shades {
        switch self {
        case .teal: Shades(top: 0x45B4C8, bottom: 0x14819B, visor: 0x04303E, eyes: 0xC9F3F7, bubble: 0x0F7690, text: 0xF7F4EE, name: 0x45B4C8)
        case .green: Shades(top: 0x74B98D, bottom: 0x35855B, visor: 0x103A25, eyes: 0xC4F0D0, bubble: 0x2C7650, text: 0xF7F4EE, name: 0x74B98D)
        case .yellow: Shades(top: 0xECC868, bottom: 0xCF9A30, visor: 0x4D3405, eyes: 0xFFE59A, bubble: 0xCFA045, text: 0x2B1C02, name: 0xECC868)
        case .orange: Shades(top: 0xEA8D69, bottom: 0xBF5430, visor: 0x4F1B09, eyes: 0xFFC7AE, bubble: 0xA94C2A, text: 0xF7F4EE, name: 0xEA8D69)
        case .purple: Shades(top: 0xAF93DE, bottom: 0x7855B0, visor: 0x2F1352, eyes: 0xE0CCFF, bubble: 0x7354A6, text: 0xF7F4EE, name: 0xAF93DE)
        case .pink: Shades(top: 0xE39DA4, bottom: 0xBC5F6E, visor: 0x4E1521, eyes: 0xFFD6DA, bubble: 0xA24D5D, text: 0xF7F4EE, name: 0xE39DA4)
        }
    }

    var label: String {
        switch self {
        case .teal: "Teal"
        case .green: "Green"
        case .yellow: "Yellow"
        case .orange: "Orange"
        case .purple: "Purple"
        case .pink: "Pink"
        }
    }

    var top: Color { color(\.top) }
    var bottom: Color { color(\.bottom) }
    var visor: Color { color(\.visor) }
    var eyes: Color { color(\.eyes) }
    var bubble: Color { color(\.bubble) }
    var foreground: Color { color(\.text) }
    var name: PlatformColor { .adaptive(light: light.name, dark: dark.name) }

    private func color(_ shade: KeyPath<Shades, Int>) -> Color {
        Color(light: light[keyPath: shade], dark: dark[keyPath: shade])
    }

    private func distance(to hue: Double) -> Double {
        let gap = abs((Self.hue(rawValue) ?? 0) - hue)
        return min(gap, 360 - gap)
    }

    private static func hue(_ rgb: Int) -> Double? {
        let red = Double(rgb >> 16 & 255), green = Double(rgb >> 8 & 255), blue = Double(rgb & 255)
        let high = max(red, green, blue), spread = high - min(red, green, blue)
        guard spread > high * 0.12 else { return nil }

        let sixth = switch high {
        case red: (green - blue) / spread
        case green: 2 + (blue - red) / spread
        default: 4 + (red - green) / spread
        }
        return (sixth * 60 + 360).truncatingRemainder(dividingBy: 360)
    }
}
