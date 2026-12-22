import AVFoundation
import SwiftUI
import VisionKit

/// The camera, looking for the QR code desktop Settings, Devices shows.
struct QRScanner: UIViewControllerRepresentable {
    let found: (AppLink) -> Void

    /// False where there is no scanner (the simulator) or the camera was refused.
    static var isOffered: Bool {
        DataScannerViewController.isSupported && [.authorized, .notDetermined].contains(AVCaptureDevice.authorizationStatus(for: .video))
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (AppLink) -> Void

        init(found: @escaping (AppLink) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                guard let link = code.payloadStringValue.flatMap(URL.init(string:)).flatMap(AppLink.init), case .connect = link else { continue }
                scanner.stopScanning()
                return found(link)
            }
        }
    }
}
