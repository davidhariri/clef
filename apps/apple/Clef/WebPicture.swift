import Foundation

struct WebPicture: Decodable, Equatable, Sendable {
    static let limit = 8 * 1024 * 1024

    let type: String
    let width: Int
    let height: Int
    let source: String

    var url: URL? { URL(string: source) }

    var shape: CGFloat { min(3, max(0.45, CGFloat(max(1, width)) / CGFloat(max(1, height)))) }

    var displayWidth: CGFloat {
        let natural = max(CGFloat(width) / 2, min(160, CGFloat(width)))
        return max(64, min(natural, 340 * shape))
    }
}
