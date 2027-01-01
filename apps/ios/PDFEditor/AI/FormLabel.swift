import Foundation

/// A detail a form can ask for. The person's profile here keeps only some of
/// them (`kept`); the others are known so that their boxes take nothing else.
enum FormDetail: Hashable, Sendable {
    case nameEnglish, nameArabic, nationalID, passportExpiry, passportNo, nationality, dateOfBirth
    case otherPhone, phone, email, jobTitle, employeeNo, employer, crNumber, vatNumber
    case building, street, district, city, postcode, additional, address
    case iban, accountHolder, bank

    /// The profile's own key for it, when the profile has a place for it.
    var kept: ProfileKey? {
        switch self {
        case .nameEnglish: .nameEnglish
        case .nameArabic: .nameArabic
        case .nationalID: .nationalID
        case .dateOfBirth: .dateOfBirth
        case .phone: .phone
        case .email: .email
        case .employer: .employer
        case .address: .address
        case .iban: .iban
        default: nil
        }
    }

    fileprivate var isOfAnAddress: Bool {
        [.building, .street, .district, .city, .postcode, .additional, .address].contains(self)
    }

    var isOfABank: Bool { [.iban, .accountHolder, .bank].contains(self) }
}

/// Reads a form's label: which detail it asks for, and whose. The desktop's
/// rules (`packages/ui/src/ai/profile/wallet.ts`, `readLabel`), word for
/// word: a word added there belongs here too. "Emergency contact number" was
/// filled with the person's own number, and "Manager name" with their own
/// name, because one known word in a label was enough (2026-12-31).
enum FormLabel {
    enum Reading: Equatable, Sendable {
        /// A detail of the person's own.
        case mine(FormDetail)
        /// It names somebody or something else, whose detail it is.
        case other
        /// It holds a word of ours, but asks for something else, or for the
        /// name of something this does not know.
        case unsure
        /// Nothing here is known.
        case unknown
    }

