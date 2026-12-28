import AuthenticationServices
import SwiftUI

struct ConnectionSettings: View {
    let server: Server
    let connection: Connection
    @State private var adding = false
    @State private var failure: String?
    #if os(macOS)
    @State private var selected: AgentConnection?
    #endif

    var body: some View {
        SettingsForm {
            if let services = server.connections {
                if !services.isEmpty { list(services) }
                addConnection(first: services.isEmpty)
            } else if let failure {
                Section {
                    Button("Try Again") { Task { await load() } }
                } footer: {
                    Text(failure)
                }
            } else {
                ProgressView("Loading connections")
            }
        }
        .navigationTitle("Connections")
        .toolbarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $adding) { NewConnection(server: server, connection: connection) }
        #if os(macOS)
        .sheet(item: $selected) { service in
            NavigationStack {
                ConnectionDetails(server: server, connection: connection, service: service)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Done") { selected = nil } }
                    }
            }
            .sheetSize(height: 380)
        }
        #endif
    }

    private func list(_ services: [AgentConnection]) -> some View {
        Section {
            ForEach(services) { service in
                #if os(macOS)
                HStack {
                    ConnectionLabel(service: service, connection: connection)
                    Spacer()
                    status(service)
                    Button("Edit…") { selected = service }.accessibilityLabel("Edit \(service.name)")
                }
                #else
                NavigationLink {
                    ConnectionDetails(server: server, connection: connection, service: service)
                } label: {
                    LabeledContent {
                        status(service)
                    } label: {
                        ConnectionLabel(service: service, connection: connection)
                    }
                }
                #endif
            }
        } footer: {
            Text("All your agents share these. They can add, change and remove them. They always check with you before buying anything.")
        }
    }

    private func status(_ service: AgentConnection) -> some View {
        Text(service.summary)
            .foregroundStyle(service.status == .signIn ? AnyShapeStyle(Color.brand) : AnyShapeStyle(Color.quiet))
    }

    private func addConnection(first: Bool) -> some View {
        Section {
            Button("Add Connection") { adding = true }
        } footer: {
            if first {
                Text("Connections let your agents use other services, such as your tasks or your calendar. You can also just ask an agent to connect one.")
            }
        }
    }

    private func load() async {
        failure = nil
        do {
            try await server.loadConnections()
        } catch {
            if !Task.isCancelled { failure = ConnectionError.message(for: error) }
        }
    }
}

struct ConnectionsSheet: View {
    let server: Server
    let connection: Connection
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ConnectionSettings(server: server, connection: connection)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
        .sheetSize()
    }
}

private struct ConnectionLabel: View {
    let service: AgentConnection
    let connection: Connection
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 30

    var body: some View {
        HStack(spacing: 12) {
            SiteIcon(host: service.site, name: service.name, size: size, corner: size * 0.25,
                     source: .connection(connection, service.id))
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: service.name)
                Text(verbatim: service.origin)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
            }
            .lineLimit(1)
        }
        .alignmentGuide(.listRowSeparatorLeading) { [size] _ in size + 12 }
    }
}

private struct ConnectionDetails: View {
    private enum Action { case rename, signIn, signOut, remove }

    let server: Server
    let connection: Connection
    let service: AgentConnection
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var browser
    @State private var name = ""
    @State private var action: Action?
    @State private var confirmRemove = false
    @State private var failure: String?

