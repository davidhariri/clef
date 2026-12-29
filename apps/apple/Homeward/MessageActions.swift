import SwiftUI

private enum Reactions {
    static let quick = ["👍", "👎", "❤️", "😂", "🎉"]

    #if os(macOS)
    @MainActor static let palette = quick.map { emoji in
        let icon = NSImage(size: CGSize(width: 22, height: 22), flipped: false) { _ in
            (emoji as NSString).draw(at: .zero, withAttributes: [.font: NSFont.systemFont(ofSize: 17)])
            return true
        }
        return (emoji: emoji, icon: Image(nsImage: icon).renderingMode(.original))
    }
    #else
    private static let more = Array("😮😢😍🔥👏🙏🥹🤣😭🤔😅😬🙂🙃😎🤯🥳😡💯✅👀🚀💪🤝🫡🤩😊😴🤷👌").map(String.init)

    @MainActor static let palette = (quick + more).map { emoji in
        let icon = UIGraphicsImageRenderer(size: CGSize(width: 28, height: 28)).image { _ in
            (emoji as NSString).draw(at: .zero, withAttributes: [.font: UIFont.systemFont(ofSize: 23)])
        }
        return (emoji: emoji, icon: Image(uiImage: icon).renderingMode(.original))
    }
    #endif

    static func label(_ emoji: String, selected: String?) -> String {
        selected == emoji ? "Remove \(emoji) reaction" : "React with \(emoji)"
    }
}

struct MessageActions: ViewModifier {
    let message: Snapshot.Message
    let agentName: String
    let draft: MessageDraft
    let api: ChatAPI?
    let highlighted: Bool
    let pending: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var reacting = false
    @State private var failure: Failure?
    @State private var sharing: [URL]?

    private struct Failure {
        let title: String
        var detail = ""
    }

