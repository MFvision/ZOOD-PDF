import SwiftUI

/// The shared files not opened yet, at the very top of Home: each with its
/// first page, a "New" mark, and the quick options on its menu. Opening one
/// takes it off this list; it stays in My documents.
struct JustAddedSection: View {
    let library: LibraryModel
    /// More than this is a list to scroll before reaching anything else;
    /// "See all" has the rest.
    private static let shown = 5

    var body: some View {
        let files = library.justAdded
        VStack(alignment: .leading, spacing: Space.x3) {
            RowOrStack(spacing: Space.x5) {
                Text("Just added")
                    .themeFont(.title)
                    .foregroundStyle(Surface.label)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Clear") { library.clearArrivals() }
                    .font(TextStyle.subheadline)
                    .fixedSize()
                    .frame(minHeight: 44)
                    .accessibilityHint(Text("The files stay in My documents"))
                    .accessibilityIdentifier("justAdded.clear")
                if files.count > Self.shown {
                    NavigationLink(value: LibrarySection.documents) {
                        Text("See all").font(TextStyle.subheadline).fixedSize().frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("justAdded.seeAll")
                }
            }
            VStack(spacing: 0) {
                ForEach(files.prefix(Self.shown)) { file in
                    row(file)
                    if file.id != files.prefix(Self.shown).last?.id {
                        Divider().padding(.leading, Space.x10)
                    }
                }
            }
            .themedCard()
        }
        .padding(.horizontal, Space.x5)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.justAdded")
    }

    private func row(_ file: LocalDocument) -> some View {
        HStack(spacing: 0) {
            Button {
                library.open(new: file)
            } label: {
                HStack(spacing: Space.x4) {
                    Group {
                        if let image = library.thumbnail(forKey: file.key, url: file.url) {
                            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                        } else {
                            Image(systemName: "doc.text").foregroundStyle(Surface.tertiaryLabel)
                        }
                    }
                    .frame(width: 36, height: 48)
                    .background(Surface.paper, in: RoundedRectangle(cornerRadius: Radius.control / 2))
                    .clipShape(RoundedRectangle(cornerRadius: Radius.control / 2))
                    VStack(alignment: .leading, spacing: Space.x1) {
                        Text(file.name)
                            .themeFont(.callout)
                            .foregroundStyle(Surface.label)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        HStack(spacing: Space.x3) {
                            NewMark()
                            Text(DocumentDate.text(file.modified))
                                .themeFont(.caption)
                                .foregroundStyle(Surface.secondaryLabel)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, Space.x5)
                .padding(.vertical, Space.x3)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("Opens the document"))
            .accessibilityIdentifier("justAdded.\(file.name)")
            Menu {
                ForEach(QuickOption.allCases) { option in
                    Button(option.title, systemImage: option.symbol) { library.open(new: file, quickly: option) }
                        .accessibilityIdentifier("justAdded.\(option.rawValue)")
                }
            } label: {
                Image(systemName: "bolt")
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("Quick options"))
            .accessibilityIdentifier("justAdded.options.\(file.name)")
        }
        .padding(.trailing, Space.x3)
    }
}

/// "New", on a shared file not opened yet.
struct NewMark: View {
    var body: some View {
        Text("New")
            .font(TextStyle.caption.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, Space.x3)
            .background(Color.accentColor.opacity(0.14), in: Capsule())
    }
}
