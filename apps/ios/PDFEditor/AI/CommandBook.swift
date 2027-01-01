import Foundation

/// The commands typed words map to, in Arabic and English. A fixed book,
/// checked before any model: "compress this file" always means Compress.
///
/// A sentence is a command only when it is built like one: it begins with
/// what to do and says to which file ("merge my scans"), or it is nothing but
/// a tool's name ("page numbers"). Until 2026-12-31 a tool's word anywhere
/// was enough, inside another word too: "كم عدد سكان الرياض" opened the
/// scanner and "Tell me about cloud computing" the cloud drives. Everything
/// else is for the model, which can answer it.
enum CommandBook {
    enum Command: Equatable {
        case tool(LibraryTool)
        case summarizeLast
        case open(String)
        case search(String)
        case presentation
    }

    // MARK: - The words (as `normalize` leaves them)

    /// Said around a request, and no part of it.
    private static let polite = [
        "please", "can you", "could you", "would you", "will you", "i want to", "i need to", "i would like to", "i like to", "i want", "i need",
        "help me to", "help me", "let us", "let me", "let", "hey zood", "zood", "ok", "now",
        "من فضلك", "لو سمحت", "رجاء", "ارجو", "ممكن", "ابغي", "ابغا", "ابي", "اريد", "ودي", "احتاج", "تقدر", "ساعدني في", "ساعدني", "يا زود", "زود", "ان", "الان",
    ]

    /// Words that add nothing a tool would miss.
    private static let small: Set<String> = [
        "a", "an", "the", "this", "that", "these", "those", "it", "its", "my", "your", "our", "me", "i", "we", "us", "you", "to", "into", "in", "on", "of",
        "from", "for", "with", "and", "or", "as", "all", "every", "each", "one", "two", "three", "some", "many", "please", "now", "make", "do", "get", "give",
        "take", "want", "need", "have", "use", "put", "add", "save", "new", "last", "latest", "recent", "newest", "is", "be", "here", "just", "again",
        "together", "turn", "go", "opened", "size", "format", "version", "copy",
        "هذا", "هذه", "هذي", "ذا", "من", "في", "علي", "الي", "عن", "مع", "لي", "لك", "لنا", "انا", "كل", "جميع", "بعض", "واحد", "وحده", "سوي", "سو", "اسوي",
        "اعمل", "اجعل", "خل", "خلي", "حط", "ضع", "اضف", "ضيف", "عندي", "فيه", "يا", "او", "ثم", "الان", "صيغه", "حجم", "جديد", "اخر", "اخير", "احدث", "عطني", "اعطني",
    ]

    /// What a tool works on.
    private static let things: Set<String> = [
        "file", "document", "doc", "pdf", "page", "paper", "scan", "scanned", "picture", "photo", "image", "jpg", "jpeg", "png", "webp", "heic", "word",
        "excel", "powerpoint", "docx", "xlsx", "pptx", "spreadsheet", "sheet", "contract", "invoice", "lease", "report", "statement", "receipt", "letter",
        "form", "certificate", "quote", "quotation", "passport", "id", "card", "folder", "download", "attachment",
        "ملف", "مستند", "وثيقه", "وثائق", "ورقه", "ورق", "اوراق", "صفحه", "صوره", "صور", "وورد", "ورد", "اكسل", "بوربوينت", "باوربوينت", "عقد", "عقود",
        "فاتوره", "فواتير", "تقرير", "تقارير", "كشف", "ايصال", "خطاب", "نموذج", "نماذج", "شهاده", "جواز", "هويه", "بطاقه", "رخصه", "ممسوح", "ممسوحه",
        "مجلد", "مرفق", "سند",
    ]

    private static let latest: Set<String> = ["last", "latest", "recent", "newest", "اخر", "اخير", "احدث"]

    /// Of the things, the ones that tell no file from another.
    private static let anyFile: Set<String> = ["file", "document", "doc", "pdf", "ملف", "مستند", "وثيقه"]

    /// What Quick tools turns a PDF into.
    private static let formats: Set<String> = [
        "word", "excel", "powerpoint", "docx", "xlsx", "pptx", "jpg", "jpeg", "webp", "image", "picture", "text",
        "وورد", "ورد", "اكسل", "بوربوينت", "باوربوينت", "صوره", "صور", "نص",
    ]

