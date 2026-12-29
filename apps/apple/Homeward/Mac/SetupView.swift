#if os(macOS)
import SwiftUI

struct SetupView: View {
    private enum Step {
        case move, place, model, download, address
    }

    private enum Model: Hashable {
        case chatGPT, mac, ollama
    }

    var current: Connection?
    var cancel: (() -> Void)?
    let connected: (Connection) -> Void
    @State private var step = AppLocation.isTemporary ? Step.move : .place
    @State private var here = true
    @State private var model: Model?
    @State private var offered: LocalModelList?
    @State private var ollamaModels: [String] = []
    @State private var ollamaModel = ""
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
            case .download: download
            case .address: address
            }
        }
        .frame(width: 520, height: (current == nil ? 480 : 400) + (step == .model && !ollamaModels.isEmpty ? 74 : 0))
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
            if let best = offered?.recommended {
                macChoice(best)
                chatGPTChoice
            } else {
                chatGPTChoice
                if let smallest { macChoice(smallest).disabled(true) }
            }
            if !ollamaModels.isEmpty { ollamaChoice }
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
                Button(confirmation) { working = true }
                    .prominentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(model == nil)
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

    private var download: some View {
        page("Downloading \(chosen?.name ?? "Model")", detail: "You can keep using your Mac. Leave this window open.") {
            if let chosen {
                ProgressView(value: chosen.progress) {
                    EmptyView()
                } currentValueLabel: {
                    Text(chosen.progressText).monospacedDigit()
                }
                .padding(.top, 24)
            }
        } actions: {
            Spacer()
            Button("Cancel") { step = .model }.keyboardShortcut(.cancelAction)
        }
    }

    private var chatGPTChoice: some View {
        SetupChoice(title: "ChatGPT", detail: "Uses your ChatGPT plan.", recommended: offered != nil && offered?.recommended == nil,
                    selected: model == .chatGPT) { model = .chatGPT } icon: {
            Image("OpenAI").resizable().frame(width: 60, height: 60)
        }
    }

    private func macChoice(_ offer: LocalModel) -> some View {
        SetupChoice(title: "\(offer.name) on this Mac", detail: detail(offer), recommended: offer.recommended,
                    selected: model == .mac) { model = .mac } icon: { Image(systemName: "cpu") }
    }

    @ViewBuilder
    private var ollamaChoice: some View {
        SetupChoice(title: "A model in Ollama", detail: "Private and free. Uses Ollama on this Mac.",
                    selected: model == .ollama) { model = .ollama } icon: { Image(systemName: "shippingbox") }
        if model == .ollama, ollamaModels.count > 1 {
            Picker("Model", selection: $ollamaModel) {
                ForEach(ollamaModels, id: \.self) { Text(verbatim: $0) }
            }
            .fixedSize()
        }
    }

    private var smallest: LocalModel? { offered?.models.min { $0.minimumMemory < $1.minimumMemory } }

    private var chosen: LocalModel? { offered?.recommended }

    private var confirmation: LocalizedStringKey {
        switch model {
        case .chatGPT: "Sign In with ChatGPT"
        case .mac: chosen?.state == .installed ? "Continue" : "Download"
        case .ollama, nil: "Continue"
        }
    }

    private func detail(_ offer: LocalModel) -> String {
        guard offer.fits else {
            return "Needs \(offer.neededMemory) of memory. This Mac has \(offered?.memorySize ?? "less")."
        }
        return offer.state == .installed
            ? "Private and free. Already downloaded." : "Private and free. Downloads \(offer.downloadSize)."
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
                .disabled(working && step != .download)
            Spacer(minLength: 8)
            if let error {
                Text(error).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center)
                Spacer(minLength: 8)
            }
            HStack {
                if working, cancelSignIn == nil, step != .download {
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
        ollamaModels = await OllamaModels.installed() ?? []
        if !ollamaModels.contains(ollamaModel) { ollamaModel = ollamaModels.first ?? "" }
        if ollamaModels.isEmpty, model == .ollama { model = nil }
        if offered == nil {
            do {
                offered = try await ChatAPI.localModels(LocalServer.start())
            } catch is CancellationError {
                return
            } catch {
                self.error = error.localizedDescription
            }
        }
        if model == nil { model = offered?.recommended == nil ? .chatGPT : .mac }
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
            if step == .download { step = .model }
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
        let connection = try await LocalServer.start(model: model == .ollama ? "ollama/\(ollamaModel)" : nil)
        switch model {
        case .chatGPT: try await signIn(connection)
        case .mac: try await install(connection)
        case .ollama, nil: break
        }
        if internet { _ = try await ChatAPI.internetAccess(connection, change: true) }
        try await useModel(connection)
        return connection
    }

    private func install(_ connection: Connection) async throws {
        guard let id = chosen?.id, chosen?.state != .installed else { return }

        try await ChatAPI.installLocalModel(connection, id: id)
        step = .download
        while step == .download {
            offered = try await ChatAPI.localModels(connection)
            switch chosen?.state {
            case .installed: return
            case .failed: throw LocalServerError.download(chosen?.message)
            default: try await Task.sleep(for: .seconds(1))
            }
        }
        try await ChatAPI.removeLocalModel(connection, id: id)
        offered = try await ChatAPI.localModels(connection)
        throw CancellationError()
    }

    private func isChosen(_ choice: AgentSettings.Model) -> Bool {
        switch model {
        case .mac: choice.provider == .local && choice.model == chosen?.id
        case .ollama: choice.provider == .ollama && choice.model == ollamaModel
        case .chatGPT, nil: choice.provider == .openai
        }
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
            let choices = saved.models.filter(isChosen)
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
    var recommended = false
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
                    HStack(spacing: 8) {
                        Text(title).font(.headline)
                        if recommended { Text("Recommended").font(.caption.weight(.semibold)).foregroundStyle(.tint) }
                    }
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
