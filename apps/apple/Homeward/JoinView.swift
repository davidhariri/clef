import SwiftUI

struct JoinView: View {
    let code: ServerCode
    var current: Connection?
    let joined: (Connection) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var details: InvitationDetails?
    @State private var failure: String?
    @State private var attempt = 0
    @State private var joining = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 0) {
                    crew.padding(.top, 48)
                    if let details {
                        introduction(details)
                    } else if let failure {
                        ContentUnavailableView {
                            Label("Couldn’t open this code", systemImage: "qrcode")
                        } description: {
                            Text(failure)
                        }
                    } else {
                        ProgressView().padding(.top, 48)
                    }
                }
                .padding(.horizontal, 28)
                .frame(maxWidth: 480)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)

            actions
        }
        .pageBackground()
        #if os(macOS)
        .frame(width: 480, height: 600)
        #endif
        .interactiveDismissDisabled(joining)
        .task(id: attempt) { await load() }
        .task(id: joining) {
            if joining { await join() }
        }
    }

    private var crew: some View {
        HStack(alignment: .center, spacing: 10) {
            AgentIcon(look: AgentLook(shape: .suitcase, color: .pink), size: 56)
            AgentIcon(look: AgentLook(), size: 84).padding(.top, 20)
            AgentIcon(look: AgentLook(shape: .mug, color: .yellow), size: 56)
        }
    }

    private func introduction(_ details: InvitationDetails) -> some View {
        let owner = details.owner.flatMap { $0 == Person.unnamed ? nil : $0 }
        let place = owner.map { "\($0)’s Homeward" } ?? "Homeward"

        return VStack(spacing: 0) {
            Text(details.kind == .person ? "Join \(place)" : "Sign In to \(place)")
                .font(.title.bold())
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 20)
            Text(subtitle(details, owner: owner))
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.quiet)
                .padding(.top, 6)

            if details.kind == .person {
                VStack(alignment: .leading, spacing: 20) {
                    point("lock", "Your own agents", "You start with Chief. Other people can’t see your private chats in the app.")
                    point("person.2", "Shared agents", "Group chats with everyone here.")
                    point("eye", "\(owner ?? "Someone else") runs the computer",
                          "Chats are saved there, and whoever runs it can read them, including private ones.")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 32)
            }

            VStack(spacing: 8) {
                Text(verbatim: code.server.absoluteString)
                if let replaced { Text(replaced) }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
            .font(.footnote)
            .foregroundStyle(Color.quiet)
            .multilineTextAlignment(.center)
            .padding(.vertical, 28)
        }
    }

    private var actions: some View {
        VStack(spacing: 6) {
            #if os(iOS)
            WideButton(title: action) { proceed() }.disabled(joining || details == nil && failure == nil)
            Button("Not Now") { dismiss() }
                .font(.headline)
                .foregroundStyle(Color.brand)
                .frame(minHeight: targetSize)
                .disabled(joining)
            #else
            HStack {
                Button("Not Now") { dismiss() }.keyboardShortcut(.cancelAction).disabled(joining)
                Spacer()
                Button(action) { proceed() }
                    .prominentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(joining || details == nil && failure == nil)
            }
            .controlSize(.large)
            #endif
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 16)
        .frame(maxWidth: 480)
    }

    private var action: LocalizedStringKey {
        guard let details else { return "Try Again" }
        if joining { return "Connecting…" }
        return details.kind == .person ? "Join" : "Sign In"
    }

    private var replaced: LocalizedStringKey? {
        guard let current else { return nil }
        if current.isLocal { return "Homeward will use this server instead of this Mac. The agents on this Mac stop, and stay saved." }
        return "Homeward will use this server instead of \(current.server.host() ?? current.server.absoluteString) on this device."
    }

    private func subtitle(_ details: InvitationDetails, owner: String?) -> String {
        switch details.kind {
        case .person: owner.map { "\($0) invited you as \(details.name)." } ?? "You are invited as \(details.name)."
        case .device: details.name == Person.unnamed ? "This \(DeviceIdentity.kind) will use your agents." : "This \(DeviceIdentity.kind) signs in as \(details.name)."
        }
    }

    private func point(_ symbol: String, _ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        HStack(alignment: .top, spacing: 16) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(Color.brand)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(detail).font(.subheadline).foregroundStyle(Color.quiet)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func proceed() {
        if details == nil { attempt += 1 } else { joining = true }
    }

    private func load() async {
        failure = nil
        do {
            details = try await ChatAPI.invitation(code)
        } catch {
            if !Task.isCancelled { failure = message(for: error) }
        }
    }

    private func join() async {
        failure = nil
        defer { joining = false }
        do {
            let connection = try await ChatAPI.join(code, device: DeviceIdentity.name)
            try connection.save()
            dismiss()
            joined(connection)
        } catch {
            if !Task.isCancelled { failure = message(for: error) }
        }
    }

    private func message(for error: Error) -> String {
        if error is PeopleError { return PeopleError.message(for: error) }
        guard Connection.usesTailscale(code.server) else { return PeopleError.message(for: error) }
        return "Can’t reach this server. Install Tailscale on this \(DeviceIdentity.kind), and ask for access to the network that the server is on."
    }
}
