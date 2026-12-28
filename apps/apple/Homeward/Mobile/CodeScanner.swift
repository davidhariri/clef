#if os(iOS)
import AVFoundation
import SwiftUI
import VisionKit

struct ScanCode: View {
    let read: (String?) -> Void
    @State private var scanning = false

    var body: some View {
        if DataScannerViewController.isSupported {
            Section {
                Button("Scan QR Code", systemImage: "qrcode.viewfinder") {
                    scanning = true
                }
            } footer: {
                Text("In Homeward on your Mac, open Settings → Server, click Connect…, and scan the code. Connect to Tailscale on this device first.")
            }
            .sheet(isPresented: $scanning) {
                NavigationStack {
                    CodeScanner { value in
                        scanning = false
                        read(value)
                    }
                    .navigationTitle("Scan Homeward QR Code")
                    .toolbarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Cancel") { scanning = false }
                        }
                    }
                }
            }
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
#endif
