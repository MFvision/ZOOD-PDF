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

    fileprivate var isOfABank: Bool { [.iban, .accountHolder, .bank].contains(self) }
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
        let isForm = first.contains { holds(formWords, $0.main) }
        if !isForm, !first.contains(where: { holds(placeWords, $0.main) }) { return .notATitle }
        if first.contains(where: { !holds(formWords, $0.main) && !holds(placeWords, $0.main) && namesAnotherPerson($0.words.joined(separator: " ")) }) {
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
            holds(staff, phrase.main) && phrase.words.contains { holds(formWords, $0) || holds(placeWords, $0) || holds(counters, $0) }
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

    /// Whether a heading says whose or what details follow and names something
    /// this does not know: "Nanny details", «بيانات القرطاس». What is under it
    /// may be about them.
    static func headsAnUnknown(_ text: String) -> Bool {
        let key = labelKey(text)
        guard matches(key, "(^| )(details|detail|information|info|data|particulars|بيانات|معلومات)( |$)") else { return false }
        var rest = " \(key) "
        for (_, phrase) in phrases { rest = rest.replacingOccurrences(of: " \(phrase) ", with: " | ") }
        return rest.split(separator: " ").map(String.init).contains { word in
            word != "|" && word != "particulars" && !isPlain(word) && !inContext(word) && !holds(parts, word) && !holds(formWords, word)
        }
    }

    /// A label as it is compared: no tashkeel or tatweel, one form of alef,
    /// yaa and taa marbuta, one of the digits («المتقدم ٢» was read as the
    /// first applicant), lower case, words only.
    static func labelKey(_ label: String) -> String {
        var out = ""
        for scalar in label.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.prefix(400) {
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
            if w.count > 4, let ending = ["ها", "كم", "هم", "ك", "ه", "ي"].first(where: w.hasSuffix) {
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
    /// الثاني», «الطرف ب». The first is the person. Not the start of
    /// "Applicant e-mail" or "Applicant D.O.B.", nor of "(10 digits)".
    private static let oneOfSeveral: String = {
        func oneOf(_ words: String) -> String { words.split(whereSeparator: \.isWhitespace).joined(separator: "|") }
        let role = "(?:\(oneOf(selfEnglish))|party|person|(?:ال|لل)?(?:\(oneOf(selfArabic))|شخص|طرف))"
        let another = "(?:co|joint|other|another|additional|second|secondary|third|fourth|fifth|2nd|3rd|4th|5th|(?:ال)?(?:ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه|خامس|خامسه|اخر|اخري|اضافي|اضافيه))"
        let numbered = "(?:0*(?:[2-9]|[1-9][0-9])(?! (?:digits?|characters?|ارقام|رقما|خانات|خانه|حرف))|two|three|four|ii|iii|iv|[bcfgh]|d(?! o b)|e(?! mail)|[بجد])"
        return "(?:^| )(?:\(another) \(role)|\(role) (?:\(another)|(?:no |number |رقم )?\(numbered))|contact (?:[2-9]|[bc]))(?: |$)"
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
        form application request registration enrolment enrollment admission visit questionnaire survey permit نموذج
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
