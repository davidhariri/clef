import SwiftUI
import UniformTypeIdentifiers

typealias Editor = MessageField.Editor

@main
struct PasteProbe: App {
    @State private var draft = MessageDraft()
    @State private var motion = ComposerMotion()

    init() {
        setvbuf(stdout, nil, _IOLBF, 0)
        #if os(macOS)
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            VStack {
                Spacer()
                MessageComposer(draft: draft, api: nil, waiting: false, agents: [], tint: .teal, motion: $motion)
                    .padding()
            }
            .frame(minWidth: 320, minHeight: 400)
            .task {
                guard UserDefaults.standard.bool(forKey: "check") else { return }
                await PasteChecks(draft: draft).run()
            }
        }
    }
}

@MainActor
struct PasteChecks {
    typealias Item = [(type: UTType, data: Data)]

    let draft: MessageDraft

    func run() async {
        try? await Task.sleep(for: .seconds(1))
        let png = picture(.png)
        let jpeg = picture(.jpeg)
        let heic = picture(.heic)
        let tiff = picture(.tiff)
        let link = Data("https://harbour.example/boat.png".utf8)
        let words = Data("harbour".utf8)

        await check("PNG", [[(.png, png)]], photos: 1)
        await check("JPEG", [[(.jpeg, jpeg)]], photos: 1)
        await check("HEIC", [[(.heic, heic)]], photos: 1)
        await check("Browser picture", [[(.tiff, tiff), (.url, link), (.utf8PlainText, link)]], photos: 1)
        await check("Picture with HTML", [[(.html, Data("<img src='boat.png'>".utf8)), (.png, png)]], photos: 1)
        await check("Two pictures", [[(.png, png)], [(.jpeg, jpeg)]], photos: 2)
        await check("Text", [[(.utf8PlainText, words)]], text: "harbour")
        await check("Spreadsheet cells", [[(.utf8PlainText, words), (.png, png)]], text: "harbour")
        await check("Five pictures", Array(repeating: [(.png, png)], count: 5), error: true)
        print("Paste checks finished")
        #if os(macOS)
        exit(0)
        #endif
    }

    private func check(_ name: String, _ items: [Item], photos: Int = 0, text: String = "", error: Bool = false) async {
        guard let editor = editor() else { return print("FAIL \(name): no editor") }

        copy(items)
        #if os(macOS)
        editor.window?.makeFirstResponder(editor)
        let allowed = editor.validateUserInterfaceItem(PasteItem())
        #else
        editor.becomeFirstResponder()
        let allowed = editor.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil)
        #endif
        editor.paste(nil)
        try? await Task.sleep(for: .milliseconds(100))
        while draft.attachments.preparing { try? await Task.sleep(for: .milliseconds(20)) }

        let passed = allowed && draft.attachments.files.count == photos && draft.text == text
            && (draft.attachments.error != nil) == error
        print("\(passed ? "PASS" : "FAIL") \(name): allowed \(allowed), photos \(draft.attachments.files.count), "
              + "text \"\(draft.text)\", error \(String(describing: draft.attachments.error))")

        draft.attachments.error = nil
        draft.attachments.clear()
        draft.edit("", replacing: NSRange(location: 0, length: draft.text.utf16.count))
        draft.move(to: NSRange(location: 0, length: 0), composing: false)
        try? await Task.sleep(for: .milliseconds(600))
    }

    private func copy(_ items: [Item]) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects(items.map { item in
            let copied = NSPasteboardItem()
            for part in item { copied.setData(part.data, forType: .init(part.type.identifier)) }
            return copied
        })
        #else
        UIPasteboard.general.setItemProviders(items.map { item in
            let copied = NSItemProvider()
            for part in item {
                copied.registerDataRepresentation(for: part.type, visibility: .all) { finish in
                    finish(part.data, nil)
                    return nil
                }
            }
            return copied
        }, localOnly: true, expirationDate: nil)
        #endif
    }

    private func editor() -> Editor? {
        #if os(macOS)
        var views: [NSView] = NSApp.windows.compactMap(\.contentView)
        #else
        var views: [UIView] = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        #endif
        while let view = views.popLast() {
            if let editor = view as? Editor { return editor }
            views += view.subviews
        }
        return nil
    }

    private func picture(_ type: UTType) -> Data {
        let canvas = CGContext(data: nil, width: 640, height: 480, bitsPerComponent: 8, bytesPerRow: 0,
                               space: CGColorSpace(name: CGColorSpace.sRGB)!,
                               bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        canvas.setFillColor(CGColor(red: 0.1, green: 0.5, blue: 0.6, alpha: 1))
        canvas.fill(CGRect(x: 0, y: 0, width: 640, height: 480))
        let data = NSMutableData()
        let output = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(output, canvas.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(output))
        return data as Data
    }
}

#if os(macOS)
private final class PasteItem: NSObject, NSValidatedUserInterfaceItem {
    let action: Selector? = #selector(NSText.paste(_:))
    let tag = 0
}
#endif
