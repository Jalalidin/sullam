// What was shared, read from the other app and kept in this extension's own temporary folder until Send.
import Foundation
import UIKit
import UniformTypeIdentifiers

struct StagedFile: Sendable {
    let url: URL
    /// The name the person sees.
    let name: String
    /// Its MIME type.
    let type: String
    let isImage: Bool
    let size: Int
}

@MainActor
final class ShareModel: ObservableObject {
    @Published private(set) var loading = true
    @Published private(set) var files: [StagedFile] = []
    @Published private(set) var link: String?
    @Published private(set) var text: String?
    @Published var note = ""
    @Published private(set) var failed = false

    var finish: () -> Void = {}
    var cancel: () -> Void = {}
    var openApp: (URL) -> Bool = { _ in false }

    private let staging = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)

    var photos: Int { files.filter(\.isImage).count }
    var others: Int { files.count - photos }
    var tooBig: Bool { files.reduce(0) { $0 + $1.size } > ShareManifest.maxBytes }
    /// Photos and files travel through the App Group; without one only the text and the link reach the app.
    var filesNeedGroup: Bool { !files.isEmpty && !SharedStore.hasGroup }
    var empty: Bool {
        files.isEmpty && link == nil && text == nil && note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    var canSend: Bool { !loading && !empty && !(tooBig && SharedStore.hasGroup) }

    func load(_ providers: [NSItemProvider]) {
        let staging = self.staging
        try? FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        Task {
            for provider in providers.prefix(21) {
                await take(provider, into: staging)
            }
            loading = false
        }
    }

    private func take(_ provider: NSItemProvider, into staging: URL) async {
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            if let file = await ShareFiles.copy(provider, as: .image, into: staging) {
                files.append(file)
            } else if let file = await ShareFiles.jpeg(provider, into: staging) {
                files.append(file)
            }
            return
        }
        let isFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if let url = await ShareFiles.url(provider), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                if link == nil { link = url.absoluteString }
                return
            }
        }
        if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            if let words = await ShareFiles.text(provider)?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty {
                text = [text, words].compactMap { $0 }.joined(separator: "\n\n")
                return
            }
        }
        // Anything else is a file: a PDF, a document, a recording.
        let type = provider.registeredContentTypes.first { $0.conforms(to: .data) } ?? .data
        if let file = await ShareFiles.copy(provider, as: type, into: staging) {
            files.append(file)
        }
    }

    func send() {
        let words = [note.trimmingCharacters(in: .whitespacesAndNewlines), text ?? ""].filter { !$0.isEmpty }.joined(separator: "\n\n")
        if let inbox = SharedStore.inbox {
            let folder = inbox.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                var entries: [ShareManifest.File] = []
                for (i, file) in files.enumerated() {
                    let stored = "\(i)-\(file.url.lastPathComponent)"
                    let target = folder.appendingPathComponent(stored)
                    do { try FileManager.default.moveItem(at: file.url, to: target) } catch { try FileManager.default.copyItem(at: file.url, to: target) }
                    entries.append(ShareManifest.File(name: file.name, type: file.type, file: stored))
                }
                let manifest = ShareManifest(text: words.isEmpty ? nil : words, url: link, files: entries, created: Date().timeIntervalSince1970)
                // Written last: the app skips a folder that has no manifest yet.
                try JSONEncoder().encode(manifest).write(to: folder.appendingPathComponent(ShareManifest.fileName), options: .atomic)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                failed = true
                return
            }
            if let url = URL(string: "sullam://shared") { _ = openApp(url) }
        } else if let url = Self.fallbackURL(text: words, link: link) {
            _ = openApp(url)
        }
        cleanUp()
        finish()
    }

    func dismiss() {
        cleanUp()
        cancel()
    }

    private func cleanUp() {
        try? FileManager.default.removeItem(at: staging)
    }

    /// Without an App Group: sullam://shared?text=…&url=…, kept under about 8 KB.
    private static func fallbackURL(text: String, link: String?) -> URL? {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=+?#")
        var items: [URLQueryItem] = []
        // Arabic takes six characters a letter once encoded: trim until the encoded words fit.
        var trimmed = String(text.prefix(7000))
        while let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: allowed), encoded.count > 7000 {
            trimmed = String(trimmed.dropLast(max(1, trimmed.count / 8)))
        }
        if !trimmed.isEmpty { items.append(URLQueryItem(name: "text", value: trimmed.addingPercentEncoding(withAllowedCharacters: allowed))) }
        if let link, let encoded = link.addingPercentEncoding(withAllowedCharacters: allowed) { items.append(URLQueryItem(name: "url", value: encoded)) }
        var parts = URLComponents()
        parts.scheme = "sullam"
        parts.host = "shared"
        parts.percentEncodedQueryItems = items
        return parts.url
    }
}

