import CoreTransferable
import CryptoKit
import ImageIO
import PDFKit
import UniformTypeIdentifiers

struct AttachmentInfo: Decodable, Equatable, Sendable {
    static let maxCount = 4
    static let textLimit = 32 * 1024
    static let imageLimit = 1024 * 1024

    let name: String
    let type: String
    let size: Int

    var isImage: Bool { type == "image/jpeg" }

    var supported: Bool {
        guard size > 0, Self.validName(name) else { return false }
        return isImage ? size <= Self.imageLimit : type == "text/plain" && size <= Self.textLimit
    }

    static func validName(_ name: String) -> Bool {
        !name.isEmpty && name != "." && name != ".." && name.utf16.count <= 128
            && name == name.trimmingCharacters(in: .whitespacesAndNewlines)
            && !name.contains("/") && !name.contains("\\")
            && name.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
    }
}

final class MessageAttachment: Identifiable, Encodable, Sendable {
    let name: String
    let type: String
    let data: Data
    let thumbnail: CGImage?
    let source: URL?

    var info: AttachmentInfo { AttachmentInfo(name: name, type: type, size: data.count) }

    private enum CodingKeys: CodingKey {
        case name, type, data
    }

    fileprivate init(name: String, type: String, data: Data, thumbnail: CGImage? = nil, source: URL? = nil) {
        self.name = name
        self.type = type
        self.data = data
        self.thumbnail = thumbnail
        self.source = source
    }
}

enum AttachmentError: LocalizedError {
    case tooMany, name, unsupported, unreadable, imageSize, textSize, invalidText, pdf, pdfSize, camera, permission

    var errorDescription: String? {
        switch self {
        case .tooMany: "Choose up to four attachments per message."
        case .name: "Use a shorter filename without slashes or control characters (up to 128 characters)."
        case .unsupported: "Choose a still photo, a PDF with selectable text, or a UTF-8 text file."
        case .unreadable: "Couldn’t read this attachment. Try another file."
        case .imageSize: "Choose a smaller photo. Homeward accepts photos up to 32 MB and sends JPEGs up to 1 MB."
        case .textSize: "The text in all attachments, including text from PDFs, must fit within 32 KB."
        case .invalidText: "Choose a nonempty UTF-8 text file."
        case .pdf: "Homeward sends PDFs as text only. Choose an unlocked PDF with selectable text on every page."
        case .pdfSize: "Choose a PDF with at most 256 pages and a file size of 16 MB or less."
        case .camera: "The camera isn’t available. Choose a photo or file instead."
        case .permission: "To take a photo, allow camera access for Homeward in Settings."
        }
    }
}

extension UTType {
    static func picture(in identifiers: [String]) -> String? {
        let preferred = identifiers.first { identifier in
            guard let type = UTType(identifier) else { return false }
            return type.conforms(to: .image) || type.conforms(to: .plainText)
        }
        guard let preferred, UTType(preferred)?.conforms(to: .image) == true else { return nil }
        return preferred
    }
}

struct SelectedPhoto: Transferable {
    let attachment: MessageAttachment

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { file in
            let photo = try await AttachmentProcessor.shared.photo(file.file)
            return SelectedPhoto(attachment: photo)
        }
    }
}