    /// Signs that the words are about a piece of writing, not about a file:
    /// "combine these two reports into one paragraph".
    private static let writing: Set<String> = [
        "paragraph", "sentence", "poem", "story", "essay", "فقره", "فقرات", "جمله", "جمل", "قصيده", "قصه", "مقال", "ارقام", "مبالغ", "مجموع",
    ]

    private static let questions: Set<String> = ["how", "what", "why", "كيف", "ليش", "لماذا", "وش", "ايش", "هل", "كم", "متي"]

    private struct Entry {
        let tool: LibraryTool
        /// What to do, in English; a sentence begins with it.
        var verbs: [String] = []
        /// The same in Arabic, as roots: "ضغط" is also اضغط, تضغط, اضغطه.
        var roots: [String] = []
        /// What the tool is called; enough alone, or among small words.
        var names: [String] = []
    }

    private static let table: [Entry] = [
        // Before Scan: "merge my scans" merges.
        Entry(tool: .combine, verbs: ["combine", "merge", "join"], roots: ["دمج", "جمع"]),
        Entry(tool: .create, names: ["photos to pdf", "pictures to pdf", "images to pdf", "pdf from photos", "pdf from pictures", "صور الي pdf", "من صور"]),
        Entry(tool: .scan, verbs: ["scan"], roots: ["مسح", "صور"], names: ["scanner", "camera", "مسح ضوئي", "سكان", "سكانر", "كاميرا"]),
        Entry(tool: .quickTools, verbs: ["compress", "shrink", "convert", "split", "unlock", "rotate"],
              roots: ["ضغط", "صغر", "حول", "قسم", "فصل", "رقم", "فك قفل"],
              names: ["quick tools", "smaller", "watermark", "page numbers", "ادوات سريعه", "اصغر", "تحويل", "تقسيم", "علامه مائيه", "ترقيم", "تدوير", "فك قفل"]),
        Entry(tool: .sort, verbs: ["sort", "organize", "organise", "tidy"], roots: ["رتب", "نظم"], names: ["sort", "ترتيب", "تنظيم"]),
        Entry(tool: .cloud, names: ["onedrive", "one drive", "google drive", "cloud", "cloud drives", "ون درايف", "قوقل درايف", "جوجل درايف", "سحابه", "تخزين سحابي"]),
        Entry(tool: .batch, names: ["batch", "many files", "دفعه", "ملفات كثيره"]),
        Entry(tool: .help, names: ["help", "support", "problem", "مساعده", "ساعدني", "دعم", "مشكله"]),
    ]

    /// Roots that, written without the shadda, are everyday words as well:
    /// رقم is "number", حول "about", قسم "department" and فصل "chapter". So
    /// "رقم الفاتورة" asks for the invoice's number; it opened Quick tools
    /// until 2026-12-31. They are commands when what follows is one of these.
    private static let alsoWords: [String: Set<String>] = [
        "رقم": ["صفحه"],
        "حول": anyFile.union(["صفحه"]), "قسم": anyFile.union(["صفحه"]), "فصل": anyFile.union(["صفحه"]),
    ]

    /// Put on the pages with words of the person's own: "add a watermark saying Draft".
    private static let adding: Set<String> = ["add", "put", "اضف", "ضيف", "ضع", "حط"]
    private static let added = ["watermark", "page numbers", "علامه مائيه", "ارقام صفحات", "ارقام صفحه"]

    /// Every word the book knows. The Arabic roots are not among them:
    /// "حول" is also "about", and "ضغط" also what a hard week brings.
    private static let known: Set<String> = {
        var all = small.union(things).union(["text", "نص", "فني", "app", "application", "zood", "report", "تطبيق", "برنامج", "زود", "summarize", "summarise", "summary", "ملخص", "تلخيص"])
        for entry in table { for phrase in entry.verbs + entry.names { all.formUnion(phrase.split(separator: " ").map(String.init)) } }
        return all
    }()

    // MARK: - Reading a sentence

