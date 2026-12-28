import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable
final class DraftAttachments {
    private(set) var files: [MessageAttachment] = []
    private(set) var preparing = false
    var error: AttachmentError?
    let previews: NSCache<NSString, MessageAttachment>

    init(previews: NSCache<NSString, MessageAttachment>) {
        self.previews = previews
        previews.totalCostLimit = 32 * 1024 * 1024
        previews.countLimit = 32
    }

    var isEmpty: Bool { files.isEmpty && !preparing && error == nil }
    var remaining: Int { AttachmentInfo.maxCount - files.count }

    func cache(_ file: MessageAttachment, message: Snapshot.Message, index: Int) {
        let cost = file.data.count + (file.thumbnail.map { $0.width * $0.height * 4 } ?? 0)
        previews.setObject(file, forKey: "\(message.displayID):\(index)" as NSString, cost: cost)
    }

    func cached(_ message: Snapshot.Message, index: Int) -> MessageAttachment? {
        previews.object(forKey: "\(message.displayID):\(index)" as NSString)
    }

    func remove(_ file: MessageAttachment) {
        files.removeAll { $0 === file }
    }

    func clear() {
        files = []
    }

    func add(_ urls: [URL]) {
        add(count: urls.count) { try await AttachmentProcessor.shared.file(urls[$0]) }
    }

    func add(pictures: [Data?]) {
        add(count: pictures.count) { index in
            guard let picture = pictures[index] else { throw AttachmentError.unreadable }
            return try await AttachmentProcessor.shared.photo(picture)
        }
    }

    func add(count: Int, load: @escaping @Sendable (Int) async throws -> MessageAttachment) {
        guard count > 0, !preparing else { return }
        guard count <= remaining else {
            error = .tooMany
            return
        }

        preparing = true
        Task {
            defer { preparing = false }
            do {
                var additions: [MessageAttachment] = []
                for index in 0..<count {
                    additions.append(try await load(index))
                }

                let bytes = (files + additions).filter { !$0.info.isImage }.reduce(0) { $0 + $1.data.count }
                guard bytes <= AttachmentInfo.textLimit else { throw AttachmentError.textSize }
                files.append(contentsOf: additions)
            } catch {
                self.error = error as? AttachmentError ?? .unreadable
            }
        }
    }
}

struct AttachmentMenu: View {
    @Bindable var attachments: DraftAttachments
    #if os(iOS)
    @State private var camera = false
    #endif
    @State private var photos = false
    @State private var files = false
    @State private var selection: [PhotosPickerItem] = []

    var body: some View {
        Menu {
            #if os(iOS)
            Button("Camera", systemImage: "camera") { camera = true }
            #endif
            Button("Photos", systemImage: "photo.on.rectangle") { photos = true }
            Button("Files", systemImage: "folder") { files = true }
        } label: {
            ComposerIcon(name: "plus").foregroundStyle(.primary)
        }
        .menuOrder(.fixed)
        .menuIndicator(.hidden)
        .buttonStyle(.plain)
        .accessibilityLabel("Add attachment")
        .disabled(attachments.preparing || attachments.remaining == 0)
        .photosPicker(isPresented: $photos, selection: $selection, maxSelectionCount: max(1, attachments.remaining),
                      selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current)
        .onChange(of: selection) { _, items in
            guard !items.isEmpty else { return }
            selection = []
            attachments.add(count: items.count) { index in
                guard let photo = try await items[index].loadTransferable(type: SelectedPhoto.self) else {
                    throw AttachmentError.unreadable
                }
                return photo.attachment
            }
        }
        .fileImporter(isPresented: $files, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                attachments.add(urls)
            case .failure:
                attachments.error = .unreadable
            }
        }
        #if os(iOS)
        .modifier(CameraCapture(presenting: $camera, attachments: attachments))
        #endif
        .alert("Couldn’t add attachment", isPresented: Binding(
            get: { attachments.error != nil }, set: { if !$0 { attachments.error = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(attachments.error?.localizedDescription ?? "")
        }
    }
}
