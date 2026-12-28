import SwiftUI

enum AgentShape: String, CaseIterable, Decodable, Sendable {
    case home, cloud, suitcase, mug

    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .home
    }

    var label: String { rawValue.capitalized }

    func outline(in rect: CGRect) -> Path { Self.fit(Self.outlines[self] ?? Path(), in: rect) }
    func visor(in rect: CGRect) -> Path { Self.fit(Self.visor.offsetBy(dx: face.width, dy: face.height), in: rect) }
    func eyes(in rect: CGRect) -> Path { Self.fit(Self.eyes.offsetBy(dx: face.width, dy: face.height), in: rect) }

    private var face: CGSize {
        switch self {
        case .home: .zero
        case .cloud: CGSize(width: 0, height: 25)
        case .suitcase: CGSize(width: 0, height: 3)
        case .mug: CGSize(width: -50, height: -15)
        }
    }

    private static let canvas = CGRect(x: 92, y: 82, width: 840, height: 840)
    private static let outlines = Dictionary(uniqueKeysWithValues: allCases.map { ($0, $0.drawing) })
    private static let visor = Path(roundedRect: CGRect(x: 254, y: 428, width: 516, height: 190), cornerRadius: 95, style: .circular)
    private static let eyes = Path { path in
        for x: CGFloat in [408, 616] {
            path.move(to: CGPoint(x: x - 52, y: 540))
            path.addQuadCurve(to: CGPoint(x: x + 52, y: 540), control: CGPoint(x: x, y: 470))
        }
    }.strokedPath(StrokeStyle(lineWidth: 42, lineCap: .round))

    private static func fit(_ path: Path, in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / canvas.width
        return path.applying(
            CGAffineTransform(translationX: rect.midX, y: rect.midY)
                .scaledBy(x: scale, y: scale)
                .translatedBy(x: -canvas.midX, y: -canvas.midY)
        )
    }

    private var drawing: Path {
        switch self {
        case .home:
            Self.rounded([
                (CGPoint(x: 512, y: 144.8), 68), (CGPoint(x: 854, y: 419.4), 68), (CGPoint(x: 854, y: 758), 68),
                (CGPoint(x: 170, y: 758), 68), (CGPoint(x: 170, y: 419.4), 68)
            ]).union(Self.tail(0))
        case .cloud:
            [(264, 606, 152), (394, 460, 172), (606, 402, 206), (772, 603, 155)].reduce(
                Path(CGRect(x: 264, y: 500, width: 508, height: 258)).union(Self.tail(0))
            ) { path, puff in
                path.union(Path(ellipseIn: CGRect(x: puff.0 - puff.2, y: puff.1 - puff.2, width: puff.2 * 2, height: puff.2 * 2)))
            }
        case .suitcase:
            Path(roundedRect: CGRect(x: 138, y: 300, width: 748, height: 458), cornerRadius: 104, style: .circular)
                .union(Self.handle([(384, 330), (384, 208), (640, 208), (640, 330)], radius: 44, width: 62))
                .union(Self.tail(16))
        case .mug:
            Self.rounded([
                (CGPoint(x: 134, y: 252), 56), (CGPoint(x: 790, y: 252), 56),
                (CGPoint(x: 790, y: 758), 150), (CGPoint(x: 134, y: 758), 150)
            ])
            .union(Self.handle([(770, 400), (910, 400), (910, 608), (770, 608)], radius: 104, width: 70))
            .union(Self.tail(50))
            .offsetBy(dx: -34, dy: 0)
        }
    }

    private static func tail(_ offset: CGFloat) -> Path {
        Path { path in
            path.move(to: CGPoint(x: 590, y: 690))
            path.addLine(to: CGPoint(x: 590, y: 758))
            path.addLine(to: CGPoint(x: 506, y: 758))
            path.addCurve(to: CGPoint(x: 430, y: 788), control1: CGPoint(x: 474, y: 758), control2: CGPoint(x: 454, y: 767))
            path.addLine(to: CGPoint(x: 352, y: 858))
            path.addCurve(to: CGPoint(x: 296, y: 834), control1: CGPoint(x: 330, y: 878), control2: CGPoint(x: 296, y: 864))
            path.addLine(to: CGPoint(x: 296, y: 802))
            path.addCurve(to: CGPoint(x: 250, y: 758), control1: CGPoint(x: 296, y: 772), control2: CGPoint(x: 284, y: 758))
            path.addLine(to: CGPoint(x: 234, y: 758))
            path.addLine(to: CGPoint(x: 234, y: 690))
            path.closeSubpath()
        }.offsetBy(dx: offset, dy: 0)
    }

    private static func rounded(_ corners: [(point: CGPoint, radius: CGFloat)]) -> Path {
        Path { path in
            guard let first = corners.first, let last = corners.last else { return }

            path.move(to: CGPoint(x: (first.point.x + last.point.x) / 2, y: (first.point.y + last.point.y) / 2))
            for (index, corner) in corners.enumerated() {
                path.addArc(tangent1End: corner.point, tangent2End: corners[(index + 1) % corners.count].point, radius: corner.radius)
            }
            path.closeSubpath()
        }
    }

    private static func handle(_ points: [(x: CGFloat, y: CGFloat)], radius: CGFloat, width: CGFloat) -> Path {
        let points = points.map { CGPoint(x: $0.x, y: $0.y) }
        return Path { path in
            path.move(to: points[0])
            path.addArc(tangent1End: points[1], tangent2End: points[2], radius: radius)
            path.addArc(tangent1End: points[2], tangent2End: points[3], radius: radius)
            path.addLine(to: points[3])
        }.strokedPath(StrokeStyle(lineWidth: width, lineCap: .round))
    }
}
