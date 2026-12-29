import SwiftUI
@main
struct LookProbe: App {
    @State private var draft = MessageDraft()
    @State private var motion = ComposerMotion()
    private let dark = UserDefaults.standard.bool(forKey: "dark")
    var body: some Scene {
        WindowGroup {
            VStack {
                Spacer()
                MessageComposer(draft: draft, api: nil, waiting: false, agents: [], tint: .teal, motion: $motion).padding()
            }
            .frame(minWidth: 320, maxWidth: 420, minHeight: 200, maxHeight: 260)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { Color.surface.ignoresSafeArea() }
            .homewardStyle()
            .preferredColorScheme(dark ? .dark : .light)
            .task {
                draft.attachments.add(pictures: [picture(0.15), picture(0.95)])
                try? await Task.sleep(for: .seconds(2))
                #if os(macOS)
                NSApp.activate()
                try? String(NSApp.windows.first { $0.isVisible }?.windowNumber ?? 0).write(toFile: "/tmp/window", atomically: true, encoding: .utf8)
                #endif
            }
        }
    }
    func picture(_ gray: CGFloat) -> Data {
        let canvas = CGContext(data: nil, width: 400, height: 400, bitsPerComponent: 8, bytesPerRow: 0,
                               space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        canvas.setFillColor(CGColor(gray: gray, alpha: 1))
        canvas.fill(CGRect(x: 0, y: 0, width: 400, height: 400))
        let data = NSMutableData()
        let output = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(output, canvas.makeImage()!, nil)
        CGImageDestinationFinalize(output)
        return data as Data
    }
}
