import UIKit
import UniformTypeIdentifiers

struct SharedContent: Sendable {
    private enum Item: Sendable {
        case file(URL), link(URL), text(String), data(Data)
    }

    private(set) var links: [URL] = []
    private(set) var texts: [String] = []
    private(set) var files: [MessageAttachment] = []

    var isEmpty: Bool { links.isEmpty && texts.isEmpty && files.isEmpty }

    func message(adding note: String) -> String {
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return ([note] + texts + links.map(\.absoluteString)).filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    @MainActor
    static func load(_ items: [NSExtensionItem]) async throws -> SharedContent {
        var content = SharedContent()
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            try await content.add(provider)
        }

        if content.isEmpty {
            content.texts = items.compactMap { $0.attributedContentText?.string }.filter { !$0.isEmpty }
        }
        guard !content.isEmpty else { throw AttachmentError.unsupported }
        guard content.files.count <= AttachmentInfo.maxCount else { throw AttachmentError.tooMany }

        let bytes = content.files.filter { !$0.info.isImage }.reduce(0) { $0 + $1.data.count }
        guard bytes <= AttachmentInfo.textLimit else { throw AttachmentError.textSize }
        return content
    }

    @MainActor
    private mutating func add(_ provider: NSItemProvider) async throws {
        let known: [UTType] = [.image, .fileURL, .url, .plainText]
        let match = known.first { provider.hasItemConformingToTypeIdentifier($0.identifier) }
        guard let type = match ?? provider.registeredContentTypes.first else { throw AttachmentError.unsupported }

        switch try await Self.item(from: provider, type: type) {
        case .link(let url):
            links.append(url)
        case .text(let text):
            if !text.isEmpty { texts.append(text) }
        case .file(let url):
            files.append(try await type == .image ? AttachmentProcessor.shared.photo(url) : AttachmentProcessor.shared.file(url))
        case .data(let data) where type == .image:
            files.append(try await AttachmentProcessor.shared.photo(data))
        case .data(let data):
            files.append(try await Self.attachment(data, name: provider.suggestedName, type: type))
        }
    }

    @MainActor
    private static func item(from provider: NSItemProvider, type: UTType) async throws -> Item {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { @Sendable value, _ in
                let item: Item? = switch value {
                case let url as URL: url.isFileURL ? .file(url) : .link(url)
                case let text as String: .text(text)
                case let text as NSAttributedString: .text(text.string)
                case let image as UIImage: image.pngData().map(Item.data)
                case let data as Data: received(data, type: type)
                default: nil
                }

                if let item {
                    continuation.resume(returning: item)
                } else {
                    continuation.resume(throwing: AttachmentError.unreadable)
                }
            }
        }
    }

    private static func received(_ data: Data, type: UTType) -> Item {
        if type == .url || type == .fileURL, let url = URL(dataRepresentation: data, relativeTo: nil) {
            return url.isFileURL ? .file(url) : .link(url)
        }
        if type == .plainText, let text = String(data: data, encoding: .utf8) { return .text(text) }
        return .data(data)
    }

    private static func attachment(_ data: Data, name: String?, type: UTType) async throws -> MessageAttachment {
        let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }

        var url = folder.appending(component: name ?? "File")
        if url.pathExtension.isEmpty { url.appendPathExtension(for: type) }
        try data.write(to: url)
        return try await AttachmentProcessor.shared.file(url)
    }
}
