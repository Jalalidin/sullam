// Scans the square Settings → Phone shows on the Mac (it holds the Mac's https address).
@preconcurrency import AVFoundation
import SwiftUI
import UIKit

struct QRScannerView: UIViewRepresentable {
    /// Called with each code read; return true to stop looking.
    var onCode: (String) -> Bool

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.backgroundColor = .black
        context.coordinator.attach(to: view)
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        context.coordinator.onCode = onCode
    }

    static func dismantleUIView(_ view: PreviewView, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    @MainActor
    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        var onCode: (String) -> Bool
        private let session = AVCaptureSession()
        private var done = false
        private var lastTried = ""

        init(onCode: @escaping (String) -> Bool) {
            self.onCode = onCode
        }

        func attach(to view: PreviewView) {
            view.preview.session = session
            view.preview.videoGravity = .resizeAspectFill
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input)
            else { return }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            if output.availableMetadataObjectTypes.contains(.qr) { output.metadataObjectTypes = [.qr] }
            // startRunning blocks until the camera is on: not on the main thread.
            let session = self.session
            DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
        }

        func stop() {
            let session = self.session
            DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
        }

        nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
            let codes = metadataObjects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
            guard let code = codes.first else { return }
            // The delegate queue is the main queue (set above).
            MainActor.assumeIsolated { self.found(code) }
        }

        private func found(_ code: String) {
            // The same wrong code is in front of the camera many times a second: try it once.
            guard !done, code != lastTried else { return }
            lastTried = code
            if onCode(code) {
                done = true
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                stop()
            } else {
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
        }
    }
}