    /// What a box asks for, by the words printed beside it, then its hint in
    /// the file, then its own name (`fullName`, `mobile_no`). Any of the
    /// three naming somebody else settles it: a box labelled "Phone" and
    /// named `emergency_phone` is not the person's. And words that are there
    /// but ask for something else are believed over the box's name.
    static func reading(label: String, tooltip: String, name: String) -> Reading {
        let ownName = name.replacingOccurrences(of: #"(\p{Ll})(\p{Lu})"#, with: "$1 $2", options: .regularExpression)
        let readings = [label, tooltip, ownName].map(read)
        if readings.contains(.other) { return .other }
        return readings.first { $0 != .unknown } ?? .unknown
    }

    /// Reads one label: the known phrases in it, the longest first, and then
    /// what is left of it, which decides whose detail is asked for. A field
    /// left empty costs a moment; one filled with the wrong person's details
    /// may be sent.
    static func read(_ label: String) -> Reading {
        let key = labelKey(label)
        if key.isEmpty { return .unknown }
        if matches(key, oneOfSeveral) || matches(key, contactPerson) { return .other }
        let asksName = key.split(separator: " ").contains { bare(String($0)).contains(where: nameWords.contains) }
        var said = key.replacingOccurrences(of: asides, with: "$1", options: .regularExpression)
        if !asksName { said = said.replacingOccurrences(of: holder, with: "$1", options: .regularExpression) }
        var rest = " \(said) ".replacingOccurrences(of: " +", with: " ", options: .regularExpression)
        if otherPhrases.contains(where: { rest.contains(" \($0) ") }) { return .other }
        var found: [(detail: FormDetail, phrase: String)] = []
        for (detail, phrase) in phrases where rest.contains(" \(phrase) ") {
            found.append((detail, phrase))
            // A bar, so that words either side of it do not come to read as a phrase.
            rest = rest.replacingOccurrences(of: " \(phrase) ", with: " | ")
        }
        // "Account holder mobile" asks for the mobile: the holder's name went
        // there. A beneficiary may be whoever is paid.
        if found.count > 1, found.contains(where: { $0.phrase == "beneficiary" }) { return .other }
        if !asksName, found.contains(where: { $0.detail != .accountHolder && $0.detail != .bank }) {
            found.removeAll { $0.detail == .accountHolder }
        }
        let left = rest.split(separator: " ").map(String.init).filter { $0 != "|" }
        let named = left.contains { bare($0).contains(where: nameWords.contains) }
        // "First name", «اسم العائلة»: a part of the name, and the profile holds the whole.
        if named, key.split(separator: " ").contains(where: { nameParts.contains(String($0)) }) { return .unsure }
        if left.contains(where: isOther) { return .other }

        let allPlain = left.allSatisfy(isPlain)
        let asName = Reading.mine(hasArabic(label) ? .nameArabic : .nameEnglish)
        guard let best = found.first else { return !named ? .unknown : allPlain ? asName : .unsure }
        func has(_ detail: FormDetail) -> Bool { found.contains { $0.detail == detail } }

        // "Name as in passport", «الاسم حسب الهوية»: the paper says how the
        // name is written; the name is what is asked for.
        if named, has(.nationalID) || has(.passportNo) {
            return left.contains(where: { bare($0).contains(where: asIn.contains) }) && allPlain ? asName : .unsure
        }
        if named, [.phone, .otherPhone, .email].contains(best.detail) { return .unsure }

        // Every word is one that leaves it the person's: a name nobody here
        // knows may be anybody's.
        let theirs = left.allSatisfy { isPlain($0) || inContext($0) || bare($0).contains(where: particulars.contains) }
        // «رقم السجل التجاري للشركة»: a company's numbers are asked for as the
        // company's.
        let ofACompany = [.crNumber, .vatNumber, .jobTitle, .employeeNo].contains(best.detail)
            && left.allSatisfy { isPlain($0) || inContext($0) || bare($0).contains(where: companyWords.contains) }
        if !theirs, !ofACompany { return .unsure }

        let ofAPaper = left.contains { !inContext($0) && bare($0).contains(where: particulars.contains) }
        if has(.dateOfBirth) {
            // Kept as a Gregorian date: it is not the answer to a Hijri one.
            if left.contains(where: { hijri.contains(bare($0).last ?? "") }) { return .unsure }
            // «مكان الميلاد», «مدينة الميلاد»: where, not when.
            let when = left.contains { $0 == "date" || bare($0).contains("تاريخ") }
            return (ofAPaper && !when) || found.contains(where: { $0.detail.isOfAnAddress }) ? .unsure : .mine(.dateOfBirth)
        }
        if has(.passportExpiry) { return .mine(.passportExpiry) }
        if has(.employer), found.count > 1 {
            // "Company address" is the company's. Its CR and VAT numbers are
            // known as such, and a job is held in one.
            if let ofCompany = found.first(where: { [.crNumber, .vatNumber, .jobTitle, .employeeNo].contains($0.detail) }),
               !ofAPaper, allPlain { return .mine(ofCompany.detail) }
            return found.allSatisfy { $0.detail == .employer } && allPlain ? .mine(.employer) : .unsure
        }
        if has(.bank), found.contains(where: { !$0.detail.isOfABank }) { return .unsure }
        if best.detail == .passportNo, left.contains(where: { bare($0).contains(where: expiry.contains) }) { return .mine(.passportExpiry) }
        if ofAPaper { return .unsure }
        // Phrases that name a number without saying whose, and details whose
        // words head many others («نشاط الشركة», "Position applied for").
        let vague = ["id number", "id no", "idnumber"].contains(best.phrase) || [.employer, .bank, .jobTitle].contains(best.detail)
        return vague && !allPlain ? .unsure : .mine(best.detail)
    }

    /// Whether these words name a person other than the one filling the form
    /// in: a heading that does says whose the boxes under it are.
    static func namesAnotherPerson(_ text: String) -> Bool {
        let key = labelKey(text)
        return matches(key, oneOfSeveral) || matches(key, contactPerson) || otherPhrases.contains { " \(key) ".contains(" \($0) ") }
            || key.split(separator: " ").contains { !needsThe.contains(String($0)) && bare(String($0)).contains(where: people.contains) }
    }

    /// Whose details the title of a page is about: a title says what the form
    /// is, so "Doctor visit form" says nothing, and "Emergency contact form"
    /// that they may be another person's. `notATitle` for words that are none:
    /// "Guarantor" at the top of a page heads what is under it, and so does
    /// "Clinic doctor", whose main word is the doctor.
    enum Title { case notATitle, says, maybeAnother }

    static func title(_ text: String) -> Title {
        let pieces = text.replacingOccurrences(of: #"\s[-–—]\s|[|:/،,()]"#, with: "\u{1}", options: .regularExpression)
            .split(separator: "\u{1}").map(String.init).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let first = byScript(pieces.first ?? "")
        let isForm = first.contains { saysForm($0.main) }
        if !isForm, !first.contains(where: { holds(placeWords, $0.main) }) { return .notATitle }
        if first.contains(where: { !saysForm($0.main) && !holds(placeWords, $0.main) && namesAnotherPerson($0.words.joined(separator: " ")) }) {
            return .notATitle
        }
        // "Clinic - doctor": the place, and then whose part this is.
        if !isForm, namesAnotherPerson(pieces.dropFirst().joined(separator: " ")) { return .notATitle }
        if !namesAnotherPerson(text) { return .says }
        let others = byScript(text).flatMap(\.words).filter { !holds(ofTheOffice, $0) }
        return matches(labelKey(text), approval) || namesAnotherPerson(others.joined(separator: " ")) ? .maybeAnother : .says
    }

    /// The words of one script and the one they are all about: the last in
    /// English, up to "for" or "of" ("Clinic doctor", "Doctor visit form"),
    /// the first in Arabic («طبيب العيادة», «نموذج زيارة الطبيب»).
    private struct Phrase {
        var words: [String]
        var main: String?
    }

    private static func byScript(_ text: String) -> [Phrase] {
        // «مندوب مقدم الطلب» is a person, not a request; "Form 12" is a form.
        let words = labelKey(text)
            .replacingOccurrences(of: "(مقدمه?|صاحبه?) الطلب", with: "$1", options: .regularExpression)
            .split(separator: " ").map(String.init).filter { matches($0, #"\p{L}{2}"#) }
        let arabic = words.filter(hasArabic), latin = words.filter { !hasArabic($0) }
        let end = latin.indices.first { $0 > 0 && ["for", "of", "to", "by", "from", "with", "in", "at"].contains(latin[$0]) } ?? latin.count
        return [Phrase(words: arabic, main: arabic.first), Phrase(words: latin, main: latin.prefix(end).last)].filter { !$0.words.isEmpty }
    }

    private static func holds(_ words: Set<String>, _ word: String?) -> Bool {
        word.map { bare($0).contains(where: words.contains) } ?? false
    }

    /// Whether a heading keeps what follows for whoever takes the form in:
    /// "For clinic use", «موظف التسجيل», «لاستخدام العيادة».
    static func headsTheOffice(_ text: String) -> Bool {
        let key = labelKey(text)
        if let by = whoDid(key) { return !namesTheFiller(by) }
        if matches(key, forUse) {
            // Staff take forms in as well as fill them in: "For staff use only".
            let forStaff = matches(key, "(^| )(use|استخدام|لاستخدام|للاستخدام|لاستعمال|للاستعمال)( |$)")
                && key.split(separator: " ").contains { holds(staff, String($0)) }
            return forStaff || !namesTheFiller(key.replacingOccurrences(of: "(خاصه?) ب", with: "$1 ", options: .regularExpression))
        }
        return byScript(text).contains { phrase in
            holds(staff, phrase.main) && phrase.words.contains { saysForm($0) || holds(placeWords, $0) || holds(counters, $0) }
        }
    }

    /// Who did what a heading says was done: "" when it does not say, as in
    /// "Application received by", nil when it is no such heading.
    private static func whoDid(_ key: String) -> String? {
        guard let pattern = try? NSRegularExpression(pattern: doneBy),
              let found = pattern.firstMatch(in: key, range: NSRange(key.startIndex..., in: key)) else { return nil }
        for group in [1, 2] {
            if let range = Range(found.range(at: group), in: key) { return String(key[range]) }
        }
        return ""
    }

    /// Whether these words say they are about the person who fills the form
    /// in: "Employee name", «اسم المريض», "Your details", and «مقدم الطلب»
    /// but not «مقدم الخدمة».
    static func namesTheFiller(_ text: String) -> Bool {
        let key = labelKey(text)
        return (matches(key, "(^| )(مقدمه?|صاحبه?) الطلب( |$)") || key.split(separator: " ").contains { holds(filler, String($0)) })
            && !namesAnotherPerson(text)
    }

    /// Whether a heading holds a word this does not know, which may be whom it
    /// is about: "Notary", «أمين الصندوق», "Nanny details", a name. No list has
    /// every trade, so it is the ordinary words that are listed, and the
    /// person is asked about what is under any other (A35, 2026-12-31).
    static func headsAnUnknown(_ text: String) -> Bool {
        let key = headKey(text).trimmingCharacters(in: .whitespaces)
        let said = key.split(separator: " ").map(String.init)
        let details = matches(key, "(^| )(details|detail|information|info|data|particulars|بيانات|معلومات)( |$)")
        if !details, matches(key, sentence) { return false }
        if ["other", "اخري"].contains(key) || matches(text, noWords) || matches(text, #"[?؟]|^\s*(?:[Aa][Bb][Oo][Uu][Tt]|عن)\s"#) { return false }
        if matches(key, notThem) || (matches(key, staffOf) && said.contains { holds(staff, $0) }) { return true }
        if headsAThing(key) { return true }
        let left = leftOf(key)
        // A longer line is something to read, but for "Name and signature of
        // the approving authority".
        if !details, said.filter({ matches($0, #"\p{L}{2}"#) }).count > shortHeading,
           !matches(key, "^(?:name|signature|(?:ال)?اسم|(?:ال)?توقيع) ") { return false }
        return matches(left.joined(separator: " "), byWhat)
            || (left.contains { party(of: $0) != nil } && headsAParty(text) == nil)
            || left.contains { $0 != "particulars" && party(of: $0) == nil && !holds(company, $0) && !inHeadings($0) }
    }

    /// Somebody a form names who might be the person filling it in: one of
    /// `parties`, whoever only the person is called, the other side of what
    /// is signed, or whoever a bank account is asked of.
    enum Role: Hashable, Sendable { case party(Int), filler, across, paid }

    /// Everybody a heading or a label says who might be the person.
    static func roles(in text: String) -> Set<Role> {
        var roles: Set<Role> = []
        for word in headKey(text).split(separator: " ").map(String.init) {
            if let one = party(of: word) {
                roles.insert(.party(one))
            } else if holds(acrossTheTable, word) {
                roles.insert(.across)
            }
        }
        // «المؤمن له», «صاحب الحساب»: the person, in two words.
        if namesTheFiller(text) || (matches(headKey(text), holder) && !namesAnotherPerson(text)) { roles.insert(.filler) }
        return roles
    }

    /// What a heading or a label calls the person: "patient", "insured",
    /// «موظف»; `you` where it can be nobody but them. Each is theirs on a form
    /// that has one of them. A form that asks the same of two is asking about
    /// two people, or of one twice, and does not say which.
    static func called(in text: String) -> Set<String> {
        // Whoever signs at the end is the person, whatever they are called
        // there: "Employee declaration", «توقيع مقدم الطلب».
        if namesAnotherPerson(text) || matches(labelKey(text), signs) { return [] }
        let key = headKey(text)
            .replacingOccurrences(of: " (?:ال|لل|ب)?(?:مقدمه?|صاحبه?) الطلب(?= )", with: " applicant", options: .regularExpression)
            .replacingOccurrences(of: "(^| )(?:ال)?مؤمن (?:له|عليه)(?= |$)", with: " insured", options: .regularExpression)
            .replacingOccurrences(of: holder, with: " holder", options: .regularExpression)
        let called = key.split(separator: " ").compactMap { word -> String? in
            guard var one = bare(String(word)).first(where: filler.contains) else { return nil }
            if one.hasSuffix("ه") { one.removeLast() }
            return spokenTo.contains(one) ? you : oneOfTheirNames[one] ?? one
        }
        // «صاحب الحساب المشترك»: with the account's first holder on the form
        // too, he is the second. By itself it may be the person.
        if called.count > 1, called.last == "مشارك" { return Set(called.dropLast().map { joint + $0 }) }
        return Set(called)
    }

    private static let you = "you"
    private static let joint = "joint "

    /// Whether two parts of a form that ask for the same may be two people, by
    /// what each calls the person (`called`), and the first of them is not
    /// plainly the person.
    static func maybeAnother(_ who: Set<String>, beside other: Set<String>) -> Bool {
        !who.contains(you) && !other.contains { who.contains($0) || who.contains($0.replacingOccurrences(of: joint, with: "")) }
    }

    /// The one of `parties` a heading is about, and nothing else: "Owner
    /// details", not "Owner's agent", "Buyer 2", "Social worker" or «المراجع
    /// الداخلي».
    static func headsAParty(_ text: String) -> Int? {
        let key = headKey(text)
        if matches(key, ofTheBank) { return nil }
        let words = leftOf(key)
        let found = Set(words.compactMap(party(of:)))
        return found.count == 1 && words.allSatisfy { party(of: $0) != nil || holds(besideAParty, $0) } ? found.first : nil
    }

    /// «المستفيد» is who a service is for, and on a form with a bank account
    /// whoever is paid.
    static func isPaid(_ party: Int) -> Bool { party == partyOfWord["مستفيد"] }

    /// Whether a heading is about where the person works: «بيانات جهة العمل»,
    /// "Company information". What the profile holds of it is theirs, the
    /// rest is asked.
    static func headsTheCompany(_ text: String) -> Bool {
        let key = labelKey(text)
        if title(text) != .notATitle || matches(key, sentence) || headsAnUnknown(text) { return false }
        return key.split(separator: " ").contains { holds(company, String($0)) } || matches(" \(key) ", " مكان (ال)?عمل ")
    }

    /// The name of whoever made the form, over its title or in place of one.
    static func isLetterhead(_ text: String) -> Bool {
        if namesAnotherPerson(text) { return false }
        let phrases = byScript(text)
        if phrases.contains(where: { $0.words.count > 1 && holds(offices, $0.main) }) { return true }
        return phrases.contains { phrase in
            holds(bodies, phrase.main)
                && phrase.words.contains { !holds(bodies, $0) && (!inHeadings($0) || holds(namedBy, $0)) }
                && !phrase.words.contains { (isOther($0) && !holds(bodies, $0)) || holds(whichBody, $0) }
        }
    }

    /// A heading as `labelKey` has it, with what is said in several words made
    /// one or taken out.
    private static func headKey(_ text: String) -> String {
        " \(labelKey(text)) "
            .replacingOccurrences(of: " job seeker(?= )", with: " jobseeker", options: .regularExpression)
            .replacingOccurrences(of: " (?:ال)?باحثه? عن (?:ال)?عمل(?= )", with: " باحثعمل", options: .regularExpression)
            .replacingOccurrences(of: takesPart, with: "$1$2$3", options: .regularExpression)
            .replacingOccurrences(of: nothingInIt, with: "details", options: .regularExpression)
    }

    private static func party(of word: String) -> Int? { bare(word).compactMap { partyOfWord[$0] }.min() }

    /// The word is one this knows and names nobody.
    private static func inHeadings(_ word: String) -> Bool {
        if matches(word, #"^و\p{L}{3}"#), inHeadings(String(word.dropFirst())) { return true }
        return word == "details" || isPlain(word) || inContext(word) || holds(parts, word) || holds(things, word) || saysForm(word)
            || holds(placeWords, word) || word == "قسم" || word == "القسم"
    }

    /// `key` without the details it names and the ways a form says "you":
    /// what is left is looked up word by word.
    private static func leftOf(_ key: String) -> [String] {
        var rest = " \(key) "
            .replacingOccurrences(of: " (?:ال|لل|ب)?(?:مقدمه?|صاحبه?) الطلب(?= )", with: " applicant", options: .regularExpression)
            .replacingOccurrences(of: holder, with: " applicant", options: .regularExpression)
            .replacingOccurrences(of: " account holder(?= )", with: " applicant", options: .regularExpression)
        // Only the phrases whose first word is there: a page has hundreds of
        // lines, and there are hundreds of phrases.
        let said = Set(rest.split(separator: " "))
        for (first, phrase) in phrasesByFirstWord where said.contains(first) {
            rest = rest.replacingOccurrences(of: " \(phrase) ", with: " | ")
        }
        return rest.split(separator: " ").map(String.init).filter { $0 != "|" }
    }

    private static func saysForm(_ word: String?) -> Bool {
        word.map { bare($0).contains { formWords.contains($0) || isMisreadForm($0) } } ?? false
    }

    /// An Arabic title's drawn-out letters are the first to be misread off a
    /// scan: «نوذج», «أطلب», and all readings agreeing on «اسقارة». Not
    /// «مسجل», a letter from «سجل», who is somebody; nor any other word that is.
    private static func isMisreadForm(_ word: String) -> Bool {
        if word.count < 4 || !hasArabic(word) || formWords.contains(word) || others.contains(word) || filler.contains(word) { return false }
        return matches(word, #"^اس\p{L}{1,4}اره$"#) || oneLetterApart(word, "نموذج")
            || (!word.hasPrefix("م") && formWords.contains { oneLetterApart(word, $0) })
    }

    /// One letter wrong, missing or too many.
    private static func oneLetterApart(_ first: String, _ second: String) -> Bool {
        let a = Array(first), b = Array(second)
        if abs(a.count - b.count) > 1 || a == b { return false }
        let start = zip(a, b).prefix { $0 == $1 }.count
        let end = zip(a.reversed(), b.reversed()).prefix(min(a.count, b.count) - start).prefix { $0 == $1 }.count
        return max(a.count, b.count) - start - end == 1
    }

    /// A label as it is compared: no tashkeel or tatweel, one form of alef,
    /// yaa and taa marbuta, one of the digits («المتقدم ٢» was read as the
    /// first applicant), lower case, words only.
    static func labelKey(_ label: String) -> String {
        var out = ""
        for scalar in joinTwoPartLetters(label.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.prefix(400)) {
            switch scalar.value {
            case 0x064B...0x065F, 0x0670, 0x0640: continue
            case 0x0622, 0x0623, 0x0625, 0x0671: out.unicodeScalars.append("ا")
            case 0x0649: out.unicodeScalars.append("ي")
            case 0x0629: out.unicodeScalars.append("ه")
            case 0x0660...0x0669: out += String(scalar.value - 0x0660)
            case 0x06F0...0x06F9: out += String(scalar.value - 0x06F0)
            default:
                if CharacterSet.alphanumerics.contains(scalar) {
                    out.unicodeScalars.append(scalar)
                } else if !out.hasSuffix(" ") {
                    out += " "
                }
            }
        }
        return String(out.trimmingCharacters(in: .whitespaces).prefix(120))
    }

    /// Each letter stored as two characters made one: و and a hamza after it
    /// are ؤ. Before the marks are taken off, which would leave «مسوول» where
    /// «مسؤول» is looked for. The rule is the engine's, `join_two_part_letters`
    /// in `warraq-text/src/normalize.rs`; the system does not join the yaa
    /// without dots, nor the Persian one, which look the same here.
    private static func joinTwoPartLetters(_ scalars: some Sequence<Unicode.Scalar>) -> [Unicode.Scalar] {
        var out: [Unicode.Scalar] = []
        // Where the letter is that a mark after it may belong to.
        var letter: Int?
        for scalar in scalars {
            switch scalar.value {
            case 0x0653...0x0655:
                if let at = letter, let joined = twoPartLetters[[out[at], scalar]] {
                    out[at] = joined
                } else {
                    out.append(scalar)
                }
                letter = nil
            case 0x064B...0x0652, 0x0656...0x065F, 0x0670:
                out.append(scalar)
            default:
                letter = ["و", "ي", "ى", "ی", "ا"].contains(scalar) ? out.count : nil
                out.append(scalar)
            }
        }
        return out
    }

    private static let twoPartLetters: [[Unicode.Scalar]: Unicode.Scalar] = [
        ["و", "\u{0654}"]: "ؤ", ["ي", "\u{0654}"]: "ئ", ["ى", "\u{0654}"]: "ئ", ["ی", "\u{0654}"]: "ئ",
        ["ا", "\u{0654}"]: "أ", ["ا", "\u{0655}"]: "إ", ["ا", "\u{0653}"]: "آ",
    ]

    // MARK: - Words

    private static func hasArabic(_ text: String) -> Bool {
        text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
    }

    /// A word of a label as it is looked up: also without the Arabic letters
    /// joined to its front («وللمدير» is «مدير»), or an English plural's s.
    private static func bare(_ word: String) -> [String] {
        var out = [word]
        if hasArabic(word) {
            var w = word
            if ["وال", "بال", "كال"].contains(where: w.hasPrefix) { w.removeFirst() }
            if w.hasPrefix("ولل") { w.removeFirst() }
            if w.hasPrefix("لل") || w.hasPrefix("ال") { w.removeFirst(2) }
            out.append(w)
            // «والدك», «زوجته»: theirs, whoever it is said to.
            // «رئيسي» is "main", and not "my head".
            if w.count > 4, w != "رئيسي", let ending = ["ها", "كم", "هم", "ك", "ه", "ي"].first(where: w.hasSuffix) {
                out.append(String(w.dropLast(ending.count)))
            }
        } else if word.count > 3, word.hasSuffix("s") {
            out.append(String(word.dropLast()))
        }
        return out
    }

    /// «ام» is also "or", «اب» a month and «اخ» short: read as a relative
    /// only with «ال» before them.
    private static func isOther(_ word: String) -> Bool {
        !needsThe.contains(word) && bare(word).contains(where: others.contains)
    }

    private static let needsThe: Set<String> = ["ام", "اب", "اخ", "ابو", "عم", "خال"]

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }

    private static func inContext(_ word: String) -> Bool {
        matches(word, #"^(05)?x+$|^05\p{N}*x*$"#) || bare(word).contains(where: context.contains)
    }

    private static func isPlain(_ word: String) -> Bool {
        word.count == 1 || word.allSatisfy(\.isNumber) || bare(word).contains(where: plain.contains)
    }

    private static func list(_ words: String) -> Set<String> {
        Set(words.split(whereSeparator: \.isWhitespace).map(String.init))
    }

    private static let companyWords: Set<String> = ["company", "شركه", "منشاه", "مؤسسه"]
    private static let nameWords: Set<String> = ["name", "fullname", "اسم", "اسمك"]
    private static let nameParts: Set<String> = ["first", "last", "middle", "family", "sur", "given", "second",
                                                 "الاول", "الاخير", "الاوسط", "العائله", "الثاني", "الثالث"]
    private static let hijri: Set<String> = ["hijri", "ah", "هجري", "هجريه", "بالهجري", "بالهجريه", "ه", "هـ"]
    private static let expiry: Set<String> = ["expiry", "expiration", "expire", "expires", "valid", "validity", "انتهاء", "صلاحيه"]
    private static let asIn = list("""
        as per in on كما حسب في وفق وفقا طبقا
        """)
    /// People other than the one filling the form in: a detail asked for
    /// beside one of these is theirs. «الجد» is not here: a scan's «الجوال» is
    /// read so, and `read` leaves «جوال الجد» empty without it, as it does any
    /// word it does not know.
    private static let people = list("""
        manager supervisor boss director head chief father mother parent guardian spouse husband wife son daughter
        child children kid dependent dependant brother sister sibling relative kin emergency guarantor sponsor kafeel
        witness referee partner approver approved reviewer reviewed verified doctor physician nurse teacher landlord
        lessor tenant lessee buyer seller owner agent representative delegate deputy lawyer attorney officer signatory
        companion escort heir inheritor donor uncle aunt cousin nephew niece grandfather grandmother grandparent
        grandson granddaughter grandchild stepfather stepmother fiance fiancee bride groom friend colleague coworker
        neighbour neighbor roommate housemate flatmate classmate recipient receiver addressee payee sender beneficiary
        nominee trustee caregiver carer nanny maid housemaid driver coapplicant coborrower cosigner cosignatory
        introducer testator auditor inspector clerk receptionist registrar coordinator مدير مشرف رئيس مسؤول مسئول والد والده والدين اب ابو ام اخ اخت زوج زوجه زوجت ابن ابنه ابناء
        اولاد طفل اطفال قريب اقارب اقرب معال معالين مرافق مرافقين تابع تابعين طوارئ طواري كفيل ضامن شاهد شهود شريك وكيل
        ولي وصي وريث مستفيد عم عمه خال خاله حفيد حفيده خطيب خطيبه صديق صديقه اصدقاء زميل زميله زملاء مستلم مرسل موكل
        مورث سائق عامله خادمه مربيه حاضنه مدقق مفتش منسق مختص معتمد مراجع مفوض مخول مندوب ممثل نائب محامي محام طبيب ممرض معلم مدرس مؤجر
        موجر مستاجر مالك بائع مشتري
        """)
    /// Those people, and the bodies and things a form asks about beside them.
    private static let others = people.union(list("""
        supplier vendor contractor subcontractor manufacturer consultant distributor school university college hospital
        clinic insurance insurer department branch project product item party previous former last old مورد موردين
        مقاول استشاري موزع مصنع مدرسه جامعه مستشفي عياده تامين قسم اداره فرع مشروع منتج صنف طرف سابق سابقه قديم قديمه
        """))
    /// The same, in more than one word.
    private static let otherPhrases = ["contact person", "person to contact", "next of kin", "صاحب العمل", "رب العمل", "رب الاسره"]
    /// Words that say a date, a place or a paper's own particulars is asked
    /// for, not the number or name itself.
    private static let particulars = list("""
        expiry expiration expires expire valid validity issue issued issuance issuing date place country birth تاريخ
        انتهاء اصدار صدور مصدر صلاحيه مكان محل بلد جهه دوله ميلاد
        """)
    /// What a form calls the person who fills it in: each is theirs alone, and
    /// somebody else's with a number after it.
    private static let selfEnglish = """
        applicant borrower passenger traveller traveler member employee staff participant guest visitor customer
        client student trainee patient candidate requester requestor subscriber insured policyholder cardholder
        holder registrant attendee volunteer user citizen resident complainant claimant
        """
    private static let selfArabic = """
        متقدم متقدمه مسافر مسافره موظف موظفه عضو مشارك مشترك مشتركه زائر ضيف عميل عميله طالب طالبه متدرب متدربه
        مريض مريضه مرشح مستخدم مستخدمه مواطن مواطنه مقيم مقيمه متطوع متطوعه
        """
    private static let selves = list(selfEnglish).union(list(selfArabic))
    /// What may stand beside a phone, an address or a date of birth and leave
    /// it the person's own: which of theirs it is, how it is written, what it
    /// is for. Any other word may be somebody ("Uncle mobile", «جوال الكفيل»,
    /// a name) and no list holds everybody, so a word this does not know
    /// leaves the box empty (2026-12-31).
    private static let context = selves.union(list("""
        daytime day evening night best stc mobily inside within billing invoice invoices salary payroll riyadh
        jeddah makkah dammam khobar داخل بيت راتب فاتوره فواتير الرياض مكه الدمام الخبر الزامي اجباري home house
        residence residential residing permanent current present mailing postal correspondence main primary
        preferred active private registered registration absher whatsapp sms otp linked local international saudi
        arabia ksa kingdom area region including incl without starting starts begins example eg xxxxxxxx dd mm yy
        yyyy month year gregorian ad characters character digit where can reach we contact details detail
        information info data mobile phone telephone email mail first 1st one tel cell detailed exact live living
        lives stay based used use receive notifications verification communication منزل منزلي سكن سكني اقامه دائم
        دائمه مراسلات مراسله تواصل اتصال واتساب واتس ابشر مسجل مسجله مرتبط اساسي اساسيه رئيسي رئيسيه بدون مع يبدا
        مثال مثل ارقام خانه خانات حرف يوم شهر سنه ميلادي ميلاديه محلي سعودي سعوديه مملكه منطقه خاص خاصه فعال مفعل
        تفصيلي تفصيل تفصيلا بيانات معلومات جوال هاتف محمول بريد الكتروني نقال اول اولي لديك معك عليه استلام
        اشعارات رسائل لغرض ام
        """))
    /// Words of a heading about the person's own particulars, whatever part.
    private static let parts = list("""
        job work employment career bank banking education qualification medical health general basic وظيفه وظيفيه عمل
        بنك بنكي بنكيه تعليم تعليميه مؤهل مؤهلات عامه اساسيه صحيه طبيه
        """)
    /// Words of headings and notes that are about no person: the parts of a
    /// form, what is asked for in them, dates, papers. A word that may be
    /// somebody stays out ("reference", "approval", "family"), and so does one
    /// for a thing with a name or a telephone of its own ("hotel", "course"):
    /// under those the person is asked.
    private static let things = list("""
        section part step stage page annex appendix schedule summary overview introduction background purpose reason
        subject description type kind category preference gender sex age marital status social religion skill hobby
        interest experience history academic professional cover letter order purchase money transfer payment pay method
        fee amount price total cost cash cheque invoice receipt quotation currency quantity size disclaimer waiver
        declaration consent agreement contract term condition privacy policy protection notice note remark comment
        instruction guideline question answer attachment attached attach document copy checklist leave vacation holiday
        annual sick certificate statement loan rent rental lease subscription subscribe membership account booking
        reservation appointment travel trip journey arrival departure duration period start end time hour new renewal
        renew update change cancel cancellation replacement survey feedback suggestion complaint enquiry inquiry rating
        satisfaction register welcome thank please all following below above only january february march april may june
        july august september october november december sunday monday tuesday wednesday thursday friday saturday date
        identification visa blood allergy allergies symptom expense claim need cv resume curriculum vitae photo
        photograph photocopy rev important confidential strictly original draft next last resignation attendance
        overtime opinion access profile bio biodata by filled completed complete submitted submit received considered
        return field ref serial version tick choose select one apply yes hand جزء باب خطوه مرحله صفحه ملحق ملخص نبذه
        مقدمه غرض سبب اسباب موضوع وصف نوع فئه تفضيلات جنس عمر حاله اجتماعيه ديانه لغه لغات مهاره مهارات خبره خبرات سيره
        ذاتيه علميه عمليه دراسيه اكاديميه مهنيه ماليه غلاف خطاب رساله امر شراء حواله تحويل دفع طريقه سداد رسوم مبلغ
        قيمه اجمالي ايصال سعر عمله كميه اقرار تعهد عقد ايجار اتفاقيه شروط احكام خصوصيه سياسه تنبيه ملاحظه ملاحظات تعليق
        تعليمات ارشادات سؤال اسئله مرفق مرفقات مستند مستندات وثيقه وثائق نسخه مطلوبه اجازه سنويه مرضيه شهاده تعريف قرض
        تمويل اشتراك عضويه حجز موعد مواعيد جدول استلام عهده بخط عن اذن اذونات مدرسيه مدرسي سفر رحله وصول مغادره مده
        فتره بدايه نهايه وقت ساعه تاريخ تجديد تحديث تعديل الغاء جديد جديده شكوي اقتراح استفسار تقييم رضا اولا ثانيا
        ثالثا رابعا خامسا سادسا سابعا ثامنا علمي عملي مهني دراسي اكاديمي دوره دورات تدريبيه حساب سري غايه هام هامه مهم
        مهمه صوره صور مباشره استقاله اضطراريه تغيير فتح فصيله دم رايك عزيزي عزيزتي قبل يعبا تعبا تفاصيل تعبئه جميع حقول
        تاليه ادناه اعلاه فقط اختر نعم لا يناير فبراير مارس ابريل مايو يونيو يوليو اغسطس سبتمبر اكتوبر نوفمبر ديسمبر
        محرم صفر رجب شعبان رمضان شوال احد اثنين ثلاثاء اربعاء خميس جمعه سبت
        """)
    /// Who takes part in something or pays for it, by what it is: "Event
    /// participant", «المشارك في الدورة», «المشترك في الخدمة». The thing by
    /// itself has a name of its own, which is not the person's.
    private static let takesPart: String = {
        let held = "(?:program|programme|event|workshop|course|competition|conference|seminar|service|insurance|club)"
        let who = "(participants?|attendees?|registrants?|subscribers?|members?)"
        return "(?<= )(?:\(held) \(who)|\(who) (?:in|of|to) (?:the )?\(held)|"
            + "((?:ال)?(?:مشارك|مشترك)ه?) في (?:ال)?(?:برنامج|فعاليه|ورشه|دوره|مسابقه|مؤتمر|ندوه|نشاط|خدمه|تامين|نادي|نظام|باقه|صندوق)"
            + "(?: (?:ال)?(?:طبي|صحي|تدريبي)ه?)?)(?= )"
    }()
    /// Words that are ordinary on a form («طلب دورة», "Hospital visit") and
    /// with nothing but `ofAThing` beside them head the thing itself: under
    /// «بيانات الدورة» «الاسم» is the course's.
    private static let itsOwn = list("clinic hospital centre center building عياده مستشفي مجمع مركز مستوصف مبني دوره دورات")
    private static let ofAThing = list("""
        details detail information info data the date schedule required بيانات معلومات تفاصيل تاريخ جدول مطلوبه
        تدريبيه مهنيه اولي ثانيه ثالثه اولا ثانيا ثالثا رابعا خامسا
        """)
    private static func headsAThing(_ key: String) -> Bool {
        let words = key.split(separator: " ").map(String.init).filter { matches($0, #"\p{L}"#) }
        return words.contains { holds(itsOwn, $0) } && words.allSatisfy { holds(itsOwn, $0) || holds(ofAThing, $0) }
    }
    /// Said in more than one word, each of which could head something else.
    private static let nothingInIt: String = #"(?<= )(?:(?:other|additional|further) (?:information|info|details|data|notes|comments|remarks)|"#
        + #"(?:section|part|step|page|annex|appendix) (?:one|two|three|four|five|[ivx]+)|date and time|"#
        + #"end of service|business trip|sign up|permission to leave|(?:ال)?نهايه (?:ال)?خدمه|اخلاء طرف|"#
        + #"(?:معلومات|بيانات|تفاصيل|ملاحظات) (?:ال)?(?:اضافيه|اخري)|(?:ال)?(?:قسم|جزء|باب|خطوه|مرحله|صفحه|"#
        + #"ملحق) (?:ال)?(?:اولي?|ثاني[ه]?|ثالث[ه]?|رابع[ه]?|خامس[ه]?|سادس[ه]?|سابع[ه]?)|"#
        + #"بسم الله الرحمن الرحيم)(?= )"#
    /// A line that says something is read, not a heading.
    private static let sentence: String = #"(^| )(please|are|is|will|must|should|we|you|have|has|do|does|not|this|us|yourself|يرجي|الرجاء|نامل|"#
        + #"يجب|سوف|سيتم|نحن|لا|هل|اذا|هذا|هذه|يتم)( |$)"#
    /// Those a form asks about by their part in it, where the person filling
    /// it in may be any one of them: the owner's own form, and the tenant's
    /// that asks who the owner is. A heading of one is about the person when
    /// nobody else on the form could be (`roles(in:)`). One line for each, so
    /// that "Tenant" beside «المستأجر» is one person.
    private static let parties: [Set<String>] = [
        "owner مالك مالكه",
        "buyer purchaser مشتري مشتريه",
        "tenant lessee renter مستاجر مستاجره",
        "donor donator متبرع متبرعه",
        "مستفيد مستفيده",
        "مراجع مراجعه",
        "jobseeker باحثعمل",
        "taxpayer مكلف مكلفه",
        "tourist سائح سائحه",
        "consumer مستهلك مستهلكه",
        "depositor مودع مودعه",
        "exhibitor عارض عارضه",
        "competitor contestant متسابق متسابقه",
        "contributor مساهم مساهمه shareholder stockholder",
        "petitioner",
        "worker labourer laborer عامل",
        "pensioner retiree متقاعد متقاعده",
        "farmer مزارع مزارعه",
        "fisher fisherman صياد",
        "pilgrim حاج حاجه معتمر معتمره",
        "investor مستثمر مستثمره",
        "learner",
        "debtor مدين",
        "inventor مخترع مخترعه",
        "author مولف مولفه",
        "homeowner",
        "entrepreneur",
        "signatory",
        "declarant",
        "نزيل نزيله",
        "مشتكي مشتكيه",
        "حاضر حاضره",
    ].map(list)
    /// Which of them a word is.
    private static let partyOfWord: [String: Int] = Dictionary(
        parties.enumerated().flatMap { at, words in words.map { ($0, at) } }, uniquingKeysWith: { min($0, $1) })
    /// The other side of what those sign or ask for. A witness, a manager or
    /// whom to call is not: they are there beside anybody.
    private static let acrossTheTable = list("""
        seller vendor supplier landlord lessor sponsor kafeel agent representative delegate attorney sender payer payee
        remitter recipient receiver beneficiary guardian parent party employer company creditor lender heir importer exporter بائع بايع
        مورد موجر مؤجر كفيل وكيل ممثل مندوب مفوض مرسل محول مستلم ولي شركه منشاه مؤسسه دائن وريث طرف
        """)
    private static let besideAParty = list("""
        details detail information info data name contact address the current registered of and بيانات معلومات تفاصيل
        اسم عنوان تواصل اتصال حالي حاليه
        """)
    /// The bank's own, not the person at it: "Buyer bank details" are the
    /// buyer's.
    private static let ofTheBank = " bank (?:owner|signatory) | (?:ال)?مالكه? (?:ال)?بنك "
    private static let signs: String = "(^| )(?:declaration|acknowledge?ment|undertaking|consent|agreement|signature|"
        + "(?:و|ال|وال)?(?:اقرار|تعهد|توقيع|موافقه))( |$)"
    /// Who applies, and who is spoken to, is the one with the form in hand.
    private static let spokenTo = list("applicant requester requestor your my personal متقدم شخصي")
    /// One person under two of their names.
    private static let oneOfTheirNames = [
        "staff": "employee", "client": "customer", "traveler": "traveller", "policyholder": "holder", "cardholder": "holder", "مشترك": "مشارك",
    ]
    /// «صاحب المنزل», «مقدم الخدمة»: somebody, by what they own or give.
    /// «مقيم الطلب» weighs it, and is no resident.
    private static let byWhat: String = #"(^| )(?:و|لل|ال)?(?:صاحبه?|مقدمه?|حامله?) |(^| )(?:ال)?مقيمه? (?:ال)?(?:طلب|نموذج|استماره)( |$)"#
    /// "Bank staff", «موظف الاستلام»: who works there takes the form in.
    private static let staffOf = #"(^| )(bank|banking|medical|health|academic|education|(?:ال)?(?:بنك|طبيه?|صحيه?|تعليم|استلام))( |$)"#
    /// "Pay to", «صورة إلى»: a name comes after. "Work contact" is somebody
    /// there. "The bank" has a name and a telephone.
    private static let notThem: String = #"(^| )(?:to|الي)$|^(?:the )?bank$|^(?:ال)?بنك$|(^| )guest house( |$)|(?:^| )(?!(?:main|primary|"#
        + #"preferred|personal|your|my|of|to|and) )\S+ contact$"#
    /// A web address or a form's own number, "HR-FM-01": nothing to read.
    private static let noWords = #"^\s*(?:\S*(?:www\.|https?:|@)\S*|(?=\S*\d)[A-Z0-9]+(?:[-/.][A-Z0-9]+)+)\s*$"#
    /// Words in a heading.
    private static let shortHeading = 4
    private static let company = list("""
        employer company organization organisation establishment شركه منشاه مؤسسه جهه
        """)
    /// What the name of a company, a school or a ministry ends with in English
    /// and begins with in Arabic.
    private static let bodies = list("""
        company corporation corp group est establishment llc ltd bank university college school institute academy
        ministry municipality foundation association club شركه مؤسسه مجموعه بنك مصرف جامعه كليه مدرسه معهد اكاديميه
        وزاره هيئه امانه بلديه جمعيه نادي
        """)
    /// Beside those they say which one is asked about: "Insurance company",
    /// «شركة التأمين».
    private static let whichBody = list("""
        insurance training shipping contracting contractor host parent sister partner client sending receiving issuing
        تامين تدريب شحن مقاولات مستفيده مشغله ناقله منفذه
        """)
    /// Known words that a name of one is made of.
    private static let namedBy = list("""
        riyadh jeddah makkah dammam khobar saudi arabia national health education medical general رياض جده مكه دمام خبر
        سعوديه وطنيه وطني صحه تعليم عامه عام
        """)
    /// Part of one: "Insurance department", «إدارة الموارد البشرية».
    private static let offices = list("""
        department division directorate administration deanship اداره عماده قطاع
        """)
    /// Words that name nobody together and could apart, taken out before the
    /// rest is read: how a number is written, whether there is one, what an
    /// account is for.
    private static let asides: String = "(^| )("
        + "country code|international code|area code|مفتاح الدوله|رمز الدوله|المفتاح الدولي|if any|"
        + "if available|ان وجد|ان وجدت|line 1|for salary transfer|salary transfer|لتحويل الراتب|"
        + "تحويل الراتب|لايداع الراتب"
        + ")(?= |$)"
    /// The person by what they hold. Beside a name they stay: whose account it
    /// is, is asked there.
    private static let holder = "(^| )(policy holder|card holder|(?:ال)?مؤمن له|(?:ال)?مؤمن عليه|صاحب الحساب|صاحبه الحساب|صاحب الوثيقه|صاحب البطاقه)(?= |$)"
    /// One of several who ask together: "Applicant 2", "Applicant B", «المتقدم
    /// الثاني», «الطرف ب», «مقدم الطلب المشارك» (a «موظف مشارك» takes part, and
    /// is the person). The first is the person. Not the start of "Applicant
    /// e-mail" or "Applicant D.O.B.", nor of "(10 digits)".
    private static let oneOfSeveral: String = {
        func oneOf(_ words: String) -> String { words.split(whereSeparator: \.isWhitespace).joined(separator: "|") }
        let whoApplies = "(?:ال|لل)?(?:متقدمه?|(?:مقدمه?|صاحبه?) (?:ال)?طلب)"
        let role = "(?:\(whoApplies)|\(oneOf(selfEnglish))|party|person|(?:ال|لل)?(?:\(oneOf(selfArabic))|شخص|طرف))"
        let another = "(?:co|joint|other|another|additional|second|secondary|third|fourth|fifth|2nd|3rd|4th|5th|(?:ال)?(?:ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه|خامس|خامسه|اخر|اخري|اضافي|اضافيه))"
        let numbered = "(?:0*(?:[2-9]|[1-9][0-9])(?! (?:digits?|characters?|ارقام|رقما|خانات|خانه|حرف))|two|three|four|ii|iii|iv|[bcfgh]|d(?! o b)|e(?! mail)|[بجد])"
        return "(?:^| )(?:\(another) \(role)|\(role) (?:\(another)|(?:no |number |رقم )?\(numbered))|\(whoApplies) (?:ال)?(?:مشارك|مشترك)ه?|contact (?:[2-9]|[bc]))(?: |$)"
    }()
    /// The one to call about something: «شخص الاتصال», "Billing contact".
    private static let contactPerson = "(^| )((?:ال)?شخص (?:ال|لل)?(?:اتصال|تواصل)|(?:billing|invoice|invoices|payroll|salary) contact)( |$)"
    /// People a form is named after without being about them: "Doctor visit
    /// form", «طلب إجازة - المدير المباشر», «تسجيل مراجع» (a clinic's word for
    /// who comes to it).
    private static let ofTheOffice = list("""
        manager supervisor director doctor physician nurse teacher مدير مشرف طبيب ممرض معلم مدرس مراجع
        """)
    /// What a form calls itself, and the places forms come from.
    private static let formWords = list("""
        form application request registration enrolment enrollment admission visit questionnaire survey permit pass نموذج
        استماره طلب تسجيل زياره استبيان تصريح سجل
        """)
    private static let placeWords = list("clinic hospital centre center عياده مستشفي مجمع مركز مستوصف")
    private static let staff = list("employee staff موظف موظفه")
    private static let counters = list("reception counter hr office استقبال اداره موارد")
    private static let approval = "(^| )(approval|approve|authori[sz]ation|recommendation|(?:ال)?(?:موافقه|اعتماد|توصيه|تزكيه))( |$)"
    /// "Application received by", "To be completed by the office": not
    /// "received by 5 March", nor "completed by hand".
    private static let doneBy: String =
        #"(?:^| )(?:received|approved|issued|verified|reviewed|checked|processed|authori[sz]ed|endorsed|completed|filled|for use)(?: in| out)? by(?: "#
        + #"(?!\d|the end|hand|cheque|check|cash|card|bank transfer|post|mail|e mail|email|fax|courier|"#
        + #"phone|january|february|march|april|may|june|july|august|september|october|november|december|"#
        + #"sunday|monday|tuesday|wednesday|thursday|friday|saturday)(.+))?$|(?:^| )من قبل (.+)$"#
    private static let forUse = #"(?:^| )(?:use only|for (?:\S+ ){1,2}use|(?:official|office|internal) use)(?: |$)|(?:^| )(?:ل|لل|ال)?(?:استخدام|استعمال) |(?:^| )خاصه? ب"#
    private static let filler = selves.union(["your", "my", "personal", "شخصي", "شخصيه"])
    /// What may stand beside "name", or a bare "ID number", and leave it the
    /// person's own. Those words name anything at all — a project, a file,
    /// an order — so there it is not enough that no other person is named.
    private static let plain = list("""
        name full complete legal official your my own the of a an in as per on and or with to is it i s be must for
        this english arabic latin language print printed block capital letters please enter write type fill here
        optional required mandatory employee staff applicant candidate customer client member participant student
        patient visitor guest traveller traveler passenger trainee current present requester requestor undersigned
        holder person personal individual mr mrs ms miss dr three four triple quadruple parts shown appears appearing
        written stated given same exactly match matches matching id identity passport card iqama national residence
        document signature sign title number no digit digits text field txt fld form page input box value اسم اسمك كامل
        كامله ثنائي ثلاثي رباعي خماسي موظف موظفه متقدم متقدمه مقدم طلب صاحب صاحبه طالب طالبه عميل عميله مريض مريضه زائر
        ضيف متدرب مرشح عضو مشترك مشارك مسافر موقع ادناه سيد سيده استاذ استاذه حالي حاليه شخص شخصي شخصيه رسمي كما حسب في
        وفق وفقا طبقا هو هي مدون مكتوب من علي او و لغه عربي عربيه انجليزي انجليزيه عربيه خط واضح يرجي كتابه ادخل اكتب
        هويه اقامه جواز سفر بطاقه وطنيه احوال رقم توقيع اختياري مطلوب
        """)

    /// Every phrase below, the longest first.
    private static let phrases: [(detail: FormDetail, phrase: String)] = {
        var all: [(detail: FormDetail, phrase: String)] = []
        for (detail, phrases) in words {
            for phrase in phrases { all.append((detail, phrase)) }
        }
        let order = all.indices.sorted { a, b in
            let (x, y) = (all[a].phrase.count, all[b].phrase.count)
            return x == y ? a < b : x > y
        }
        return order.map { all[$0] }
    }()

    /// Those a heading may hold and still be about anybody are left out.
    private static let phrasesByFirstWord: [(first: Substring, phrase: String)] = phrases.compactMap { _, phrase in
        guard !["beneficiary", "account holder", "اسم المستفيد"].contains(phrase), let first = phrase.split(separator: " ").first else { return nil }
        return (first, phrase)
    }

    /// Words that mean a detail, written as `labelKey` writes them.
    private static let words: [(FormDetail, [String])] = [
        (.nameEnglish, [
            "english name", "name in english", "الاسم بالانجليزي", "الاسم بالانجليزيه", "الاسم باللغه الانجليزيه",
            "full name english",
        ]),
        (.nameArabic, [
            "arabic name", "name in arabic", "الاسم بالعربي", "الاسم بالعربيه", "الاسم باللغه العربيه",
        ]),
        (.nationalID, [
            "رقم الهويه", "الهويه الوطنيه", "رقم الاقامه", "رقم الهويه الاقامه", "رقم الهويه الوطنيه", "رقم السجل المدني",
            "السجل المدني", "رقم الهويه او الاقامه", "هويه", "الهويه", "اقامه", "iqama", "iqama no", "iqama number",
            "national id", "national id number", "national id no", "id number", "id no", "id iqama", "saudi id",
            "saudi id number", "resident id", "resident id number", "بطاقه الاحوال", "رقم بطاقه الاحوال", "civil id",
            "nationalid", "idnumber",
        ]),
        (.passportExpiry, [
            "passport expiry", "passport expiration", "expiry of passport", "passport expiry date", "passport valid until",
            "تاريخ انتهاء الجواز", "انتهاء الجواز", "تاريخ انتهاء جواز السفر", "انتهاء جواز السفر", "صلاحيه الجواز",
            "صلاحيه جواز السفر",
        ]),
        (.passportNo, [
            "passport", "passport no", "passport number", "جواز", "الجواز", "رقم الجواز", "جواز السفر", "رقم جواز السفر",
        ]),
        (.nationality, [
            "nationality", "الجنسيه", "جنسيه", "جنسيتك",
        ]),
        (.dateOfBirth, [
            "date of birth", "birth date", "birthdate", "birthday", "dob", "d o b", "تاريخ الولاده", "تاريخ الميلاد",
            "تاريخ ميلاد", "تاريخ ميلادك", "الميلاد",
        ]),
        (.otherPhone, [
            "other phone", "other mobile", "alternative phone", "alternative mobile", "alternative number",
            "alternate phone", "alternate mobile", "alternate number", "secondary phone", "secondary mobile",
            "second phone", "second mobile", "mobile 2", "mobile number 2", "mobile no 2", "phone 2", "phone number 2",
            "phone no 2", "work phone", "work phone number", "work telephone", "work mobile", "phone work", "office phone",
            "office phone number", "office telephone", "phone office", "business phone", "هاتف العمل", "رقم هاتف العمل",
            "جوال العمل", "هاتف المكتب", "رقم هاتف المكتب", "هاتف اخر", "رقم هاتف اخر", "جوال اخر", "رقم جوال اخر",
            "جوال بديل", "رقم جوال بديل", "هاتف بديل", "رقم بديل", "الجوال الثاني", "رقم الجوال الثاني", "رقم الجوال 2",
            "الجوال 2", "جوال 2",
        ]),
        (.phone, [
            "mobile", "mobile number", "mobile no", "cell", "cell phone", "contact number", "contact no", "phone",
            "phone number", "phone no", "telephone", "tel", "جوال", "الجوال", "رقم الجوال", "جوالك", "رقم جوالك",
            "رقم جوال", "هاتف", "رقم الهاتف", "الهاتف", "رقم التواصل", "رقم الاتصال", "الهاتف المحمول",
            "رقم الهاتف المحمول", "موبايل", "الموبايل", "رقم الموبايل", "تلفون", "التلفون", "رقم التلفون", "تليفون",
            "التليفون", "رقم التليفون", "mob", "mob no", "whatsapp", "whatsapp number", "whatsapp no", "واتساب", "الواتساب",
            "رقم الواتساب", "واتس اب", "رقم الواتس اب",
        ]),
        (.email, [
            "email", "e mail", "email address", "e mail address", "mail address", "work email", "work e mail",
            "business email", "business e mail", "بريد", "بريدك", "بريدك الالكتروني", "بريد العمل",
            "البريد الالكتروني للعمل", "البريد", "البريد الالكتروني", "بريد الكتروني", "الايميل", "ايميل",
        ]),
        (.jobTitle, [
            "job title", "jobtitle", "position", "occupation", "designation", "profession", "المسمي الوظيفي", "الوظيفه",
            "المهنه", "مسمي الوظيفه",
        ]),
        (.employeeNo, [
            "employee no", "employee number", "employee id", "staff id", "staff no", "staff number", "badge number",
            "الرقم الوظيفي", "رقم الموظف",
        ]),
        (.employer, [
            "employer", "company", "company name", "organization", "organisation", "place of work", "جهه العمل",
            "اسم الشركه", "الشركه", "المنشاه", "اسم المنشاه", "مكان العمل", "اسم جهه العمل",
        ]),
        (.crNumber, [
            "commercial registration", "commercial registration number", "commercial registration no", "cr no", "cr number",
            "cr", "السجل التجاري", "رقم السجل التجاري", "رقم السجل",
        ]),
        (.vatNumber, [
            "vat", "vat number", "vat no", "tax number", "tax id", "trn", "الرقم الضريبي", "رقم ضريبه القيمه المضافه",
            "الرقم الضريبي للمنشاه",
        ]),
        (.building, [
            "building", "building no", "building number", "رقم المبني", "المبني",
        ]),
        (.street, [
            "street", "street name", "الشارع", "اسم الشارع",
        ]),
        (.district, [
            "district", "neighborhood", "neighbourhood", "الحي", "اسم الحي",
        ]),
        (.city, [
            "city", "town", "المدينه", "مدينه",
        ]),
        (.postcode, [
            "postal code", "postcode", "post code", "zip", "zip code", "الرمز البريدي",
        ]),
        (.additional, [
            "additional number", "additional no", "الرقم الاضافي",
        ]),
        (.address, [
            "address", "مقر السكن", "محل السكن", "مكان السكن", "العنوان", "عنوان", "عنوانك", "العنوان الوطني",
            "national address",
        ]),
        (.iban, [
            "iban", "iban number", "iban no", "ايبان", "الايبان", "رقم الايبان", "رقم الايبان الدولي", "رقم الحساب البنكي",
            "رقم الحساب", "رقم الحساب الدولي", "account number", "account no",
        ]),
        (.accountHolder, [
            "account holder", "account name", "beneficiary", "اسم صاحب الحساب", "اسم صاحب الحساب البنكي", "اسم المستفيد",
        ]),
        (.bank, [
            "bank", "bank name", "البنك", "اسم البنك",
        ]),
    ]
}