    private var outgoing: Bool { message.isMine }
    private var canReact: Bool { api != nil && !pending && !reacting }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous)

        content
            .overlay {
                if highlighted {
                    shape.strokeBorder(Color.brand, lineWidth: 3)
                        .padding(-4)
                        .allowsHitTesting(false)
                }
            }
            .accessibilityActions {
                if !pending { Button("Reply", action: reply) }
                if !message.text.isEmpty { Button("Copy", action: copy) }
                if !pictures.isEmpty {
                    Button(copyPictures, action: copyImages)
                    Button(savePictures, action: saveImages)
                    Button("Share…", action: shareImages)
                }
                if canReact {
                    ForEach(Reactions.quick, id: \.self) { emoji in
                        Button(Reactions.label(emoji, selected: message.reaction)) {
                            react(message.reaction == emoji ? nil : emoji)
                        }
                    }
                }
            }
            .overlay(alignment: outgoing ? .topLeading : .topTrailing) {
                if hasBadge {
                    badge
                        .transition(reactionTransition)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .offset(x: outgoing == (direction == .leftToRight) ? reactionOffset.width : -reactionOffset.width,
                                y: reactionOffset.height)
                }
                if reacting {
                    DelayedProgress(size: .mini, delay: .milliseconds(250))
                        .accessibilityLabel("Updating reaction")
                        .frame(width: targetSize, height: targetSize, alignment: .bottom)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .allowsHitTesting(false)
                }
            }
            #if os(iOS)
            .contentShape(.contextMenuPreview, LiftedBubble(badge: !hasBadge ? nil : outgoing ? .leading : .trailing))
            #endif
            .contextMenu { menu }
            .menuOrder(.fixed)
            #if os(iOS)
            .modifier(SwipeToReply(shift: outgoing && hasBadge ? -targetSize : 0, enabled: !pending, reply: reply))
            #endif
            .background {
                if let sharing { ShareSheet(files: sharing) { self.sharing = nil }.accessibilityHidden(true) }
            }
            .alert(failure?.title ?? "", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure?.detail ?? "")
            }
    }

    private var hasBadge: Bool { message.reaction != nil || message.reactions?.isEmpty == false }

    @ViewBuilder
    private var badge: some View {
        if let reactions = message.reactions {
            Menu {
                Section {
                    ForEach(Array(reactions.enumerated()), id: \.offset) { _, reaction in
                        Text(verbatim: "\(reaction.emoji) \(reaction.person?.name ?? agentName)")
                    }
                }
                if let own = message.reaction {
                    Button("Remove \(own)", systemImage: "xmark") { react(nil) }.disabled(!canReact)
                }
            } label: {
                pill(emoji(in: reactions), count: reactions.count)
            }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .accessibilityLabel(reactions.map { "\($0.emoji) from \($0.person?.name ?? agentName)" }.formatted())
        } else if let reaction = message.reaction {
            Button { react(nil) } label: { pill([reaction], count: 1) }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(reaction) reaction")
                .disabled(pending || reacting)
        }
    }

    private func emoji(in reactions: [Snapshot.Reaction]) -> [String] {
        reactions.reduce(into: []) { found, reaction in
            if !found.contains(reaction.emoji), found.count < 3 { found.append(reaction.emoji) }
        }
    }

    private func pill(_ emoji: [String], count: Int) -> some View {
        HStack(spacing: 2) {
            ForEach(emoji, id: \.self) { Text(verbatim: $0).font(.system(size: reactionSymbol)) }
            if count > emoji.count {
                Text(verbatim: "\(count)").font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(Color.quiet)
            }
        }
        .contentTransition(.identity)
        .padding(.horizontal, emoji.count == 1 && count == 1 ? 0 : 7)
        .frame(minWidth: reactionSize, minHeight: reactionSize)
        .background(Color.incomingBubble, in: Capsule())
        .padding(2.5)
        .background(Color.surface, in: Capsule())
        .fixedSize()
        .padding(.horizontal, max(0, (targetSize - reactionSize) / 2 - 2.5))
        .frame(minWidth: targetSize, minHeight: targetSize)
        .contentShape(Rectangle())
    }

    private var reactionTransition: AnyTransition {
        if reduceMotion { return .opacity.animation(.easeOut(duration: 0.12)) }
        return .asymmetric(
            insertion: .scale(scale: 0.35).combined(with: .opacity).animation(.spring(duration: 0.34, bounce: 0.22)),
            removal: .scale(scale: 0.55).combined(with: .opacity).animation(.easeOut(duration: 0.16))
        )
    }

    @ViewBuilder
    private var menu: some View {
        if canReact {
            ControlGroup {
                ForEach(Reactions.palette, id: \.emoji) { choice in
                    Toggle(isOn: Binding(
                        get: { message.reaction == choice.emoji },
                        set: { react($0 ? choice.emoji : nil) }
                    )) {
                        Label { Text(Reactions.label(choice.emoji, selected: message.reaction)) } icon: { choice.icon }
                    }
                }
            }
            .controlGroupStyle(.palette)
            .menuActionDismissBehavior(.enabled)
        }

        if !pending { Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply) }
        if !message.text.isEmpty { Button("Copy", systemImage: "doc.on.doc", action: copy) }
        if !pictures.isEmpty {
            Button(copyPictures, systemImage: message.text.isEmpty ? "doc.on.doc" : "photo.on.rectangle", action: copyImages)
            Button(savePictures, systemImage: "square.and.arrow.down", action: saveImages)
            Button("Share…", systemImage: "square.and.arrow.up", action: shareImages)
        }
    }

    private func copy() {
        Clipboard.copy(message.text)
    }

    private var pictures: [SharedPicture] {
        MessagePictures(message: message, draft: draft, api: api).items
    }

    private var pictureNoun: String { pictures.count == 1 ? "Image" : "\(pictures.count) Images" }

    private var copyPictures: String { message.text.isEmpty ? "Copy" : "Copy \(pictureNoun)" }

    private var savePictures: String {
        #if os(macOS)
        "Save \(pictureNoun)…"
        #else
        "Save \(pictureNoun)"
        #endif
    }

    private func copyImages() {
        export("Couldn’t copy") { try await PictureExport.copy($0) }
    }

    private func saveImages() {
        export("Couldn’t save") { try await PictureExport.save($0) }
    }

    private func shareImages() {
        export("Couldn’t share") { sharing = try await PictureExport.files($0) }
    }

    private func export(_ title: String, action: @escaping @MainActor ([SharedPicture]) async throws -> Void) {
        let pictures = pictures
        Task {
            do {
                try await action(pictures)
            } catch {
                failure = Failure(title: title, detail: error is PictureError
                                  ? error.localizedDescription : "Check your connection, then try again.")
            }
        }
    }

    private func reply() {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { draft.reply = message }
    }

    private func react(_ reaction: String?) {
        guard let api, canReact else { return }
        reacting = true
        Task {
            defer { reacting = false }
            do {
                try await api.react(reaction, to: message.id, installation: ReplyNotifications.shared.installation)
                #if os(iOS)
                UISelectionFeedbackGenerator().selectionChanged()
                #endif
            } catch {
                failure = Failure(title: "Couldn’t update reaction")
            }
        }
    }
}
