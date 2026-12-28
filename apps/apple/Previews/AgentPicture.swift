import Intents
import SwiftUI
import UIKit

enum AgentPicture {
    static func image(name: String, tint: ChatTint) -> INImage {
        let size: CGFloat = 192
        let bounds = CGRect(x: 0, y: 0, width: size, height: size)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true

        let picture = UIGraphicsImageRenderer(bounds: bounds, format: format).pngData { context in
            UIColor(tint.color).setFill()
            context.fill(bounds)
            shade(context.cgContext, height: size)

            let initial = NSAttributedString(string: name.prefix(1).uppercased(), attributes: [
                .font: UIFont.systemFont(ofSize: size * 0.48, weight: .semibold),
                .foregroundColor: UIColor(tint.foreground)
            ])
            let text = initial.size()
            initial.draw(at: CGPoint(x: (size - text.width) / 2, y: (size - text.height) / 2))
        }
        return INImage(imageData: picture)
    }

    private static func shade(_ context: CGContext, height: CGFloat) {
        let colors = [
            UIColor(white: 1, alpha: 0.26), UIColor(white: 1, alpha: 0), UIColor(white: 0, alpha: 0),
            UIColor(white: 0, alpha: 0.08)
        ].map(\.cgColor)
        guard let gradient = CGGradient(
            colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors as CFArray,
            locations: [0, 0.5, 0.5, 1]
        ) else { return }

        context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 0, y: height), options: [])
    }
}
