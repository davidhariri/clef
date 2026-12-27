#if os(iOS)
import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

struct CameraCapture: ViewModifier {
    @Binding var presenting: Bool
    let attachments: DraftAttachments
    @State private var capturing = false

    func body(content: Content) -> some View {
        content
            .onChange(of: presenting) {
                guard presenting else { return }
                presenting = false
                Task { await open() }
            }
            .fullScreenCover(isPresented: $capturing) {
                PhotoCamera { photo in
                    capturing = false
                    if let photo {
                        attachments.add(count: 1) { _ in try await AttachmentProcessor.shared.photo(photo) }
                    }
                }
                .ignoresSafeArea()
            }
    }

    private func open() async {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            attachments.error = .camera
            return
        }
        guard await AVCaptureDevice.requestAccess(for: .video) else {
            attachments.error = .permission
            return
        }
        capturing = true
    }
}

private struct PhotoCamera: UIViewControllerRepresentable {
    let finish: (Data?) -> Void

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
        let finish: (Data?) -> Void

        init(finish: @escaping (Data?) -> Void) {
            self.finish = finish
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish((info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.95))
        }
    }
}
#endif
