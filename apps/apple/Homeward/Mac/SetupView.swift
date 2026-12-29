#if os(macOS)
import SwiftUI

struct SetupView: View {
    private enum Step {
        case move, place, model, address
    }

    private enum Model: Hashable {
        case chatGPT, local
    }

    var current: Connection?
    var cancel: (() -> Void)?
    let connected: (Connection) -> Void
    @State private var step = AppLocation.isTemporary ? Step.move : .place
    @State private var here = true
    @State private var model = Model.chatGPT
    @State private var installedModels: [String]?
    @State private var localModel = ""
    @State private var internet = false
    @State private var working = false
    @State private var error: String?
    @State private var cancelSignIn: (() -> Void)?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            switch step {
            case .move: move
            case .place: place
            case .model: models
            case .address: address
            }
        }
        .frame(width: 520, height: current == nil ? 480 : 400)
        .task(id: working) {
            if working { await setUp() }
        }
        .task(id: step) {
            guard step == .model else { return }
            while !Task.isCancelled {
                if !working { await findModels() }
                try? await Task.sleep(for: .seconds(2))
            }
        }
        .onDisappear { cancelSignIn?() }
    }

    private var move: some View {
        page("Move Homeward to Applications", detail: "Your agents work in the background, so Homeward needs a permanent place.") {
            EmptyView()
        } actions: {
            if let cancel { Button("Cancel", action: cancel).keyboardShortcut(.cancelAction) }
            Spacer()
            Button("Move and Reopen") { working = true }
                .prominentButton()
                .keyboardShortcut(.defaultAction)
        }
    }

    private var place: some View {
        page(current == nil ? "Welcome to Homeward" : "Change Server", detail: "Where should your agents run?") {
            SetupChoice(title: "On this Mac", detail: "Nothing else to install. Agents can use your files and run commands.",
                        selected: here) { here = true } icon: { Image(systemName: "desktopcomputer") }
            SetupChoice(title: "On a server I already have", detail: "Connect with its address and token.",
                        selected: !here) { here = false } icon: { Image(systemName: "network") }
        } actions: {
            if let cancel { Button("Cancel", action: cancel).keyboardShortcut(.cancelAction) }
            Spacer()
            Button("Continue", action: next)
                .prominentButton()
                .keyboardShortcut(.defaultAction)
        }
    }

    private var models: some View {
        page("Choose a Model", detail: "You can change this later for each agent.") {
            SetupChoice(title: "ChatGPT", detail: "The quickest way to start. Uses your ChatGPT plan.",
                        selected: model == .chatGPT) { model = .chatGPT } icon: {
                Image("OpenAI").resizable().frame(width: 60, height: 60)
            }
            SetupChoice(title: "A model on this Mac", detail: localDetail, selected: model == .local) {
                model = .local
            } icon: {
                Image(systemName: "cpu")
            }
            .disabled(localModels.isEmpty)
            if model == .local, localModels.count > 1 {
                Picker("Model", selection: $localModel) {
                    ForEach(localModels, id: \.self) { Text(verbatim: $0) }
                }
                .fixedSize()
            }
            if localModels.isEmpty {
                Link(installedModels == nil ? "Get Ollama" : "Find a Model for Ollama", destination: ollama)
                    .font(.callout)
                    .foregroundStyle(.tint)
            }
            Toggle(isOn: $internet) {
                Text("Let agents search the web")
                Text("Exa receives the searches. You can change this in Settings.").foregroundStyle(Color.quiet)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 4)
        } actions: {
            if cancelSignIn == nil { Button("Back") { step = .place } }
            Spacer()
            if let cancelSignIn {
                Text("Finish signing in with your browser").foregroundStyle(Color.quiet)
                Button("Cancel", action: cancelSignIn)
            } else {
                Button(model == .chatGPT ? "Sign In with ChatGPT" : "Continue") { working = true }
                    .prominentButton()
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    private var address: some View {
        NavigationStack {
            ConnectionView(server: current?.isLocal == false ? current?.server : nil, connected: connected)
                .formStyle(.grouped)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Back") { step = .place }
                    }
                }
        }
    }

    private var localDetail: String {
        guard let installedModels else { return "Private and free. Open Ollama on this Mac to use it." }
        return installedModels.isEmpty ? "Ollama needs a model that can use tools." : "Private and free. Uses Ollama."
    }

    private var localModels: [String] { installedModels ?? [] }

    private var ollama: URL {
        URL(string: installedModels == nil ? "https://ollama.com/download" : "https://ollama.com/search?c=tools")!
    }

    private func page(
        _ title: LocalizedStringKey, detail: LocalizedStringKey,
        @ViewBuilder choices: () -> some View, @ViewBuilder actions: () -> some View
    ) -> some View {
        VStack(spacing: 0) {
            if current == nil {
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable()
                    .frame(width: 84, height: 84)
                    .accessibilityHidden(true)
            }
            Text(title)
                .font(current == nil ? .largeTitle.bold() : .title2.bold())
                .padding(.top, current == nil ? 8 : 24)
            Text(detail).multilineTextAlignment(.center).foregroundStyle(Color.quiet).padding(.top, 4)
            VStack(spacing: 10, content: choices)
                .padding(.top, 20)
                .disabled(working)
            Spacer(minLength: 8)
            if let error {
                Text(error).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center)
                Spacer(minLength: 8)
            }
            HStack {
                if working, cancelSignIn == nil {
                    ProgressView().controlSize(.small)
                    Text(step == .move ? "Moving Homeward…" : "Starting Homeward…").foregroundStyle(Color.quiet)
                    Spacer()
                } else {
                    actions()
                }
            }
            .controlSize(.large)
            .frame(height: 32)
        }
        .padding(.horizontal, 40)
        .padding(.bottom, 24)
    }

    private func next() {
        error = nil
        if !here {
            step = .address
        } else if LocalServer.hasAgents {
            working = true
        } else {
            step = .model
        }
    }

    private func findModels() async {
        installedModels = await LocalModels.installed()
        if !localModels.contains(localModel) { localModel = localModels.first ?? "" }
        if localModels.isEmpty { model = .chatGPT }
    }

    private func setUp() async {
        error = nil
        defer {
            working = false
            cancelSignIn = nil
        }

        do {
            if step == .move { return try await AppLocation.moveToApplications() }

            let connection = try await step == .place ? LocalServer.start() : startWithModel()
            try Task.checkCancellation()
            if step == .place, try await !hasModel(connection) {
                step = .model
                return
            }
            try connection.save()
            connected(connection)
        } catch is CancellationError {
            return
        } catch {
            Log.server.error("Setup failed: \(error.localizedDescription, privacy: .public)")
            self.error = error.localizedDescription
        }
    }

    private func hasModel(_ connection: Connection) async throws -> Bool {
        guard let agent = try await ChatAPI.conversations(connection).first,
              try await ChatAPI(connection: connection, id: agent.id).settings().provider == .openai else { return true }

        let status = try await ChatAPI.openAIProvider(connection).status
        return status == .connected || status == .serverManaged
    }

    private func startWithModel() async throws -> Connection {
        let connection = try await LocalServer.start(model: model == .local ? "ollama/\(localModel)" : nil)
        if model == .chatGPT { try await signIn(connection) }
        if internet { _ = try await ChatAPI.internetAccess(connection, change: true) }
        try await useModel(connection)
        return connection
    }

    private func signIn(_ connection: Connection) async throws {
        guard try await ChatAPI.openAIProvider(connection).status != .connected else { return }

        let signIn = OpenAISignIn()
        let callback = try await signIn.authorize { port in
            try await ChatAPI.openAISignIn(connection, port: port)
        } open: { url in
            cancelSignIn = signIn.cancel
            openURL(url)
        }
        cancelSignIn = nil
        NSApp.activate()
        _ = try await ChatAPI.connectOpenAI(connection, callback: callback)
    }

    private func useModel(_ connection: Connection) async throws {
        for agent in try await ChatAPI.conversations(connection) {
            let api = ChatAPI(connection: connection, id: agent.id)
            let saved = try await api.settings()
            let provider: AgentSettings.Provider = model == .local ? .ollama : .openai
            let choices = saved.models.filter { $0.provider == provider && (model == .chatGPT || $0.model == localModel) }
            guard let first = choices.first, !choices.contains(saved.selection) else { continue }

            var changed = saved
            changed.select(first, saved: saved)
            _ = try await api.settings(change: changed.changes(from: saved))
        }
    }
}

private struct SetupChoice<Icon: View>: View {
    let title: LocalizedStringKey
    let detail: String
    let selected: Bool
    let select: () -> Void
    @ViewBuilder let icon: Icon
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: select) {
            HStack(spacing: 14) {
                icon
                    .font(.system(size: 22))
                    .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.quiet))
                    .frame(width: 34, height: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.headline)
                    Text(detail).font(.subheadline).foregroundStyle(Color.quiet)
                }
                Spacer(minLength: 8)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 18))
                    .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
            }
            .padding(14)
            .background(Color.card, in: shape)
            .overlay { shape.strokeBorder(border, lineWidth: selected ? 2 : 1) }
            .contentShape(shape)
            .opacity(enabled ? 1 : 0.5)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 14) }
    private var border: AnyShapeStyle { selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.separator) }
}
#endif
