import SwiftUI

struct LookPicker: View {
    let choosesShape: Bool
    let save: (AgentLook) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var look: AgentLook
    @State private var saving = false
    @State private var error: String?
    private let original: AgentLook

    init(look: AgentLook, choosesShape: Bool, save: @escaping (AgentLook) async throws -> Void) {
        self.choosesShape = choosesShape
        self.save = save
        original = look
        _look = State(initialValue: look)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 28) {
                    preview
                    if choosesShape {
                        choices("Shape", AgentShape.allCases, selected: look.shape, label: \.label) { shape in
                            look.shape = shape
                        } icon: { shape in
                            AgentIcon(look: AgentLook(shape: shape, color: look.color), size: 52)
                        }
                    }
                    choices("Color", AgentColor.allCases, selected: look.color, label: \.label) { color in
                        look.color = color
                    } icon: { color in
                        Circle()
                            .fill(LinearGradient(colors: [color.top, color.bottom], startPoint: .top, endPoint: .bottom))
                            .frame(width: 34, height: 34)
                            .frame(height: 42)
                    }
                }
                .padding(20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(Color.surface)
            .disabled(saving)
            #if os(macOS)
            .toolbarBackground(Color.surface, for: .windowToolbar)
            .toolbarBackgroundVisibility(.visible, for: .windowToolbar)
            #endif
            .navigationTitle("Pick a Look")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") { saving = true }
                        .disabled(saving || look == original)
                }
            }
            .alert("Couldn’t save the look", isPresented: Binding(
                get: { error != nil },
                set: { if !$0 { error = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(error ?? "")
            }
            .task(id: saving) {
                if saving { await submit() }
            }
        }
        #if os(macOS)
        .frame(width: 420, height: 520)
        .homewardSheet()
        #else
        .presentationDetents([.fraction(0.75), .large])
        #endif
        .interactiveDismissDisabled(saving || look != original)
    }

    private var preview: some View {
        VStack(spacing: 12) {
            AgentIcon(look: look, size: 132)
            Text("This is how you’ll look here")
                .foregroundStyle(look.color.foreground)
                .padding(bubblePadding)
                .background(look.color.bubble, in: RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Preview, \(look.color.label) \(look.shape.label)")
    }

    private func choices<Choice: Hashable>(
        _ title: LocalizedStringKey, _ options: [Choice], selected: Choice, label: KeyPath<Choice, String>,
        select: @escaping (Choice) -> Void, @ViewBuilder icon: @escaping (Choice) -> some View
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline)
            HStack(spacing: 4) {
                ForEach(options, id: \.self) { option in
                    Button {
                        withAnimation(reduceMotion ? nil : .smooth(duration: 0.2)) { select(option) }
                    } label: {
                        icon(option)
                            .padding(.vertical, 6)
                            .frame(maxWidth: .infinity, minHeight: 56)
                            .background(option == selected ? Color.selectedRow : .clear,
                                        in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .contentShape(Rectangle())
                            #if os(macOS)
                            .contentShape(.focusEffect, RoundedRectangle(cornerRadius: 16, style: .continuous))
                            #endif
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(option[keyPath: label])
                    .accessibilityAddTraits(option == selected ? .isSelected : [])
                }
            }
            .padding(6)
            .background(Color.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.line) }
        }
    }

    private func submit() async {
        defer { saving = false }

        do {
            try await save(look)
            dismiss()
        } catch {
            self.error = (error as? ChatError ?? .unavailable).localizedDescription
        }
    }
}
