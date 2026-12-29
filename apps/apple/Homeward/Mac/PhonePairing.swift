#if os(macOS)
import CoreImage.CIFilterBuiltins
import SwiftUI

struct PhonePairing: View {
    private enum Step: Equatable {
        case checking, missing, signedOut, ready
        case sharing(approval: URL?)
        case code(URL)
    }

    let connection: Connection
    @Environment(\.dismiss) private var dismiss
    @State private var step = Step.checking
    @State private var starting = false
    @State private var stopping = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            Text("Connect an iPhone or iPad").font(.title2.bold()).padding(.top, 24)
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
        .frame(width: 520, height: 340)
        .background(Color.surface)
        .task { await find() }
        .task(id: starting) {
            if starting { await share() }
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
            Text("Homeward uses Tailscale to give this Mac a private address. Only devices on your Tailscale network can reach it, and they also need your code.")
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
            HStack(spacing: 28) {
                PairingCode(address: address, token: connection.token)
                VStack(alignment: .leading, spacing: 16) {
                    steps([
                        "On your iPhone or iPad, install Tailscale and sign in with the same account.",
                        "Open Homeward and tap Scan QR Code."
                    ])
                    Text("Anyone who scans this code can use your agents. They answer while this Mac is awake.").font(.callout).foregroundStyle(Color.quiet)
                }
            }
        }
    }

    private var actions: some View {
        HStack {
            if case .code = step {
                Button("Stop Sharing") { stopping = true }.disabled(stopping)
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

private struct PairingCode: View {
    private struct Code: Encodable {
        let server: String
        let token: String
    }

    let address: URL
    let token: String

    var body: some View {
        if let image {
            Image(decorative: image, scale: 1)
                .interpolation(.none)
                .resizable()
                .frame(width: 168, height: 168)
                .padding(12)
                .background(.white, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(.separator) }
                .accessibilityElement()
                .accessibilityLabel("QR code to connect an iPhone or iPad")
                .privacySensitive()
        }
    }

    private var image: CGImage? {
        let code = Code(server: address.absoluteString, token: token)
        guard let data = try? JSONEncoder().encode(code) else { return nil }

        let filter = CIFilter.qrCodeGenerator()
        filter.message = data
        return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
    }
}
#endif
