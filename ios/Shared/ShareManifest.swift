// One share, as the share extension leaves it in the App Group's inbox (Inbox/<id>/share.json) and the
// app reads it back. The manifest is written last, so a folder without one is still being written.
import Foundation

struct ShareManifest: Codable {
    struct File: Codable {
        /// The name the person sees ("IMG_1234.jpg").
        var name: String
        /// Its MIME type ("image/jpeg").
        var type: String
        /// The file's name inside the share's folder.
        var file: String
    }

    var text: String?
    var url: String?
    var files: [File]
    /// Unix seconds; shares are handed to the page oldest first.
    var created: Double

    static let fileName = "share.json"
    /// The most one share may carry, so the page can take it in one piece.
    static let maxBytes = 25 * 1024 * 1024
}
