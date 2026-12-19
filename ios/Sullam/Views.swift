// The app's own screens: the Mac's page, "Can't reach your Mac" over it, and connecting to a Mac.
// They are dark like the page's frame (#191919), in English and Arabic, right to left in Arabic.
import AVFoundation
import SwiftUI
import UIKit
import WebKit

extension Color {
    static let sullamPaper = Color(red: 25 / 255, green: 25 / 255, blue: 25 / 255)
}

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ZStack {
            Color.sullamPaper.ignoresSafeArea()
            if model.mac != nil {
                WebViewHost(controller: model.web).ignoresSafeArea()
                if model.unreachable {
                    UnreachableView().transition(.opacity)
                } else if !model.loaded {
                    LoadingView().transition(.opacity)
                }
            }
            if model.connecting || model.mac == nil {
                ConnectView().transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: model.unreachable)
        .animation(.easeOut(duration: 0.2), value: model.loaded)
        .animation(.easeOut(duration: 0.2), value: model.connecting)
    }
}

struct WebViewHost: UIViewRepresentable {
    let controller: WebController

    func makeUIView(context: Context) -> WKWebView { controller.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// The ladder on its black tile, drawn like the app icon (scripts/gen-appicon.mts): two grey rails and
/// four rungs that fade from white.
struct SullamMark: View {
    var size: CGFloat = 64

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
            .fill(Color.black)
            .frame(width: size, height: size)
            .overlay {
                ZStack {
                    ForEach([-1.0, 1.0], id: \.self) { side in
                        Capsule()
                            .fill(Color.white.opacity(0.32))
                            .frame(width: size * 0.048, height: size * 0.72)
                            .offset(x: side * size * 0.233, y: -size * 0.025)
                    }
                    ForEach(0..<4, id: \.self) { i in
                        Capsule()
                            .fill(Color.white.opacity([1, 0.86, 0.71, 0.55][i]))
                            .frame(width: size * 0.44, height: size * 0.065)
                            .offset(y: size * (Double(i) * 0.15 - 0.257))
                    }
                }
            }
            .overlay(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 1))
            .accessibilityHidden(true)
    }
}

// MARK: - Connecting to your Mac

/// While the page loads: the mark, and after a moment the words, so a quick load shows no flash of text.
struct LoadingView: View {
    @State private var slow = false

    var body: some View {
        VStack(spacing: 22) {
            SullamMark()
            HStack(spacing: 10) {
                ProgressView().tint(Color.white)
                Text("Connecting to your Mac…").foregroundStyle(.secondary)
            }
            .opacity(slow ? 1 : 0)
            .accessibilityHidden(!slow)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.sullamPaper.ignoresSafeArea())
        .foregroundStyle(Color.white)
        .environment(\.colorScheme, .dark)
        .task {
            try? await Task.sleep(for: .milliseconds(600))
            withAnimation(.easeOut(duration: 0.2)) { slow = true }
        }
    }
}

// MARK: - Can't reach your Mac

struct UnreachableView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: 22) {
            Spacer()
            SullamMark()
            Text("Can't reach your Mac")
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
            VStack(alignment: .leading, spacing: 12) {
                Text("Sullam runs on your Mac. One of these is usually why:")
                    .foregroundStyle(.secondary)
                reason("Tailscale is off on this phone")
                reason("Your Mac is asleep or switched off")
                reason("Sullam is closed on your Mac")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                model.retry()
            } label: {
                HStack(spacing: 10) {
                    if model.retrying {
                        ProgressView().tint(Color.black)
                        Text("Trying…")
                    } else {
                        Text("Try again")
                    }
                }
                .font(.body.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
            }
            .buttonStyle(.plain)
            .disabled(model.retrying)
            .foregroundStyle(Color.black)
            .background(Capsule().fill(Color.white))
            Spacer()
            Button("Connect to another Mac") { model.changeMac() }
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 16)
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.sullamPaper.ignoresSafeArea())
        .foregroundStyle(Color.white)
        .environment(\.colorScheme, .dark)
    }

    private func reason(_ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Circle().fill(Color.white.opacity(0.5)).frame(width: 5, height: 5)
            Text(text)
        }
    }
}

// MARK: - Connect to your Mac

struct ConnectView: View {
    @EnvironmentObject private var model: AppModel
    @State private var typing = false
    @State private var address = ""
    @State private var problem: LocalizedStringKey?
    @State private var camera: Camera = .checking

    enum Camera { case checking, ready, denied, missing }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                SullamMark()
                    .padding(.top, 36)
                Text("Connect to your Mac")
                    .font(.title2.weight(.semibold))
                Text("On your Mac, open Sullam, then Settings, then Phone. Point the camera at the square there.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)

                if typing || camera == .denied || camera == .missing {
                    addressForm
                } else if camera == .ready {
                    QRScannerView { code in accept(code) }
                        .aspectRatio(1, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(Color.white.opacity(0.15), lineWidth: 1))
                } else {
                    ProgressView().frame(height: 120)
                }

                if let problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(Color(red: 1, green: 0.45, blue: 0.42))
                        .multilineTextAlignment(.center)
                }

                if camera == .ready {
                    Button(typing ? LocalizedStringKey("Scan the square instead") : LocalizedStringKey("Type the address instead")) {
                        typing.toggle()
                        problem = nil
                    }
                    .font(.callout.weight(.medium))
                }

                if model.mac != nil {
                    Button("Cancel") { model.cancelConnect() }
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }

                Text("Sullam stays on your Mac. This phone reaches it privately through Tailscale.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.top, 8)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
            .frame(maxWidth: 460)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.sullamPaper.ignoresSafeArea())
        .foregroundStyle(Color.white)
        .environment(\.colorScheme, .dark)
        .task { await checkCamera() }
    }

    private var addressForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            if camera == .denied {
                Text("Sullam can't use the camera. Allow it in Settings, or type the address.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .font(.footnote.weight(.medium))
            }
            Text("Address of your Mac")
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
            TextField(text: $address, prompt: Text(verbatim: "https://my-mac.tail1234.ts.net")) {
                Text("Address of your Mac")
            }
            .keyboardType(.URL)
            .textContentType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.go)
            .environment(\.layoutDirection, .leftToRight)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.08)))
            .onSubmit { _ = accept(address) }
            Button {
                _ = accept(address)
            } label: {
                Text("Connect")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.black)
            .background(Capsule().fill(Color.white))
            .disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
            .opacity(address.trimmingCharacters(in: .whitespaces).isEmpty ? 0.5 : 1)
        }
    }

    /// True when the text was a usable address (the scanner then stops looking).
    @discardableResult
    private func accept(_ raw: String) -> Bool {
        guard let origin = MacAddress.origin(from: raw) else {
            problem = "That is not an address Sullam can use. It starts with https://"
            return false
        }
        problem = nil
        model.connect(to: origin)
        return true
    }

    private func checkCamera() async {
        guard AVCaptureDevice.default(for: .video) != nil else {
            camera = .missing
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: camera = .ready
        case .notDetermined: camera = await AVCaptureDevice.requestAccess(for: .video) ? .ready : .denied
        default: camera = .denied
        }
    }
}
