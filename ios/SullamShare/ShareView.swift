// The sheet: what will be sent, an optional note, Cancel and Send.
import SwiftUI

struct ShareView: View {
    @ObservedObject var model: ShareModel

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if model.loading {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Getting it ready…").foregroundStyle(.secondary)
                        }
                    } else if model.files.isEmpty && model.link == nil && model.text == nil {
                        Text("Nothing here Sullam can take.").foregroundStyle(.secondary)
                    }
                    if model.photos > 0 {
                        Label { Text("Photos: \(model.photos)") } icon: { Image(systemName: "photo") }
                    }
                    if model.others > 0 {
                        Label { Text("Files: \(model.others)") } icon: { Image(systemName: "doc") }
                    }
                    if let link = model.link {
                        Label { Text(verbatim: link).lineLimit(2) } icon: { Image(systemName: "link") }
                    }
                    if let text = model.text {
                        Label { Text(verbatim: text).lineLimit(3) } icon: { Image(systemName: "text.alignleft") }
                    }
                } footer: {
                    Text("Opens in Sullam as a new chat. Nothing is sent until you send it there.")
                }

                Section {
                    TextField("Add a note (optional)", text: $model.note, axis: .vertical)
                        .lineLimit(1...5)
                }

                if model.tooBig && !model.filesNeedGroup {
                    Section { Text("Too large to send: up to 25 MB at a time.").foregroundStyle(.red) }
                }
                if model.filesNeedGroup {
                    Section {
                        Text("Photos and files need the App Group, which this copy of Sullam does not have. The text and the link are still sent.")
                            .foregroundStyle(.secondary)
                    }
                }
                if model.failed {
                    Section { Text("Sullam could not take this. Try again.").foregroundStyle(.red) }
                }
            }
            .navigationTitle("Send to Sullam")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { model.dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") { model.send() }
                        .fontWeight(.semibold)
                        .disabled(!model.canSend)
                }
            }
        }
    }
}