/// Reading items from the other app. Their callbacks run on background queues, so nothing here touches the model.
enum ShareFiles {
    static func copy(_ provider: NSItemProvider, as type: UTType, into folder: URL) async -> StagedFile? {
        let suggested = provider.suggestedName
        return await withCheckedContinuation { (done: CheckedContinuation<StagedFile?, Never>) in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, _ in
                guard let url else {
                    done.resume(returning: nil)
                    return
                }
                // The file exists only until this callback returns: copy it now.
                done.resume(returning: stage(url, suggested: suggested, into: folder))
            }
        }
    }

    /// A photo the other app offers only as a picture, not a file: JPEG at 0.9.
    static func jpeg(_ provider: NSItemProvider, into folder: URL) async -> StagedFile? {
        guard provider.canLoadObject(ofClass: UIImage.self) else { return nil }
        let suggested = provider.suggestedName
        return await withCheckedContinuation { (done: CheckedContinuation<StagedFile?, Never>) in
            _ = provider.loadObject(ofClass: UIImage.self) { object, _ in
                guard let image = object as? UIImage, let data = image.jpegData(compressionQuality: 0.9) else {
                    done.resume(returning: nil)
                    return
                }
                done.resume(returning: write(data, name: base(suggested, fallback: "Photo") + ".jpg", type: "image/jpeg", into: folder))
            }
        }
    }

    static func url(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { (done: CheckedContinuation<URL?, Never>) in
            _ = provider.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) }
        }
    }

    static func text(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            _ = provider.loadObject(ofClass: String.self) { text, _ in done.resume(returning: text) }
        }
    }

    /// Copies a file into the staging folder. A photo in a format the Mac's models may not read (HEIC) becomes JPEG.
    static func stage(_ source: URL, suggested: String?, into folder: URL) -> StagedFile? {
        let ext = source.pathExtension.lowercased()
        let kind = UTType(filenameExtension: ext)
        let isImage = kind?.conforms(to: .image) ?? false
        let name = base(suggested, fallback: source.deletingPathExtension().lastPathComponent)
        if isImage, !["jpg", "jpeg", "png", "gif", "webp"].contains(ext) {
            if let image = UIImage(contentsOfFile: source.path), let data = image.jpegData(compressionQuality: 0.9) {
                return write(data, name: name + ".jpg", type: "image/jpeg", into: folder)
            }
        }
        let target = folder.appendingPathComponent(UUID().uuidString + (ext.isEmpty ? "" : ".\(ext)"))
        do { try FileManager.default.copyItem(at: source, to: target) } catch { return nil }
        let size = (try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let shown = ext.isEmpty || (name as NSString).pathExtension.lowercased() == ext ? name : "\(name).\(ext)"
        return StagedFile(url: target, name: shown, type: kind?.preferredMIMEType ?? "application/octet-stream", isImage: isImage, size: size)
    }

    private static func write(_ data: Data, name: String, type: String, into folder: URL) -> StagedFile? {
        let target = folder.appendingPathComponent(UUID().uuidString + "." + ((name as NSString).pathExtension.isEmpty ? "bin" : (name as NSString).pathExtension))
        do { try data.write(to: target) } catch { return nil }
        return StagedFile(url: target, name: name, type: type, isImage: type.hasPrefix("image/"), size: data.count)
    }

    /// A file name without folders in it, or `fallback` when the other app gave none.
    private static func base(_ suggested: String?, fallback: String) -> String {
        let raw = (suggested?.isEmpty == false ? suggested! : fallback)
        let clean = raw.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        return clean.isEmpty ? "File" : clean
    }
}
