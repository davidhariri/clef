import CoreGraphics
import Foundation
let a = CommandLine.arguments
let from = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
func post(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)!.post(tap: .cghidEventTap)
    usleep(40_000)
}
post(.mouseMoved, from)
if a[1] == "right" {
    post(.rightMouseDown, from, .right); post(.rightMouseUp, from, .right)
} else if a[1] == "click" {
    post(.leftMouseDown, from); post(.leftMouseUp, from)
} else {
    let to = CGPoint(x: Double(a[4])!, y: Double(a[5])!)
    post(.leftMouseDown, from); usleep(300_000)
    for step in 1...25 { post(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * Double(step) / 25, y: from.y + (to.y - from.y) * Double(step) / 25)) }
    usleep(500_000); post(.leftMouseUp, to)
}