    /// Lowercased, without Arabic's diacritics and with its letter variants folded.
    static func normalize(_ text: String) -> String {
        // A hamza stored as a character of its own is part of its letter, not a mark to drop.
        let letters = FormLabel.joinTwoPartLetters(text.precomposedStringWithCanonicalMapping.lowercased().unicodeScalars)
        var s = letters.filter { !(0x064B...0x065F).contains($0.value) && $0.value != 0x0640 }.map(String.init).joined()
        for (from, to) in [("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ى", "ي"), ("ة", "ه")] { s = s.replacingOccurrences(of: from, with: to) }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private struct Word {
        /// As it was typed, for a name or something to search for.
        let typed: String
        let plain: String
        /// The word itself and what is left without "the", "my" and an
        /// ending, in both languages: "ملفاتي" is also "ملف".
        let forms: Set<String>

        func isOne(of words: Set<String>) -> Bool { !forms.isDisjoint(with: words) }
    }

    private static let edges = " .,!?؟،؛:;\"«»“”()…'’‘-"

    private static func words(_ text: String) -> [Word] {
        text.split(whereSeparator: \.isWhitespace).prefix(400).compactMap { typed in
            // "what's" is "what", and "let's" is "let".
            let trimmed = String(typed).trimmingCharacters(in: CharacterSet(charactersIn: edges)).split(whereSeparator: { "'’".contains($0) }).first.map(String.init) ?? ""
            let plain = normalize(trimmed)
            return plain.isEmpty ? nil : Word(typed: String(typed), plain: plain, forms: Set(forms(of: plain)))
        }
    }

    private static let beginnings = ["وال", "بال", "لل", "ال", "و", "ب", "ل"]
    private static let endings = [
        ("ي", ""), ("ك", ""), ("ه", ""), ("ها", ""), ("نا", ""), ("ات", ""), ("ات", "ه"), ("اتي", ""), ("اتي", "ه"), ("اتنا", ""),
        ("تي", "ه"), ("تنا", "ه"), ("تك", "ه"), ("ين", ""), ("s", ""),
    ]

    private static func forms(of word: String) -> [String] {
        var all = [word]
        for beginning in beginnings where word.hasPrefix(beginning) && word.count - beginning.count >= 2 {
            all.append(String(word.dropFirst(beginning.count)))
        }
        for one in all {
            for (ending, instead) in endings where one.hasSuffix(ending) && one.count - ending.count >= 2 {
                all.append(String(one.dropLast(ending.count)) + instead)
            }
        }
        return all
    }

    /// Whether the words from `place` on are these.
    private static func says(_ phrase: String, at place: Int, in said: ArraySlice<Word>) -> Bool {
        let parts = phrase.split(separator: " ").map(String.init)
        guard place >= said.startIndex, place + parts.count <= said.endIndex else { return false }
        return parts.enumerated().allSatisfy { k, part in said[place + k].forms.contains(part) }
    }

    private static func beginsPlainly(_ phrase: String, _ said: ArraySlice<Word>) -> Bool {
        let parts = phrase.split(separator: " ").map(String.init)
        return said.count >= parts.count && zip(said, parts).allSatisfy { $0.plain == $1 }
    }

    private static func endsPlainly(_ phrase: String, _ said: ArraySlice<Word>) -> Bool {
        let parts = phrase.split(separator: " ").count
        return said.count > parts && beginsPlainly(phrase, said.suffix(parts))
    }

    private static func withoutCourtesy(_ all: [Word]) -> ArraySlice<Word> {
        var said = all[...]
        while let phrase = polite.first(where: { beginsPlainly($0, said) }) { said = said.dropFirst(phrase.split(separator: " ").count) }
        while let phrase = ["please", "now", "لو سمحت", "من فضلك", "رجاء", "الان"].first(where: { endsPlainly($0, said) }) {
            said = said.dropLast(phrase.split(separator: " ").count)
        }
        return said
    }

    /// An Arabic verb as it is said to someone or of oneself: اضغط, تضغط, اضغطه, حولها.
    private static func isVerb(_ word: String, root: String, bare: Bool = true) -> Bool {
        for beginning in (bare ? ["", "ا", "ت", "ن"] : ["ا", "ت", "ن"]) {
            for ending in ["", "لي", "لنا", "ه", "ها", "هم"] where word == beginning + root + ending { return true }
        }
        return false
    }

    private static func typed(_ said: ArraySlice<Word>) -> String {
        said.map(\.typed).joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: " .!?؟\"«»“”"))
    }

    // MARK: - The match

    /// The command `text` gives, if it gives one. `documents` are the
    /// person's files: "compress Aramco offer" is a command when there is one
    /// of that name.
    static func match(_ text: String, documents: [LocalDocument] = []) -> Command? {
        if DeckMaker.asked(text) { return .presentation }
        let all = words(text)
        let said = withoutCourtesy(all)
        // "help me" is all courtesy, and still means Help.
        guard let first = said.first else { return tool(named: all[...]).map(Command.tool) }
        if let query = searched(said) { return .search(query) }
        if first.plain == "open" || isVerb(first.plain, root: "فتح", bare: false) { return opened(said.dropFirst()) }
        if said.contains(where: { questions.contains($0.plain) }) || beginsPlainly("can i", all[...]) { return nil }
        if summarizesLast(said) { return .summarizeLast }
        return tool(asked: said, documents: documents).map(Command.tool)
    }

    private static func searched(_ said: ArraySlice<Word>) -> String? {
        guard let first = said.first else { return nil }
        let finds = first.plain == "find"
        // "دور" is "look for" only with what follows it; alone it is "the role of".
        let looks = beginsPlainly("look for", said) || first.plain == "دور"
        guard finds || looks || first.plain == "search" || isVerb(first.plain, root: "بحث", bare: false) else { return nil }
        var rest = said.dropFirst()
        if let marker = rest.firstIndex(where: { ["for", "عن", "علي"].contains($0.plain) }),
           rest[..<marker].allSatisfy({ $0.isOne(of: small) || $0.isOne(of: things) }) {
            rest = rest[(marker + 1)...]
        } else if looks {
            return nil
        }
        while let word = rest.first, ["me", "لي"].contains(word.plain) { rest = rest.dropFirst() }
        // "Find me a good title" wants an idea; "find a contract" wants a file.
        if finds, let word = rest.first, ["a", "an", "some", "out"].contains(word.plain), !(rest.dropFirst().first?.isOne(of: things) ?? false) { return nil }
        if let word = rest.first, ["the", "my"].contains(word.plain), rest.count > 1 { rest = rest.dropFirst() }
        let query = typed(rest)
        return query.isEmpty ? nil : query
    }

    private static func opened(_ rest: ArraySlice<Word>) -> Command? {
        var rest = rest
        while let word = rest.first, ["me", "up", "لي"].contains(word.plain) { rest = rest.dropFirst() }
        guard let first = rest.first, !["a", "an", "some"].contains(first.plain) else { return nil }
        // "Open the cloud drives": a tool, when no file is spoken of.
        if !rest.contains(where: { $0.isOne(of: things) }), let named = tool(named: rest) { return .tool(named) }
        if rest.allSatisfy({ $0.isOne(of: small) || $0.isOne(of: ["settings", "اعدادات"]) }), rest.contains(where: { $0.isOne(of: ["settings", "اعدادات"]) }) { return nil }
        let name = typed(rest)
        return name.isEmpty ? nil : .open(name)
    }

    private static func summarizesLast(_ said: ArraySlice<Word>) -> Bool {
        func sums(_ word: Word) -> Bool {
            ["summarize", "summarise", "summary", "ملخص", "تلخيص"].contains(word.plain) || isVerb(word.plain, root: "لخص")
        }
        return said.contains(where: sums) && said.contains { $0.isOne(of: latest) }
            && !said.contains { $0.isOne(of: ["page", "صفحه"]) } && said.allSatisfy { sums($0) || $0.isOne(of: known) }
    }

    private static func tool(asked said: ArraySlice<Word>, documents: [LocalDocument]) -> LibraryTool? {
        if beginsPlainly("report a problem", said) || beginsPlainly("ابلغ عن مشكله", said) { return .help }
        if let first = said.first, adding.contains(first.plain) {
            let rest = said.dropFirst().drop { ["a", "an", "the", "لي"].contains($0.plain) }
            if added.contains(where: { says($0, at: rest.startIndex, in: rest) }) { return .quickTools }
        }
        guard !said.contains(where: { $0.isOne(of: writing) }) else { return nil }
        for entry in table {
            if let rest = object(of: entry, said), isAFile(rest, documents: documents) { return entry.tool }
            // "صور إلى PDF" and "convert photos to PDF", before the verbs that follow.
            if entry.tool == .create, tool(named: said) == .create { return .create }
        }
        return tool(named: said)
    }

    /// What follows the entry's verb, when the sentence begins with it.
    private static func object(of entry: Entry, _ said: ArraySlice<Word>) -> ArraySlice<Word>? {
        guard let first = said.first else { return nil }
        if entry.verbs.contains(first.plain) { return said.dropFirst() }
        for root in entry.roots {
            if root.contains(" ") {
                if says(root, at: said.startIndex, in: said) { return said.dropFirst(root.split(separator: " ").count) }
            } else if isVerb(first.plain, root: root) {
                let rest = said.dropFirst()
                return isOnlyAWord(first, root: root, before: rest) ? nil : rest
            }
        }
        return nil
    }

    /// Whether the first word is more likely the everyday word than the
    /// command: no shadda and no اضغط-like beginning marks it as said to
    /// someone, and neither what it works on nor "into …" follows.
    private static func isOnlyAWord(_ first: Word, root: String, before rest: ArraySlice<Word>) -> Bool {
        guard let needed = alsoWords[root], !first.typed.unicodeScalars.contains("\u{0651}"), !isVerb(first.plain, root: root, bare: false) else { return false }
        if let next = rest.first(where: { !$0.isOne(of: small) }), next.isOne(of: needed) { return false }
        return root == "رقم" || !(rest.contains { $0.plain == "الي" } || turnsInto(rest))
    }

    /// Whether the verb is about a file: nothing is said after it, a kind of
    /// file soon is, nothing strange is, or it is the name of one of theirs.
    private static func isAFile(_ rest: ArraySlice<Word>, documents: [LocalDocument]) -> Bool {
        if rest.isEmpty || rest.prefix(4).contains(where: { $0.isOne(of: things) }) || rest.allSatisfy({ $0.isOne(of: known) }) { return true }
        let name = rest.filter { !$0.isOne(of: known) }.map(\.typed).joined(separator: " ")
        return bestDocument(named: name, in: documents) != nil
    }

    /// The tool these words name, when they say nothing else.
    private static func tool(named said: ArraySlice<Word>) -> LibraryTool? {
        guard said.allSatisfy({ $0.isOne(of: known) }) else { return nil }
        for entry in table {
            for name in entry.names where said.indices.contains(where: { says(name, at: $0, in: said) }) { return entry.tool }
            if entry.tool == .quickTools, turnsInto(said) { return entry.tool }
        }
        return nil
    }

    /// "to Word", "إلى وورد", "للوورد".
    private static func turnsInto(_ said: ArraySlice<Word>) -> Bool {
        said.indices.contains { place in
            guard said[place].isOne(of: formats) else { return false }
            return said[place].plain.hasPrefix("ل") || place > said.startIndex && ["to", "into", "as", "الي"].contains(said[place - 1].plain)
        }
    }

    // MARK: - The file that was named

    /// The document that was named, if one was: every word that tells files
    /// apart is in its name, as a word of its own. "It" once opened "Credit
    /// note 14", and one word in common was enough to open the wrong file.
    static func bestDocument(named name: String, in documents: [LocalDocument]) -> LocalDocument? {
        let wanted = nameWords(name)
        let telling = Set(wanted.filter { !small.contains($0) && !anyFile.contains($0) })
        let whole = wanted.joined(separator: " ")
        guard !whole.isEmpty else { return nil }
        // "My last file": the list is newest first.
        if telling.isEmpty, !latest.isDisjoint(with: wanted), !anyFile.isDisjoint(with: wanted) { return documents.first }
        var found: (document: LocalDocument, rank: Int)?
        for document in documents {
            let own = nameWords(document.name)
            let rank: Int
            if own.joined(separator: " ") == whole {
                rank = 3
            } else if telling.isEmpty || !telling.isSubset(of: own) {
                continue
            } else {
                rank = Set(own.filter { !small.contains($0) && !anyFile.contains($0) }) == telling ? 2 : 1
            }
            // Between equals, the newest.
            if rank > found?.rank ?? 0 { found = (document, rank) }
        }
        return found?.document
    }

    /// The words of a file's name, as they are compared: "LeaseContract-14"
    /// is lease, contract and 14, and "العقود"'s "the" does not count.
    private static func nameWords(_ name: String) -> [String] {
        var parts: [String] = []
        var part = ""
        var before: Character?
        for character in name.prefix(1_000) {
            let digit = character.wholeNumberValue
            guard character.isLetter || digit != nil else {
                before = nil
                continue
            }
            let joins = before.map { ($0.wholeNumberValue != nil) == (digit != nil) && !($0.isLowercase && character.isUppercase) } ?? false
            if !joins {
                parts.append(part)
                part = ""
            }
            part += digit.map(String.init) ?? String(character)
            before = character
        }
        parts.append(part)
        return parts.map(normalize).filter { !$0.isEmpty }.map { word in
            if let thing = forms(of: word).first(where: { things.contains($0) }) { return thing }
            for the in ["وال", "بال", "لل", "ال"] where word.hasPrefix(the) && word.count - the.count >= 3 { return String(word.dropFirst(the.count)) }
            return word
        }
    }
}
