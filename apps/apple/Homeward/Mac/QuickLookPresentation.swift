#if os(macOS)
import QuickLook
import SwiftUI

struct QuickLookPresentation: ViewModifier {
    @Binding var presenting: Bool
    let load: @MainActor () async throws -> MessageAttachment
    @State private var file: URL?
    @State private var failed = false

    func body(content: Content) -> some View {
        content
            .quickLookPreview($file)
            .task(id: presenting) {
                guard presenting else { return }
                defer { presenting = false }
                do {
                    file = try await AttachmentProcessor.shared.export(load())
                } catch {
                    if !Task.isCancelled { failed = true }
                }
            }
            .alert("Couldn’t open attachment", isPresented: $failed) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Check your connection, then try again.")
            }
    }
}
#endif
