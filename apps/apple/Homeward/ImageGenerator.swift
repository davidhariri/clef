import SwiftUI

struct ImageGenerator: View {
    let api: ChatAPI
    let model: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: Bool
    @State private var prompt = ""
    @State private var confirming = false
    @State private var generation: Task<Void, Never>?
    @State private var result: CGImage?
    @State private var failure: String?

    private var description: String { prompt.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tooLong: Bool { description.utf16.count > 2_000 }

    var body: some View {
        NavigationStack {
            Group {
                if let result {
                    preview(Image(decorative: result, scale: 1))
                } else {
                    editor
                }
            }
            .navigationTitle(result == nil ? "Generate Image" : "Generated Image")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(result == nil ? "Close" : "Done") { dismiss() }
                }
            }
            .alert("Generate one image?", isPresented: $confirming) {
                Button("Cancel", role: .cancel) { focused = true }
                Button("Generate") { generate() }
            } message: {
                Text("OpenAI will charge the server’s API account for one 1024 × 1024 image using \(model). This isn’t included in a ChatGPT plan.")
            }
        }
        .sheetSize()
        .interactiveDismissDisabled(generation != nil || !prompt.isEmpty)
        .onAppear { focused = result == nil && generation == nil }
        .onDisappear { generation?.cancel() }
    }

    private var editor: some View {
        SettingsForm {
            Section {
                TextField("Describe an image", text: $prompt, axis: .vertical)
                    .lineLimit(4...8)
                    .focused($focused)
                    .privacySensitive()
                    .disabled(generation != nil)
                if generation != nil {
                    HStack {
                        ProgressView()
                        Text("Generating image…").foregroundStyle(Color.quiet)
                    }
                    .accessibilityElement(children: .combine)
                } else {
                    Button("Generate Image") {
                        focused = false
                        confirming = true
                    }
                    .disabled(description.isEmpty || tooLong)
                }
            } footer: {
                if tooLong {
                    Text("Shorten your description to 2,000 characters.")
                } else if let failure {
                    Text(failure)
                } else if generation != nil {
                    Text("Closing this sheet stops waiting. OpenAI may still charge the server’s account.")
                } else {
                    Text("Only this description goes to OpenAI, not your chat. API charges apply.")
                }
            }
        }
    }

    private func preview(_ image: Image) -> some View {
        VStack(spacing: 16) {
            image.resizable().scaledToFit()
                .clipShape(RoundedRectangle(cornerRadius: 18))
                .accessibilityLabel("Generated image: \(description)")
                .privacySensitive()
            ShareLink(item: image, preview: SharePreview("Generated Image", image: image))
                .buttonStyle(.bordered)
                .controlSize(.large)
            Text("Save or share this image before closing. It won’t appear in chat.")
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.quiet)
        }
        .padding()
    }

    private func generate() {
        guard generation == nil, !description.isEmpty, !tooLong else { return }
        failure = nil
        generation = Task {
            defer { generation = nil }
            do {
                let data = try await api.generateImage(prompt: description, model: model)
                let image = try await AttachmentProcessor.shared.generatedImage(data)
                try Task.checkCancellation()
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { result = image }
            } catch ChatError.modelUnavailable {
                failure = "Image generation is busy or unavailable. Check Agent Settings before trying again."
            } catch ChatError.unauthorized {
                failure = ChatError.unauthorized.localizedDescription
            } catch ChatError.missingChat {
                failure = ChatError.missingChat.localizedDescription
            } catch {
                failure = "Couldn’t get the image. OpenAI may have charged the account. Generating again starts a new request."
            }
        }
    }
}
