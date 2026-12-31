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
        var rest = " \(key) "
        if otherPhrases.contains(where: { rest.contains(" \($0) ") }) { return .other }
        var found: [(detail: FormDetail, phrase: String)] = []
        for (detail, phrase) in phrases where rest.contains(" \(phrase) ") {
            found.append((detail, phrase))
            // A bar, so that words either side of it do not come to read as a phrase.
            rest = rest.replacingOccurrences(of: " \(phrase) ", with: " | ")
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

        let ofAPaper = left.contains { bare($0).contains(where: particulars.contains) }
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

    /// A label as it is compared: no tashkeel or tatweel, one form of alef,
    /// yaa and taa marbuta, lower case, words only.
    static func labelKey(_ label: String) -> String {
        var out = ""
        for scalar in label.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.prefix(400) {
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
        !["ام", "اب", "اخ", "ابو"].contains(word) && bare(word).contains(where: others.contains)
    }

    private static func isPlain(_ word: String) -> Bool {
        word.count == 1 || word.allSatisfy(\.isNumber) || bare(word).contains(where: plain.contains)
    }

    private static func list(_ words: String) -> Set<String> {
        Set(words.split(whereSeparator: \.isWhitespace).map(String.init))
    }

    private static let nameWords: Set<String> = ["name", "fullname", "اسم", "اسمك"]
    private static let nameParts: Set<String> = ["first", "last", "middle", "family", "sur", "given", "second",
                                                 "الاول", "الاخير", "الاوسط", "العائله", "الثاني", "الثالث"]
    private static let hijri: Set<String> = ["hijri", "ah", "هجري", "هجريه", "بالهجري", "بالهجريه", "ه", "هـ"]
    private static let expiry: Set<String> = ["expiry", "expiration", "expire", "expires", "valid", "validity", "انتهاء", "صلاحيه"]
    private static let asIn = list("""
        as per in on كما حسب في وفق وفقا طبقا
        """)
    /// People and bodies other than the person filling the form in: a detail
    /// asked for beside one of these is theirs.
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
    /// The same, in more than one word.
    private static let otherPhrases = ["contact person", "person to contact", "next of kin", "صاحب العمل", "رب العمل", "رب الاسره"]
    /// Words that say a date, a place or a paper's own particulars is asked
    /// for, not the number or name itself.
    private static let particulars = list("""
        expiry expiration expires expire valid validity issue issued issuance issuing date place country birth تاريخ
        انتهاء اصدار صدور مصدر صلاحيه مكان محل بلد جهه دوله ميلاد
        """)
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
            "national id", "national id number", "national id no", "id number", "id no", "id iqama", "civil id",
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
            "nationality", "الجنسيه", "جنسيه",
        ]),
        (.dateOfBirth, [
            "date of birth", "birth date", "birthdate", "birthday", "dob", "تاريخ الميلاد", "الميلاد",
        ]),
        (.otherPhone, [
            "other phone", "alternative phone", "work phone", "هاتف العمل", "هاتف اخر",
        ]),
        (.phone, [
            "mobile", "mobile number", "mobile no", "cell", "cell phone", "contact number", "contact no", "phone",
            "phone number", "phone no", "telephone", "tel", "جوال", "الجوال", "رقم الجوال", "هاتف", "رقم الهاتف", "الهاتف",
            "رقم التواصل", "رقم الاتصال", "الهاتف المحمول", "رقم الهاتف المحمول", "موبايل",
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
            "address", "العنوان", "العنوان الوطني", "national address",
        ]),
        (.iban, [
            "iban", "iban number", "iban no", "ايبان", "الايبان", "رقم الايبان", "رقم الايبان الدولي", "رقم الحساب البنكي",
            "رقم الحساب", "رقم الحساب الدولي", "account number", "account no",
        ]),
        (.accountHolder, [
            "account holder", "account name", "beneficiary", "اسم صاحب الحساب", "اسم المستفيد",
        ]),
        (.bank, [
            "bank", "bank name", "البنك", "اسم البنك",
        ]),
    ]
}
