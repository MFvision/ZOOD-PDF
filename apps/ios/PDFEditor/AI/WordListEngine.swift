import Foundation

/// Autofill without a model: the words printed beside a field say which
/// detail it asks for, and whose, from lists in Arabic and English — the
/// desktop's (`packages/ui/src/ai/profile/wallet.ts`; a word or a rule changed
/// there is changed here too). It answers for the fields only; it writes
/// nothing and guesses nothing.
struct WordListEngine: AIEngine {
    let name = ""

    func reply(instructions: String, prompt: String) async throws -> String {
        throw AIEngineError.unavailable(.needsModel)
    }

    func assign(fields: [FieldDescription], profileKeys: [ProfileKey], documentText: String) async throws -> [FieldAssignment] {
        fields.compactMap { field in
            guard let key = Self.key(for: field, among: profileKeys) else { return nil }
            return FieldAssignment(field: field.name, profileKey: key, documentQuote: nil)
        }
    }

    /// The detail of the person's own a field asks for, by the words beside
    /// it, its hint, then its own name in the file (`fullName`, `mobile_no`):
    /// many forms print no label a program can pair with the box. Words that
    /// ask for something else are believed over the box's name.
    static func key(for field: FieldDescription, among keys: [ProfileKey]) -> ProfileKey? {
        let readings = readings(of: field)
        if readings.contains(.other) { return nil }
        guard case let .detail(target)? = readings.first(where: { $0 != .unknown }), let key = target.profileKey else { return nil }
        if keys.contains(key) { return key }
        // The other language's name when only that one is filled in.
        if key == .nameArabic, keys.contains(.nameEnglish) { return .nameEnglish }
        if key == .nameEnglish, keys.contains(.nameArabic) { return .nameArabic }
        return nil
    }

    /// Whether any of a field's words names somebody else: a box labelled
    /// "Phone" and named `emergency_phone` is not the person's.
    static func isSomebodyElses(_ field: FieldDescription) -> Bool {
        readings(of: field).contains(.other)
    }

