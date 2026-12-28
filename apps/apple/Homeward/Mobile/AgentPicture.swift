#if os(iOS)
import Intents
import SwiftUI
import UIKit

enum AgentPicture {
    static func image(shape: AgentShape, color: AgentColor) -> INImage {
        let bounds = CGRect(x: 0, y: 0, width: 192, height: 192)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let shades = color.light

        let picture = UIGraphicsImageRenderer(bounds: bounds, format: format).pngData { context in
            UIColor(rgb: 0xEEEAE2).setFill()
            context.fill(bounds)

            let icon = bounds.insetBy(dx: 20, dy: 20)
            fade(shape.outline(in: icon), in: icon, from: shades.top, to: shades.bottom, context: context.cgContext)
            fill(shape.visor(in: icon), with: shades.visor)
            fill(shape.eyes(in: icon), with: shades.eyes)
        }
        return INImage(imageData: picture)
    }

    private static func fill(_ path: Path, with rgb: Int) {
        UIColor(rgb: rgb).setFill()
        UIBezierPath(cgPath: path.cgPath).fill()
    }

    private static func fade(_ path: Path, in rect: CGRect, from top: Int, to bottom: Int, context: CGContext) {
        let colors = [UIColor(rgb: top).cgColor, UIColor(rgb: bottom).cgColor] as CFArray
        guard let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: nil) else { return }

        context.saveGState()
        context.addPath(path.cgPath)
        context.clip()
        context.drawLinearGradient(
            gradient, start: CGPoint(x: 0, y: rect.minY), end: CGPoint(x: 0, y: rect.maxY),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
        context.restoreGState()
    }
}
#endif
