import SwiftUI

struct LocalModelSection: View {
    private enum Action: Equatable {
        case install(String), remove(String)
    }

    let connection: Connection
    let list: LocalModelList
    let refresh: () async -> Void
    @State private var action: Action?
    @State private var removing: LocalModel?
    @State private var message: String?

    var body: some View {
        Section {
            ForEach(list.models) { row($0) }
        } header: {
            Text("Models on the Mac")
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                if let message { Text(message).foregroundStyle(.red) }
                if list.recommended == nil {
                    Text("This server’s Mac has \(list.memorySize) of memory, which is too little for these models. Connect ChatGPT instead.")
                } else {
                    Text("These models run on this server’s Mac. Homeward sends nothing to a model provider.")
                }
            }
        }
        .disabled(action != nil)
        .alert("Remove \(removing?.name ?? "")?", isPresented: isRemoving, presenting: removing) { model in
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) { action = .remove(model.id) }
        } message: { model in
            Text("Agents using \(model.name) will need a new model.")
        }
        .task(id: action) {
            if let action { await perform(action) }
        }
    }

    private var isRemoving: Binding<Bool> {
        Binding { removing != nil } set: { if !$0 { removing = nil } }
    }

    private func row(_ model: LocalModel) -> some View {
        ProviderRow(name: model.name, detail: detail(model), failure: model.message, working: isChanging(model)) {
            switch model.state {
            case .installing:
                Button("Cancel") { action = .remove(model.id) }
                    .accessibilityLabel("Cancel \(model.name) download")
            case .installed:
                ProviderMenu(name: model.name) {
                    Button("Remove…", role: .destructive) { removing = model }
                }
            case .available, .failed:
                Button("Download") { action = .install(model.id) }
                    .disabled(!model.fits)
                    .accessibilityLabel("Download \(model.name)")
            }
        }
    }

    private func detail(_ model: LocalModel) -> Text {
        switch model.state {
        case .installing: Text(verbatim: model.progressText)
        case .installed: Text("Downloaded")
        case .available, .failed: Text("\(model.downloadSize) download, needs \(model.neededMemory) of memory")
        }
    }

    private func isChanging(_ model: LocalModel) -> Bool {
        action == .install(model.id) || action == .remove(model.id)
    }

    private func perform(_ action: Action) async {
        message = nil
        defer { self.action = nil }

        do {
            switch action {
            case .install(let id): try await ChatAPI.installLocalModel(connection, id: id)
            case .remove(let id): try await ChatAPI.removeLocalModel(connection, id: id)
            }
        } catch {
            guard !Task.isCancelled else { return }
            message = (error as? ChatError ?? .unavailable).localizedDescription
        }
        await refresh()
    }
}
