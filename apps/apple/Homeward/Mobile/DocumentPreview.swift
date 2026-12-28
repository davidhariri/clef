#if os(iOS)
import SwiftUI

struct DocumentPreview: View {
    let name: String
    let load: @MainActor () async throws -> MessageAttachment
    @Environment(\.dismiss) private var dismiss
    @State private var text: String?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            Group {
                if let text {
                    ScrollView {
                        Text(verbatim: text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                            .padding()
                    }
                } else if failed {
                    ContentUnavailableView {
                        Label("Couldn’t open attachment", systemImage: "doc.badge.ellipsis")
                    } actions: {
                        Button("Try Again") { attempt += 1 }
                    }
                } else {
                    ProgressView("Opening attachment…")
                }
            }
            .navigationTitle(name)
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task(id: attempt) {
                failed = false
                do {
                    let file = try await load()
                    text = String(decoding: file.data, as: UTF8.self)
                } catch {
                    if !Task.isCancelled { failed = true }
                }
            }
        }
    }
}
#endif
