import AVFoundation
import SwiftUI
import VisionKit

struct ConnectionView: View {
    var current: Connection?
    var notice: ChatError?
    let connected: (Connection) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var token = ""
    @State private var scannedAddress: String?
    @Bindable private var preferences = Preferences.shared
    @State private var scanning = false
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let current {
                    Section {
                        ColorPicker("Tint color", selection: $preferences.tint.color, supportsOpacity: false)
                    } footer: {
                        Text("Tint color and Nerd Mode sync across your devices with iCloud.")
                    }

                    Section {
                        NavigationLink("Custom instructions") {
                            CustomInstructions(connection: current)
                        }
                    }

                    NotificationSettings(connection: current)
                    WebSettings(connection: current)
                }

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
                    TextField("https://server.example.com", text: $address)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .accessibilityLabel("Server address")
                        .onChange(of: address) {
                            if let scannedAddress, scannedAddress != address {
                                token = ""
                                self.scannedAddress = nil
                            }
                        }
                    SecureField("Access token", text: $token)
                        .privacySensitive()
                } header: {
                    Text("Server")
                } footer: {
                    Text("Only connect to a server you trust. With iCloud Keychain on, Clef shares the last server address and token with new installs. Your other devices keep their connections.")
                }

                Section {
                    Button(checking ? "Connecting…" : "Connect") {
                        Task { await connect() }
                    }
                    .disabled(address.isEmpty || token.isEmpty)
                } footer: {
                    if let error = error ?? notice?.errorDescription {
                        Text(error).foregroundStyle(.red)
                    }
                }

                if current != nil {
                    Section {
                        Toggle("Nerd Mode", isOn: $preferences.nerdMode)
                    } header: {
                        Text("Advanced")
                    } footer: {
                        Text("Show tool calls, results, available thinking blocks, and token and cache usage.")
                    }
                }
            }
            .disabled(checking)
            .navigationTitle(current == nil ? "Connect to Clef" : "Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if current != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }.disabled(checking)
                    }
                }
            }
            .interactiveDismissDisabled(checking)
            .onAppear {
                if address.isEmpty { address = current?.server.absoluteString ?? "" }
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
        scannedAddress = address
        token = connection.token
        error = nil
    }

    private func connect() async {
        checking = true
        error = nil
        defer { checking = false }

        do {
            let connection = try Connection(address: address, token: token)
            _ = try await ChatAPI.conversations(connection)
            try connection.save()
            connected(connection)
            if current != nil { dismiss() }
        } catch {
            self.error = error.localizedDescription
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
