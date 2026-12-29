#if os(macOS)
import SwiftUI

struct PhonePairing: View {
    private enum Step: Equatable {
        case checking, missing, signedOut, ready
        case sharing(approval: URL?)
        case code(URL)
    }

    let server: Server
    let connection: Connection
    var invited: Person?
    @Environment(\.dismiss) private var dismiss
    @State private var source = CodeSource()
    @State private var copied = false
    @State private var step = Step.checking
    @State private var starting = false
    @State private var stopping = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            Text(invited.map { "Invite \($0.name)" } ?? "Add a Device").font(.title2.bold()).padding(.top, 24)
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let error {
                Text(error).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center).padding(.bottom, 12)
            }
            actions
                .controlSize(.large)
                .frame(height: 32)
        }
        .padding(.horizontal, 40)
        .padding(.bottom, 24)
        .frame(width: 540, height: 380)
        .background(Color.surface)
        .task { await find() }
        .task(id: starting) {
            if starting { await share() }
        }
        .task(id: address) {
            if let address { await source.follow(server, connection: connection, address: address, invited: invited) }
        }
        .task(id: stopping) {
            if stopping { await stopSharing() }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .checking:
            ProgressView()
        case .missing:
            steps([
                "Install Tailscale on this Mac and on your iPhone or iPad. It connects them privately, wherever you are.",
                "Sign in to both with the same account. The free plan is enough."
            ])
        case .signedOut:
            steps(["Open Tailscale on this Mac.", "Sign in, and check that it’s connected."])
        case .ready:
            Text("Homeward uses Tailscale to give this Mac a private address. Only devices on your Tailscale network can reach it, and they also need a code.")
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.quiet)
        case .sharing(let approval):
            if approval == nil {
                ProgressView("Getting a private address…")
            } else {
                Text("Tailscale needs your approval to give this Mac a secure address. Approve it in your browser, then come back.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Color.quiet)
            }
        case .code(let address):
            if let code = source.code {
                HStack(spacing: 28) {
                    CodePicture(code: code, label: invited.map { "QR code to invite \($0.name)" } ?? "QR code to add a device")
                        .frame(width: 192, height: 192)
                    VStack(alignment: .leading, spacing: 16) {
                        if let invited { invitation(invited, address) } else { ownDevice(address) }
                    }
                }
            } else if let failure = source.failure {
                Text(failure).multilineTextAlignment(.center).foregroundStyle(Color.quiet)
            } else {
                ProgressView()
            }
        }
    }

    @ViewBuilder
    private func invitation(_ person: Person, _ address: URL) -> some View {
        steps(["Open Homeward on \(person.name)’s iPhone, iPad or Mac.", "Tap **Scan QR Code**, or open the link you send."])
        note("Works once, until \(source.lastDay). Whoever opens it joins as \(person.name), so send it only to them. Any earlier code stops working.")
        if Connection.usesTailscale(address) { note(TailscaleNote.text(for: person)) }
    }

    @ViewBuilder
    private func ownDevice(_ address: URL) -> some View {
        steps(Connection.usesTailscale(address)
              ? ["On your new device, install Tailscale and sign in with the same account.", "Open Homeward and tap **Scan QR Code**."]
              : ["Open Homeward on your new device.", "Tap **Scan QR Code**."])
        note("It works once, for ten minutes, and signs in as you.")
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).font(.callout).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
    }

    private var address: URL? {
        if case .code(let address) = step { address } else { nil }
    }

    private var actions: some View {
        HStack {
            if case .code = step {
                if invited == nil, connection.isLocal { Button("Stop Sharing") { stopping = true }.disabled(stopping) }
                if let link = source.code?.link {
                    Button(copied ? "Copied" : "Copy Link") {
                        Clipboard.copy(link.absoluteString)
                        copied = true
                    }
                }
                Spacer()
                Button("Done") { dismiss() }.prominentButton().keyboardShortcut(.defaultAction)
            } else {
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                forward.prominentButton().keyboardShortcut(.defaultAction)
            }
        }
    }

    @ViewBuilder
    private var forward: some View {
        switch step {
        case .missing: Link("Get Tailscale", destination: Tailscale.download)
        case .ready: Button("Continue") { starting = true }
        case .sharing(let approval?): Link("Open Tailscale", destination: approval)
        default: EmptyView()
        }
    }

    private func steps(_ items: [LocalizedStringKey]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(items.indices, id: \.self) { index in
                Label {
                    Text(items[index]).fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "\(index + 1).circle.fill").foregroundStyle(.tint)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func find() async {
        guard connection.isLocal else {
            step = .code(connection.server)
            return
        }
        while !Task.isCancelled {
            switch await Tailscale.state() {
            case .missing: step = .missing
            case .signedOut: step = .signedOut
            case .connected:
                step = await Tailscale.address(for: connection.server).map(Step.code) ?? .ready
                return
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func share() async {
        error = nil
        step = .sharing(approval: nil)
        defer { starting = false }

        do {
            step = try await .code(Tailscale.share(connection.server) { step = .sharing(approval: $0) })
        } catch {
            guard !Task.isCancelled else { return }
            step = .ready
            self.error = error.localizedDescription
        }
    }

    private func stopSharing() async {
        error = nil
        defer { stopping = false }
        guard case .code(let address) = step else { return }

        do {
            try await Tailscale.stopSharing(address)
            dismiss()
        } catch {
            self.error = "Tailscale couldn’t stop sharing Homeward. Try again."
        }
    }
}
#endif
