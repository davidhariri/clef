import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import Photos
#endif

@MainActor
struct MessagePictures {
    let message: Snapshot.Message
    let draft: MessageDraft
    let api: ChatAPI?

    var items: [SharedPicture] {
        if let picture = message.picture { return [item(index: 0, type: picture.type)] }
        return (message.attachments ?? []).prefix(AttachmentInfo.maxCount).enumerated()
            .filter(\.element.isImage)
            .map { item(index: $0.offset, type: $0.element.type) }
    }

    func local(_ index: Int) -> MessageAttachment? {
        let sending = draft.pending.first { $0.key.uuidString == message.requestId }?.input.attachments
        let file = sending?.dropFirst(index).first ?? draft.attachments.cached(message, index: index)
        guard let expected = message.attachments?.dropFirst(index).first else { return file }
        return file?.info == expected ? file : nil
    }

    func load(_ index: Int) async throws -> MessageAttachment {
        if let file = local(index) { return file }
        guard let api else { throw ChatError.unavailable }

        let file: MessageAttachment
        if let picture = message.picture {
            file = try await api.picture(entry: message.id, info: picture)
        } else if let info = message.attachments?.dropFirst(index).first {
            file = try await api.attachment(entry: message.id, index: index, info: info)
        } else {
            throw AttachmentError.unreadable
        }
        try Task.checkCancellation()
        draft.attachments.cache(file, message: message, index: index)
        return file
    }

    private func item(index: Int, type: String) -> SharedPicture {
        SharedPicture(type: UTType(mimeType: type) ?? .image) { try await load(index) }
    }
}

struct SharedPicture {
    let type: UTType
    let load: @MainActor () async throws -> MessageAttachment
}

enum PictureError: LocalizedError {
    case permission

    var errorDescription: String? { "Allow Homeward to add photos in Settings, then try again." }
}

@MainActor
enum PictureExport {
    static func files(_ pictures: [SharedPicture]) async throws -> [URL] {
        var files: [URL] = []
        for picture in pictures { files.append(try await AttachmentProcessor.shared.export(picture.load())) }
        return files
    }

    static func copy(_ pictures: [SharedPicture]) async throws {
        var files: [(type: UTType, data: Data)] = []
        for picture in pictures { files.append((picture.type, try await picture.load().data)) }

        #if os(macOS)
        let items = files.map { file in
            let item = NSPasteboardItem()
            item.setData(file.data, forType: .init(file.type.identifier))
            if let still = NSImage(data: file.data)?.tiffRepresentation { item.setData(still, forType: .tiff) }
            return item
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects(items)
        #else
        UIPasteboard.general.items = files.map { [$0.type.identifier: $0.data] }
        #endif
    }

    #if os(macOS)
    static func save(_ pictures: [SharedPicture]) async throws {
        for file in try await files(pictures) {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = file.lastPathComponent
            panel.allowedContentTypes = UTType(filenameExtension: file.pathExtension).map { [$0] } ?? []
            panel.canCreateDirectories = true

            let window = NSApp.keyWindow ?? NSApp.mainWindow
            let response = if let window { await panel.beginSheetModal(for: window) } else { await panel.begin() }
            guard response == .OK, let destination = panel.url else { return }
            try Data(contentsOf: file).write(to: destination, options: .atomic)
        }
    }
    #else
    static func save(_ pictures: [SharedPicture]) async throws {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else { throw PictureError.permission }

        try await add(files(pictures))
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    private nonisolated static func add(_ files: [URL]) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            for file in files { PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: nil) }
        }
    }
    #endif
}
