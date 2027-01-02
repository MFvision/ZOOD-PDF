import SwiftUI

/// The line above the grid that says where the index stands: reading, with
/// the file and a Stop; or how many documents are indexed, with Index now.
struct IndexStatusView: View {
    let library: LibraryModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var letters

    /// One line is a word or two of the largest letters.
    private var lines: Int { letters.isAccessibilitySize ? 3 : 1 }

    var body: some View {
        if let indexer = library.indexer {
            Group {
                if let progress = indexer.progress {
                    running(progress)
                } else {
                    idle(indexer)
                }
            }
            .font(TextStyle.caption)
            .padding(.horizontal, Space.x5)
            .padding(.vertical, Space.x3)
            .background(Surface.grouped, in: RoundedRectangle(cornerRadius: Radius.group, style: .continuous))
            .padding(.horizontal, Space.x5)
            .padding(.top, Space.x3)
            .animation(Motion.travel(reduceMotion: reduceMotion), value: indexer.progress == nil)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("library.indexStatus")
        }
    }

    private func running(_ progress: IndexingProgress) -> some View {
        RowOrStack {
            ProgressView(value: progress.fraction)
                .progressViewStyle(.linear)
                .frame(maxWidth: 160)
            VStack(alignment: .leading, spacing: 1) {
                stage(progress)
                    .lineLimit(lines)
                Text("\(progress.done) of \(progress.total)")
                    .foregroundStyle(Surface.secondaryLabel)
                    .tabularNumbers()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Stop", systemImage: "stop.fill") {
                library.stopIndexing()
            }
            .labelStyle(.titleOnly)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .fixedSize()
            .accessibilityIdentifier("library.stopIndexing")
        }
    }

    private func stage(_ progress: IndexingProgress) -> Text {
        switch progress.stage {
        case .listing: Text("Listing the files…")
        case .reading: Text("Reading \(progress.current)")
        case let .recognizing(page, of): Text("Recognizing \(progress.current) — page \(page) of \(of)")
        case .saving: Text("Saving the index…")
        }
    }

    private func idle(_ indexer: LibraryIndexer) -> some View {
        RowOrStack {
            Image(systemName: "text.magnifyingglass")
                .foregroundStyle(Surface.secondaryLabel)
            VStack(alignment: .leading, spacing: 1) {
                Text("\(indexer.stats.documents) documents indexed")
                    .tabularNumbers()
                    .accessibilityValue(Text(verbatim: "\(indexer.stats.documents)"))
                    .accessibilityIdentifier("library.indexedCount")
                if let summary = indexer.summary {
                    describe(summary)
                        .foregroundStyle(Surface.secondaryLabel)
                        .lineLimit(lines)
                } else if let error = indexer.error {
                    Text(error)
                        .foregroundStyle(.red)
                        .lineLimit(lines)
                } else {
                    Text("Search finds words inside every document here, in Arabic or English.")
                        .foregroundStyle(Surface.secondaryLabel)
                        .lineLimit(lines)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Index now", systemImage: "arrow.clockwise") {
                library.indexNow()
            }
            .labelStyle(.titleOnly)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .fixedSize()
            .accessibilityIdentifier("library.indexNow")
        }
    }

    private func describe(_ summary: IndexingSummary) -> Text {
        var parts: [Text] = []
        if summary.added > 0 { parts.append(Text("\(summary.added) read")) }
        if summary.unchanged > 0 { parts.append(Text("\(summary.unchanged) unchanged")) }
        if summary.recognized > 0 { parts.append(Text("\(summary.recognized) pages recognized")) }
        if summary.skipped > 0 { parts.append(Text("\(summary.skipped) skipped")) }
        if summary.forgotten > 0 { parts.append(Text("\(summary.forgotten) removed")) }
        if summary.stopped { parts.append(Text("stopped")) }
        guard let first = parts.first else { return Text("Nothing new") }
        return parts.dropFirst().reduce(first) { $0 + Text(verbatim: " · ") + $1 }
    }
}
