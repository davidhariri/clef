import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable
final class DraftAttachments {
    private(set) var files: [MessageAttachment] = []
    private(set) var preparing = false
    var error: AttachmentError?
    private let previews = NSCache<NSString, MessageAttachment>()

    init() {
        previews.totalCostLimit = 32 * 1024 * 1024
        previews.countLimit = 32
    }

    var isEmpty: Bool { files.isEmpty && !preparing && error == nil }
    var remaining: Int { AttachmentInfo.maxCount - files.count }

    func cache(_ file: MessageAttachment, message: Snapshot.Message, index: Int) {
        let cost = file.data.count + (file.thumbnail.map { Int($0.size.width * $0.size.height) * 4 } ?? 0)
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
    @State private var camera = false
    @State private var photos = false
    @State private var files = false
    @State private var selection: [PhotosPickerItem] = []

    var body: some View {
        Menu {
            Button("Camera", systemImage: "camera") { Task { await openCamera() } }
            Button("Photos", systemImage: "photo.on.rectangle") { photos = true }
            Button("Files", systemImage: "folder") { files = true }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 22, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 50, height: 50)
                .modifier(GlassCircle(tint: nil, interactive: true))
                .contentShape(Circle())
        }
        .menuOrder(.fixed)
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
                attachments.add(count: urls.count) { index in
                    try await AttachmentProcessor.shared.file(urls[index])
                }
            case .failure:
                attachments.error = .unreadable
            }
        }
        .fullScreenCover(isPresented: $camera) {
            PhotoCamera { image in
                camera = false
                if let image {
                    attachments.add(count: 1) { _ in try await AttachmentProcessor.shared.photo(image) }
                }
            }
            .ignoresSafeArea()
        }
        .alert("Couldn’t add attachment", isPresented: Binding(
            get: { attachments.error != nil }, set: { if !$0 { attachments.error = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(attachments.error?.localizedDescription ?? "")
        }
    }

    private func openCamera() async {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            attachments.error = .camera
            return
        }
        guard await AVCaptureDevice.requestAccess(for: .video) else {
            attachments.error = .permission
            return
        }
        camera = true
    }
}

private struct PhotoCamera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier]
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let finish: (UIImage?) -> Void

        init(finish: @escaping (UIImage?) -> Void) {
            self.finish = finish
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(info[.originalImage] as? UIImage)
        }
    }
}
