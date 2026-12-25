import AVFoundation
import SwiftUI
import VisionKit

struct ConnectionView: View {
    var server: URL?
    let connected: (Connection) -> Void
    @State private var address = ""
    @State private var token = ""
    @State private var scanning = false
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        Form {
            if DataScannerViewController.isSupported {
                Section {
                    Button("Scan QR Code", systemImage: "qrcode.viewfinder") {
                        scanning = true
                    }
                } footer: {
                    Text("Scan the code on your server computer to fill in both fields. If you use Tailscale, connect to it first.")
                }
            }

            Section {
                TextField("https://server.example.com", text: serverAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .accessibilityLabel("Server address")
                SecureField("Access token", text: $token)
                    .privacySensitive()
                    .accessibilityLabel("Access token")
                    .onChange(of: token) { error = nil }
            } header: {
                Text("Server")
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    if server != nil {
                        Text("Enter a token for this address. Clef checks the connection before replacing your saved details.")
                    }
                    Text("Only connect to a server you trust. With iCloud Keychain on, Clef shares the last server address and token with new installs. Your other devices keep their connections.")
                }
            }

            Section {
                Button(checking ? "Connecting…" : "Connect") { checking = true }
                    .disabled(address.isEmpty || token.isEmpty)
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
        }
        .disabled(checking)
        .navigationTitle(server == nil ? "Connect to Clef" : "Change Server or Token")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if address.isEmpty { address = server?.absoluteString ?? "" }
        }
        .task(id: checking) {
            if checking { await connect() }
        }
        .sheet(isPresented: $scanning) {
            NavigationStack {
                CodeScanner { value in
                    scanning = false
                    readCode(value)
                }
                .navigationTitle("Scan Clef QR Code")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { scanning = false }
                    }
                }
            }
        }
    }

    private var serverAddress: Binding<String> {
        Binding { address } set: { value in
            guard value != address else { return }
            token = ""
            error = nil
            address = value
        }
    }

    private func readCode(_ value: String?) {
        guard let value else {
            error = "Check camera access in Settings or enter your server details manually."
            return
        }

        struct Code: Decodable {
            let server: String
            let token: String
        }

        guard let code = try? JSONDecoder().decode(Code.self, from: Data(value.utf8)),
              let connection = try? Connection(address: code.server, token: code.token) else {
            error = "This isn’t a Clef connection code."
            return
        }

        address = connection.server.absoluteString
        token = connection.token
        error = nil
    }

    private func connect() async {
        error = nil
        defer { checking = false }

        do {
            let connection = try Connection(address: address, token: token)
            _ = try await ChatAPI.conversations(connection)
            try Task.checkCancellation()
            try connection.save()
            connected(connection)
        } catch {
            if !Task.isCancelled { self.error = (error as? ChatError ?? .unavailable).errorDescription }
        }
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let finish: (String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        let coordinator = context.coordinator
        Task { @MainActor in
            guard await AVCaptureDevice.requestAccess(for: .video),
                  DataScannerViewController.isAvailable else {
                coordinator.complete(nil)
                return
            }

            do { try scanner.startScanning() }
            catch { coordinator.complete(nil) }
        }

        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        coordinator.finish = nil
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var finish: ((String?) -> Void)?

        init(finish: @escaping (String?) -> Void) {
            self.finish = finish
        }

        func complete(_ value: String?) {
            finish?(value)
            finish = nil
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController,
            didAdd addedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            for case .barcode(let code) in addedItems {
                if let value = code.payloadStringValue {
                    complete(value)
                    return
                }
            }
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            complete(nil)
        }
    }
}