    var body: some View {
        let current = server.connections?.first { $0.id == service.id } ?? service

        SettingsForm {
            Section {
                LabeledContent("Name") {
                    TextField("Name", text: $name)
                        .labelsHidden()
                        .multilineTextAlignment(.trailing)
                        .submitLabel(.done)
                        .onSubmit { rename(current) }
                }
                LabeledContent("Address") {
                    Text(verbatim: current.url.absoluteString).textSelection(.enabled)
                }
                LabeledContent("Status", value: current.status == .signIn ? "Needs sign-in" : current.summary)
            } footer: {
                Text(verbatim: current.origin + ". All your agents can use it.")
            }

            if current.canSignIn {
                let signedIn = current.signedIn && current.status == .ready

                Section {
                    if signedIn {
                        Button("Sign Out") { perform(.signOut) }
                    } else {
                        Button("Sign In") { perform(.signIn) }
                    }
                } footer: {
                    Text(signedIn
                         ? "Your agents can act in this account. Your server keeps the sign-in encrypted."
                         : "Sign in so your agents can use your account. Homeward never sees your password.")
                }
            }

            Section {
                Button("Remove Connection", role: .destructive) { confirmRemove = true }
                    .destructiveText()
            }
        }
        .disabled(action != nil)
        .navigationTitle(current.name)
        .toolbarTitleDisplayMode(.inline)
        .toolbar {
            if edited(current) {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { rename(current) }.disabled(action != nil)
                }
            }
        }
        .onAppear { name = current.name }
        .alert("Remove \(current.name)?", isPresented: $confirmRemove) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) { perform(.remove) }
        } message: {
            Text("None of your agents will be able to use it.")
        }
        .alert("Couldn’t Change \(current.name)", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private func edited(_ current: AgentConnection) -> Bool {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !name.isEmpty && name != current.name
    }

    private func rename(_ current: AgentConnection) {
        if edited(current) { perform(.rename) } else { name = current.name }
    }

    private func perform(_ next: Action) {
        guard action == nil else { return }
        action = next
        Task {
            defer { action = nil }
            do {
                try await run(next)
                await server.refreshConnections()
                if next == .remove { dismiss() }
            } catch is CancellationError {
            } catch {
                failure = ConnectionError.message(for: error)
                await server.refreshConnections()
            }
        }
    }

    private func run(_ action: Action) async throws {
        switch action {
        case .rename: try await ChatAPI.changeConnection(connection, .rename(service.id, name))
        case .signOut: try await ChatAPI.changeConnection(connection, .signOut(service.id))
        case .remove: try await ChatAPI.changeConnection(connection, .remove(service.id))
        case .signIn: try await ConnectionSignIn(server: server, connection: connection, browser: browser).signIn(service)
        }
    }
}

private struct NewConnection: View {
    private enum Field { case name, address }

    let server: Server
    let connection: Connection
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var browser
    @FocusState private var focus: Field?
    @State private var name = ""
    @State private var address = ""
    @State private var adding: Task<Void, Never>?
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            SettingsForm {
                Section {
                    TextField("Name", text: $name)
                        .focused($focus, equals: .name)
                        .submitLabel(.next)
                        .onSubmit { focus = .address }
                    TextField("Address", text: $address, prompt: Text(verbatim: "https://mcp.example.com"))
                        .focused($focus, equals: .address)
                        .submitLabel(.done)
                        .onSubmit(add)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                } footer: {
                    Text("Use the address of a service’s MCP server. If you don’t know it, ask an agent to connect the service for you.")
                }
            }
            .disabled(adding != nil)
            .navigationTitle("New Connection")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        adding?.cancel()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(adding == nil ? "Add" : "Adding…", action: add).disabled(offer == nil || adding != nil)
                }
            }
            .alert("Couldn’t Add Connection", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
            .onAppear { focus = .name }
        }
        .sheetSize(height: 260)
        .interactiveDismissDisabled(adding != nil)
    }

    private var offer: ConnectionOffer? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let url = URL(string: text.contains("://") ? text : "https://" + text),
              let host = url.host(), !host.isEmpty else { return nil }
        return ConnectionOffer(name: name, url: url, site: host)
    }

    private func add() {
        guard let offer, adding == nil else { return }
        adding = Task {
            defer { adding = nil }
            do {
                try await ConnectionSignIn(server: server, connection: connection, browser: browser).connect(offer)
                dismiss()
            } catch is CancellationError {
                dismiss()
            } catch {
                if !Task.isCancelled { failure = ConnectionError.message(for: error) }
            }
        }
    }
}
