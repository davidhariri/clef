import ImageIO
import UIKit

@MainActor @Observable
final class PicturePlayback {
    var frame: UIImage?
    @ObservationIgnored private var index = 0

    func play(_ file: MessageAttachment) async {
        guard let frames = PictureFrames(file.data), frames.count > 1 else { return }

        let clock = ContinuousClock()
        var due = clock.now
        while !Task.isCancelled {
            guard let next = await frames.next(index % frames.count) else { return }
            do { try await clock.sleep(until: due) } catch { return }

            frame = next.image
            index = (index + 1) % frames.count
            due = max(due, clock.now - .milliseconds(100)) + next.duration
        }
    }
}

private actor PictureFrames {
    nonisolated let count: Int
    private let source: CGImageSource

    init?(_ data: Data) {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        self.source = source
        count = CGImageSourceGetCount(source)
    }

    func next(_ index: Int) -> (image: UIImage, duration: Duration)? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: AttachmentProcessor.pictureSide,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary) else { return nil }
        return (UIImage(cgImage: image), duration(index))
    }

    private func duration(_ index: Int) -> Duration {
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let formats = [kCGImagePropertyGIFDictionary, kCGImagePropertyWebPDictionary, kCGImagePropertyPNGDictionary]
        let seconds = formats.lazy
            .compactMap { properties?[$0] as? [CFString: Any] }
            .compactMap { $0[kCGImagePropertyGIFUnclampedDelayTime] as? Double }
            .first ?? 0
        return .seconds(seconds > 0.011 ? seconds : 0.1)
    }
}