    private static func readings(of field: FieldDescription) -> [Reading] {
        let ownName = field.name.replacingOccurrences(of: #"([\p{Ll}])([\p{Lu}])"#, with: "$1 $2", options: .regularExpression)
        return [field.label, field.hint, ownName].filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.map(read)
    }

    /// What a label can ask for. The profile here keeps fewer than the desktop's.
    enum Target: Equatable, Sendable {
        case nameEn, nameAr, nationalId, passportExpiry, passportNo, nationality,
            birthDate, phone2, phone, email, jobTitle, employeeNo, employer,
            crNumber, vatNumber, addressBuilding, addressStreet, addressDistrict,
            addressCity, addressPostcode, addressAdditional, address, iban,
            bankHolder, bankName

        /// Nil for a known detail the profile has no place for: its box must
        /// not take another detail's value.
        var profileKey: ProfileKey? {
            switch self {
            case .nameEn: .nameEnglish
            case .nameAr: .nameArabic
            case .nationalId: .nationalID
            case .birthDate: .dateOfBirth
            case .phone: .phone
            case .email: .email
            case .employer: .employer
            case .address: .address
            case .iban: .iban
            default: nil
            }
        }
    }

    enum Reading: Equatable, Sendable {
        /// The person's own.
        case detail(Target)
        /// It names somebody or something else, whose detail it is.
        case other
        /// It holds a word of ours, but asks for something else or for the name of something not known.
        case unsure
        case unknown
    }

    /// Reads a label: the known phrases in it, the longest first, then what
    /// is left of it, which decides whose detail is asked for. A field left
    /// empty costs a moment; one filled with the wrong person's details may
    /// be sent.
    static func read(_ label: String) -> Reading {
        let key = labelKey(label)
        if key.isEmpty { return .unknown }
        var rest = " \(key) "
        if otherPhrases.contains(where: { rest.contains(" \($0) ") }) { return .other }
        var found: [(target: Target, phrase: String)] = []
        for (target, phrase) in phrases where rest.contains(" \(phrase) ") {
            found.append((target, phrase))
            // A bar, so that words either side of it do not come to read as a phrase.
            rest = rest.replacingOccurrences(of: " \(phrase) ", with: " | ", options: .literal)
        }
        let left = rest.split(separator: " ").map(String.init).filter { $0 != "|" }
        func any(_ words: Set<String>) -> Bool { left.contains { bare($0).contains(where: words.contains) } }
        let plain = left.allSatisfy(isPlain)
        let named = any(nameWords)
        // A part of the name: the profile holds the whole.
        if named, key.split(separator: " ").contains(where: { nameParts.contains(String($0)) }) { return .unsure }
        if left.contains(where: isOther) { return .other }

        let asName = Reading.detail(hasArabic(label) ? .nameAr : .nameEn)
        guard let best = found.first else { return !named ? .unknown : plain ? asName : .unsure }
        func has(_ target: Target) -> Bool { found.contains { $0.target == target } }

        if named, has(.nationalId) || has(.passportNo) { return any(asIn) && plain ? asName : .unsure }
        if named, [.phone, .phone2, .email].contains(best.target) { return .unsure }
        let particular = any(particulars)
        if has(.birthDate) {
            // Kept as a Gregorian date: it is not the answer to a Hijri one.
            if left.contains(where: { hijri.contains(bare($0).last ?? "") }) { return .unsure }
            // The place of birth, not the day.
            let when = left.contains { bare($0).contains("تاريخ") || $0 == "date" }
            return (particular && !when) || found.contains { addressParts.contains($0.target) } ? .unsure : .detail(.birthDate)
        }
        if has(.passportExpiry) { return .detail(.passportExpiry) }
        if has(.employer), found.count > 1 {
            if let kept = found.first(where: { ofTheCompany.contains($0.target) }), !particular, plain { return .detail(kept.target) }
            return found.allSatisfy { $0.target == .employer } && plain ? .detail(.employer) : .unsure
        }
        if has(.bankName), found.contains(where: { ![.bankName, .bankHolder, .iban].contains($0.target) }) { return .unsure }
        if best.target == .passportNo, any(expiry) { return .detail(.passportExpiry) }
        if particular { return .unsure }
        if vague.contains(best.phrase) || heads.contains(best.target), !plain { return .unsure }
        return .detail(best.target)
    }

    // MARK: - Words

    private static func hasArabic(_ text: String) -> Bool {
        text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
    }

    /// A word as it is looked up: without the Arabic letters joined to its
    /// front («وللمدير» is «مدير»), or an English plural's s.
    private static func bare(_ word: String) -> [String] {
        var out = [word]
        if hasArabic(word) {
            var w = word
            for start in ["و", "ب", "ك"] where w.hasPrefix(start + "ال") { w.removeFirst() }
            if w.hasPrefix("ولل") { w.removeFirst() }
            if w.hasPrefix("لل") || w.hasPrefix("ال") { w.removeFirst(2) }
            out.append(w)
            // «والدك», «زوجته»: theirs, whoever it is said to.
            if w.count > 4 {
                if let end = ["كم", "هم", "ها", "ك", "ه", "ي"].first(where: w.hasSuffix) { w.removeLast(end.count) }
                out.append(w)
            }
        } else if word.count > 3, word.hasSuffix("s") {
            out.append(String(word.dropLast()))
        }
        return out
    }

    private static func isOther(_ word: String) -> Bool {
        !needsThe.contains(word) && bare(word).contains(where: others.contains)
    }

    private static func isPlain(_ word: String) -> Bool {
        word.count == 1 || word.allSatisfy(\.isNumber) || bare(word).contains(where: plainWords.contains)
    }

    /// The yaa without dots, or the Persian one, and a hamza after it are ئ, as
    /// a file can store it. Unicode's own forms join the other letters, not
    /// these (`join_two_part_letters` in the engine).
    static func joinedLetters(_ text: String) -> String {
        text.replacingOccurrences(of: "[\\u0649\\u06CC]([\\u064B-\\u0652\\u0670]*)\\u0654", with: "\u{0626}$1", options: .regularExpression)
    }

    /// A label as it is compared: no tashkeel or tatweel, one form of alef,
    /// yaa and taa marbuta, lower case, words only.
    static func labelKey(_ label: String) -> String {
        var out = ""
        for scalar in joinedLetters(label).precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.prefix(400) {
            switch scalar.value {
            case 0x064B...0x065F, 0x0670, 0x0640: continue
            case 0x0622, 0x0623, 0x0625, 0x0671: out.unicodeScalars.append("ا")
            case 0x0649: out.unicodeScalars.append("ي")
            case 0x0629: out.unicodeScalars.append("ه")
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

    private static func list(_ words: String) -> Set<String> {
        Set(words.split(whereSeparator: \.isWhitespace).map(String.init))
    }

    /// People and bodies other than the person filling the form in.
    private static let others = list("""
        manager supervisor boss director head chief father mother parent guardian spouse husband wife son daughter
        child children kid dependent dependant brother sister sibling relative kin emergency guarantor sponsor kafeel
        witness referee partner approver approved reviewer reviewed verified doctor physician nurse teacher landlord
        lessor tenant lessee buyer seller owner agent representative delegate deputy lawyer attorney officer signatory
        companion escort heir inheritor donor supplier vendor contractor subcontractor manufacturer consultant
        distributor school university college hospital clinic insurance insurer department branch project product item
        party previous former last old مدير مشرف رئيس مسؤول مسئول والد والده والدين اب ابو ام اخ اخت زوج زوجه زوجت ابن
        ابنه ابناء اولاد طفل اطفال قريب اقارب اقرب معال معالين مرافق مرافقين تابع تابعين طوارئ طواري كفيل ضامن شاهد
        شهود شريك وكيل ولي وصي وريث مستفيد معتمد مراجع مفوض مخول مندوب ممثل نائب محامي محام طبيب ممرض معلم مدرس مؤجر
        موجر مستاجر مالك بائع مشتري مورد موردين مقاول استشاري موزع مصنع مدرسه جامعه مستشفي عياده تامين قسم اداره فرع
        مشروع منتج صنف طرف سابق سابقه قديم قديمه
        """)
    /// «ام» is also "or", «اب» a month and «اخ» short: a relative only with «ال» before them.
    private static let needsThe: Set<String> = ["ام", "اب", "اخ", "ابو"]
    private static let otherPhrases = ["contact person", "person to contact", "next of kin", "صاحب العمل", "رب العمل", "رب الاسره"]
    /// Words that ask for a date, a place or a paper's own particulars, not the number or name itself.
    private static let particulars = list("""
        expiry expiration expires expire valid validity issue issued issuance issuing date place country birth تاريخ
        انتهاء اصدار صدور مصدر صلاحيه مكان محل بلد جهه دوله ميلاد
        """)
    /// What may stand beside "name", or a bare "ID number", and leave it the person's own.
    private static let plainWords = list("""
        name full complete legal official your my own the of a an in as per on and or with to is it i s be must for
        this english arabic latin language print printed block capital letters please enter write type fill here
        optional required mandatory employee staff applicant candidate customer client member participant student
        patient visitor guest traveller traveler passenger trainee current present requester requestor undersigned
        holder person personal individual mr mrs ms miss dr three four triple quadruple parts shown appears appearing
        written stated given same exactly match matches matching id identity passport card iqama national residence
        document signature sign title number no digit digits text field txt fld form page input box value اسم اسمك
        كامل كامله ثنائي ثلاثي رباعي خماسي موظف موظفه متقدم متقدمه مقدم طلب صاحب صاحبه طالب طالبه عميل عميله مريض
        مريضه زائر ضيف متدرب مرشح عضو مشترك مشارك مسافر موقع ادناه سيد سيده استاذ استاذه حالي حاليه شخص شخصي شخصيه
        رسمي كما حسب في وفق وفقا طبقا هو هي مدون مكتوب من علي او و لغه عربي عربيه انجليزي انجليزيه عربيه خط واضح يرجي
        كتابه ادخل اكتب هويه اقامه جواز سفر بطاقه وطنيه احوال رقم توقيع اختياري مطلوب
        """)
    private static let heads: [Target] = [.employer, .bankName, .jobTitle]
    private static let ofTheCompany: [Target] = [.crNumber, .vatNumber, .jobTitle, .employeeNo]
    private static let addressParts: [Target] = [.addressBuilding, .addressStreet, .addressDistrict, .addressCity, .addressPostcode, .addressAdditional, .address]
    private static let vague: Set<String> = ["id number", "id no", "idnumber"]
    private static let nameWords: Set<String> = ["name", "fullname", "اسم", "اسمك"]
    private static let nameParts = list("first last middle family sur given second الاول الاخير الاوسط العائله الثاني الثالث")
    /// "Name as in passport", «الاسم حسب الهوية»: the paper says how the name is written.
    private static let asIn = list("as per in on كما حسب في وفق وفقا طبقا")
    private static let hijri = list("hijri ah هجري هجريه بالهجري بالهجريه ه")
    private static let expiry = list("expiry expiration expire expires valid validity انتهاء صلاحيه")

    /// Every phrase below, the longest first.
    private static let phrases: [(target: Target, phrase: String)] = words
        .flatMap { entry in entry.1.map { (target: entry.0, phrase: $0) } }
        .enumerated()
        .sorted { ($1.element.phrase.count, $0.offset) < ($0.element.phrase.count, $1.offset) }
        .map(\.element)

    private static let words: [(Target, [String])] = [
        (.nameEn, [
            "english name", "name in english", "الاسم بالانجليزي", "الاسم بالانجليزيه", "الاسم باللغه الانجليزيه",
            "full name english",
        ]),
        (.nameAr, [
            "arabic name", "name in arabic", "الاسم بالعربي", "الاسم بالعربيه", "الاسم باللغه العربيه",
        ]),
        (.nationalId, [
            "رقم الهويه", "الهويه الوطنيه", "رقم الاقامه", "رقم الهويه الاقامه", "رقم الهويه الوطنيه", "رقم السجل المدني",
            "السجل المدني", "رقم الهويه او الاقامه", "هويه", "الهويه", "اقامه", "iqama", "iqama no", "iqama number",
            "national id", "national id number", "national id no", "id number", "id no", "id iqama", "civil id",
            "nationalid", "idnumber",
        ]),
        (.passportExpiry, [
            "passport expiry", "passport expiration", "expiry of passport", "passport expiry date",
            "passport valid until", "تاريخ انتهاء الجواز", "انتهاء الجواز", "تاريخ انتهاء جواز السفر",
            "انتهاء جواز السفر", "صلاحيه الجواز", "صلاحيه جواز السفر",
        ]),
        (.passportNo, [
            "passport", "passport no", "passport number", "جواز", "الجواز", "رقم الجواز", "جواز السفر", "رقم جواز السفر",
        ]),
        (.nationality, [
            "nationality", "الجنسيه", "جنسيه",
        ]),
        (.birthDate, [
            "date of birth", "birth date", "birthdate", "birthday", "dob", "تاريخ الميلاد", "الميلاد",
        ]),
        (.phone2, [
            "other phone", "alternative phone", "work phone", "هاتف العمل", "هاتف اخر",
        ]),
        (.phone, [
            "mobile", "mobile number", "mobile no", "cell", "cell phone", "contact number", "contact no", "phone",
            "phone number", "phone no", "telephone", "tel", "جوال", "الجوال", "رقم الجوال", "هاتف", "رقم الهاتف",
            "الهاتف", "رقم التواصل", "رقم الاتصال", "الهاتف المحمول", "رقم الهاتف المحمول", "موبايل",
        ]),
        (.email, [
            "email", "e mail", "email address", "e mail address", "mail address", "البريد", "البريد الالكتروني",
            "بريد الكتروني", "الايميل", "ايميل",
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
            "commercial registration", "commercial registration number", "commercial registration no", "cr no",
            "cr number", "cr", "السجل التجاري", "رقم السجل التجاري", "رقم السجل",
        ]),
        (.vatNumber, [
            "vat", "vat number", "vat no", "tax number", "tax id", "trn", "الرقم الضريبي", "رقم ضريبه القيمه المضافه",
            "الرقم الضريبي للمنشاه",
        ]),
        (.addressBuilding, [
            "building", "building no", "building number", "رقم المبني", "المبني",
        ]),
        (.addressStreet, [
            "street", "street name", "الشارع", "اسم الشارع",
        ]),
        (.addressDistrict, [
            "district", "neighborhood", "neighbourhood", "الحي", "اسم الحي",
        ]),
        (.addressCity, [
            "city", "town", "المدينه", "مدينه",
        ]),
        (.addressPostcode, [
            "postal code", "postcode", "post code", "zip", "zip code", "الرمز البريدي",
        ]),
        (.addressAdditional, [
            "additional number", "additional no", "الرقم الاضافي",
        ]),
        (.address, [
            "address", "العنوان", "العنوان الوطني", "national address",
        ]),
        (.iban, [
            "iban", "iban number", "iban no", "ايبان", "الايبان", "رقم الايبان", "رقم الايبان الدولي",
            "رقم الحساب البنكي", "رقم الحساب", "رقم الحساب الدولي", "account number", "account no",
        ]),
        (.bankHolder, [
            "account holder", "account name", "beneficiary", "اسم صاحب الحساب", "اسم المستفيد",
        ]),
        (.bankName, [
            "bank", "bank name", "البنك", "اسم البنك",
        ]),
    ]
}