actor AttachmentProcessor {
    static let shared = AttachmentProcessor()
    static let pictureSide = 1400
    private let imageSide = 1600
    private let imageFileLimit = 32 * 1024 * 1024
    private let pdfFileLimit = 16 * 1024 * 1024

    func file(_ url: URL) throws -> MessageAttachment {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }

        let name = url.lastPathComponent
        let ext = url.pathExtension.lowercased()
        let type = UTType(filenameExtension: ext)
        if type?.conforms(to: .image) == true {
            return try photo(url)
        }
        if type == .pdf {
            let bytes = try read(url, limit: pdfFileLimit, overflow: .pdfSize)
            return try text(pdfText(bytes), name: name + ".txt")
        }

        let extensions = ["md", "markdown", "csv", "tsv", "log", "json", "jsonl", "yaml", "yml", "toml", "xml",
                          "html", "css", "js", "jsx", "ts", "tsx", "py", "rs", "go", "rb", "sql", "sh", "kt", "java",
                          "c", "h", "cpp", "hpp", "swift", "m", "mm", "cs", "php", "lua", "r", "dart", "txt"]
        guard type?.conforms(to: .plainText) == true || type?.conforms(to: .sourceCode) == true
                || extensions.contains(ext) else { throw AttachmentError.unsupported }

        return try text(read(url, limit: AttachmentInfo.textLimit, overflow: .textSize), name: name)
    }

    private func read(_ url: URL, limit: Int, overflow: AttachmentError) throws -> Data {
        var url = url
        url.removeAllCachedResourceValues()
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true else { throw AttachmentError.unsupported }
        guard let size = values.fileSize, size <= limit else { throw overflow }

        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var data = Data()
        while let chunk = try handle.read(upToCount: limit + 1 - data.count), !chunk.isEmpty {
            data.append(chunk)
            guard data.count <= limit else { throw overflow }
        }
        guard data.count == size else { throw AttachmentError.unreadable }
        return data
    }

    private func pdfText(_ data: Data) throws -> Data {
        guard let pdf = PDFDocument(data: data), !pdf.isLocked, pdf.allowsCopying, pdf.pageCount > 0 else {
            throw AttachmentError.pdf
        }
        guard pdf.pageCount <= 256 else { throw AttachmentError.pdfSize }

        var result = Data()
        for index in 0..<pdf.pageCount {
            try Task.checkCancellation()
            try autoreleasepool {
                guard let page = pdf.page(at: index) else { throw AttachmentError.pdf }
                guard page.numberOfCharacters <= AttachmentInfo.textLimit else { throw AttachmentError.textSize }
                guard let text = page.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    throw AttachmentError.pdf
                }

                if index > 0 { result.append(contentsOf: "\n\n".utf8) }
                guard result.count + text.utf8.count <= AttachmentInfo.textLimit else { throw AttachmentError.textSize }
                result.append(contentsOf: text.utf8)
            }
        }
        return result
    }

    private func text(_ data: Data, name: String) throws -> MessageAttachment {
        guard AttachmentInfo.validName(name) else { throw AttachmentError.name }
        guard !data.isEmpty, !data.contains(0), String(data: data, encoding: .utf8) != nil else {
            throw AttachmentError.invalidText
        }
        return MessageAttachment(name: name, type: "text/plain", data: data)
    }

    func photo(_ url: URL) throws -> MessageAttachment {
        try photo(read(url, limit: imageFileLimit, overflow: .imageSize))
    }

    func photo(_ data: Data) throws -> MessageAttachment {
        try photo(decode(data, side: imageSide))
    }

    private func photo(_ image: CGImage) throws -> MessageAttachment {
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let canvas = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                     space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
            throw AttachmentError.unreadable
        }
        canvas.setFillColor(CGColor(gray: 1, alpha: 1))
        canvas.fill(bounds)
        canvas.draw(image, in: bounds)
        guard let pixels = canvas.makeImage() else { throw AttachmentError.unreadable }

        for quality: CGFloat in [0.86, 0.72, 0.56, 0.4, 0.25] {
            try Task.checkCancellation()
            if let data = compressed(pixels, quality: quality), data.count <= AttachmentInfo.imageLimit {
                return try jpeg(withoutMetadata(data), name: "Photo.jpg")
            }
        }
        throw AttachmentError.imageSize
    }

    private func compressed(_ image: CGImage, quality: CGFloat) -> Data? {
        let data = NSMutableData()
        guard let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }

        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(output) ? data as Data : nil
    }

    private func withoutMetadata(_ jpeg: Data) throws -> Data {
        var offset = 2
        while offset + 4 <= jpeg.count, jpeg[offset] == 0xff, (0xe0...0xef).contains(jpeg[offset + 1]) {
            let length = Int(jpeg[offset + 2]) * 256 + Int(jpeg[offset + 3])
            guard length >= 2, offset + 2 + length < jpeg.count else { throw AttachmentError.unreadable }
            offset += 2 + length
        }

        var pixels = jpeg
        pixels.removeSubrange(2..<offset)
        return pixels
    }

    private func decode(_ data: Data, side: Int, normalized: Bool = false, animated: Bool = false) throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), animated || CGImageSourceGetCount(source) == 1,
              let identifier = CGImageSourceGetType(source) as String?, UTType(identifier)?.conforms(to: .image) == true,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int else { throw AttachmentError.unsupported }
        guard (1...32_768).contains(width), (1...32_768).contains(height), width * height <= 100_000_000 else {
            throw AttachmentError.imageSize
        }
        if normalized {
            guard identifier == UTType.jpeg.identifier, max(width, height) <= imageSide else {
                throw AttachmentError.unsupported
            }
        }

        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { throw AttachmentError.unreadable }
        return image
    }

    private func jpeg(_ data: Data, name: String) throws -> MessageAttachment {
        let thumbnail = try decode(data, side: 384, normalized: true)
        return MessageAttachment(name: name, type: "image/jpeg", data: data, thumbnail: thumbnail)
    }

    func received(_ data: Data, info: AttachmentInfo) throws -> MessageAttachment {
        guard info.supported, data.count == info.size else { throw AttachmentError.unreadable }
        return try info.isImage ? jpeg(data, name: info.name) : text(data, name: info.name)
    }

    func generatedImage(_ data: Data) throws -> CGImage {
        guard data.count <= AttachmentInfo.imageLimit else { throw AttachmentError.imageSize }
        return try decode(data, side: imageSide, normalized: true)
    }

    func preview(_ file: MessageAttachment) throws -> CGImage {
        guard file.source != nil else { return try decode(file.data, side: imageSide, normalized: true) }
        return try decode(file.data, side: 3000, animated: true)
    }

    func picture(_ data: Data, info: WebPicture) throws -> MessageAttachment {
        guard let source = info.url, let suffix = UTType(mimeType: info.type)?.preferredFilenameExtension else {
            throw AttachmentError.unsupported
        }
        let still = try decode(data, side: Self.pictureSide, animated: true)
        return MessageAttachment(name: "Picture.\(suffix)", type: info.type, data: data, thumbnail: still, source: source)
    }

    func icon(_ data: Data) throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let kind = CGImageSourceGetType(source) as String?, [UTType.png, .ico].map(\.identifier).contains(kind) else {
            throw AttachmentError.unsupported
        }
        let sizes = (0..<min(16, CGImageSourceGetCount(source))).map { index in
            let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
            return properties?[kCGImagePropertyPixelWidth] as? Int ?? 0
        }
        guard let largest = sizes.indices.max(by: { sizes[$0] < sizes[$1] }), (1...1024).contains(sizes[largest]),
              let image = CGImageSourceCreateImageAtIndex(source, largest, nil) else { throw AttachmentError.unreadable }

        let side = 96
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        let fitted = image.fitted(in: bounds)
        guard let shape = CGContext.square(side), let canvas = CGContext.square(side) else { throw AttachmentError.unreadable }
        shape.draw(image, in: fitted)

        canvas.setFillColor(CGColor(gray: 1, alpha: 1))
        canvas.fill(bounds)
        canvas.draw(image, in: shape.fillsCorners(side: side) ? fitted : image.fitted(in: bounds.insetBy(dx: 15, dy: 15)))
        guard let result = canvas.makeImage() else { throw AttachmentError.unreadable }
        return result
    }

    func export(_ file: MessageAttachment) throws -> URL {
        let digest = SHA256.hash(data: file.data).prefix(8).map { String(format: "%02x", $0) }.joined()
        let folder = URL.temporaryDirectory.appending(components: "Attachments", digest)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(component: file.name)
        try file.data.write(to: url, options: .atomic)
        return url
    }
}

private extension CGImage {
    func fitted(in bounds: CGRect) -> CGRect {
        let scale = min(bounds.width / CGFloat(width), bounds.height / CGFloat(height))
        let size = CGSize(width: CGFloat(width) * scale, height: CGFloat(height) * scale)
        return CGRect(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2, width: size.width, height: size.height)
    }
}

private extension CGContext {
    static func square(_ side: Int) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        context?.interpolationQuality = .high
        return context
    }

    func fillsCorners(side: Int) -> Bool {
        guard let pixels = data?.assumingMemoryBound(to: UInt8.self) else { return false }
        let last = side - 1
        return [(0, 0), (last, 0), (0, last), (last, last)].allSatisfy { x, y in pixels[(y * side + x) * 4 + 3] > 128 }
    }
}
