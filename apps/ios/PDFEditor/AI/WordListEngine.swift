import Foundation

/// Autofill without a model: the words printed beside a field say which
/// detail it asks for, from a list in Arabic and English — the desktop's
/// (`packages/ui/src/ai/profile/wallet.ts`; a word added there belongs here
/// too). It answers for the fields only; it writes nothing and guesses nothing.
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

    /// The detail a field asks for, by the words beside it, then by its own
    /// name in the file (`fullName`, `mobile_no`): many forms print no label
    /// a program can pair with the box.
    static func key(for field: FieldDescription, among keys: [ProfileKey]) -> ProfileKey? {
        let ownName = field.name.replacingOccurrences(of: #"(\p{Ll})(\p{Lu})"#, with: "$1 $2", options: .regularExpression)
        for words in [field.label, ownName] {
            switch meaning(of: words) {
            case .unknown: continue
            // A known detail the profile has no place for (a passport
            // number): its box must not take another detail's value.
            case .notKept: return nil
            case let .detail(key):
                if keys.contains(key) { return key }
                // The other language's name when only that one is filled in.
                if key == .nameArabic, keys.contains(.nameEnglish) { return .nameEnglish }
                if key == .nameEnglish, keys.contains(.nameArabic) { return .nameArabic }
                return nil
            }
        }
        return nil
    }

    enum Meaning: Equatable {
        case detail(ProfileKey)
        case notKept
        case unknown
    }

    /// The longest listed word found in the label as whole words.
    static func meaning(of label: String) -> Meaning {
        let key = labelKey(label)
        if key.isEmpty { return .unknown }
        let padded = " \(key) "
        var best: (meaning: Meaning, length: Int)?
        for (meaning, words) in words {
            for word in words where word.count > (best?.length ?? 0) && padded.contains(" \(word) ") {
                best = (meaning, word.count)
            }
        }
        if let best { return best.meaning }
        if ["name", "full name", "الاسم", "اسم"].contains(where: { padded.contains(" \($0) ") }) {
            return .detail(label.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } ? .nameArabic : .nameEnglish)
        }
        return .unknown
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

    private static let words: [(Meaning, [String])] = [
        (.detail(.nameEnglish), [
            "english name", "name in english", "الاسم بالانجليزي", "الاسم بالانجليزيه", "الاسم باللغه الانجليزيه",
            "full name english",
        ]),
        (.detail(.nameArabic), [
            "arabic name", "name in arabic", "الاسم بالعربي", "الاسم بالعربيه", "الاسم باللغه العربيه",
        ]),
        (.detail(.nationalID), [
            "رقم الهويه", "الهويه الوطنيه", "رقم الاقامه", "رقم الهويه الاقامه", "رقم الهويه الوطنيه", "رقم السجل المدني",
            "السجل المدني", "رقم الهويه او الاقامه", "هويه", "الهويه", "اقامه", "iqama", "iqama no", "iqama number",
            "national id", "national id number", "national id no", "id number", "id no", "id iqama", "civil id", "nationalid",
            "idnumber",
        ]),
        (.notKept, [
            "passport expiry", "passport expiration", "expiry of passport", "تاريخ انتهاء الجواز", "انتهاء الجواز",
        ]),
        (.notKept, [
            "passport", "passport no", "passport number", "جواز", "الجواز", "رقم الجواز", "جواز السفر", "رقم جواز السفر",
        ]),
        (.notKept, [
            "nationality", "الجنسيه", "جنسيه",
        ]),
        (.detail(.dateOfBirth), [
            "date of birth", "birth date", "birthdate", "birthday", "dob", "تاريخ الميلاد", "الميلاد",
        ]),
        (.notKept, [
            "other phone", "alternative phone", "work phone", "هاتف العمل", "هاتف اخر",
        ]),
        (.detail(.phone), [
            "mobile", "mobile number", "mobile no", "cell", "cell phone", "contact number", "contact no", "phone",
            "phone number", "phone no", "telephone", "tel", "جوال", "الجوال", "رقم الجوال", "هاتف", "رقم الهاتف", "الهاتف",
            "رقم التواصل", "رقم الاتصال", "الهاتف المحمول", "رقم الهاتف المحمول", "موبايل",
        ]),
        (.detail(.email), [
            "email", "e mail", "email address", "e mail address", "mail address", "البريد", "البريد الالكتروني", "بريد الكتروني",
            "الايميل", "ايميل",
        ]),
        (.notKept, [
            "job title", "jobtitle", "position", "occupation", "designation", "profession", "المسمي الوظيفي", "الوظيفه",
            "المهنه", "مسمي الوظيفه",
        ]),
        (.notKept, [
            "employee no", "employee number", "employee id", "staff id", "staff no", "staff number", "badge number",
            "الرقم الوظيفي", "رقم الموظف",
        ]),
        (.detail(.employer), [
            "employer", "company", "company name", "organization", "organisation", "place of work", "جهه العمل", "اسم الشركه",
            "الشركه", "المنشاه", "اسم المنشاه", "مكان العمل", "اسم جهه العمل",
        ]),
        (.notKept, [
            "commercial registration", "commercial registration number", "commercial registration no", "cr no", "cr number",
            "cr", "السجل التجاري", "رقم السجل التجاري", "رقم السجل",
        ]),
        (.notKept, [
            "vat", "vat number", "vat no", "tax number", "tax id", "trn", "الرقم الضريبي", "رقم ضريبه القيمه المضافه",
            "الرقم الضريبي للمنشاه",
        ]),
        (.notKept, [
            "building", "building no", "building number", "رقم المبني", "المبني",
        ]),
        (.notKept, [
            "street", "street name", "الشارع", "اسم الشارع",
        ]),
        (.notKept, [
            "district", "neighborhood", "neighbourhood", "الحي", "اسم الحي",
        ]),
        (.notKept, [
            "city", "town", "المدينه", "مدينه",
        ]),
        (.notKept, [
            "postal code", "postcode", "post code", "zip", "zip code", "الرمز البريدي",
        ]),
        (.notKept, [
            "additional number", "additional no", "الرقم الاضافي",
        ]),
        (.detail(.address), [
            "address", "العنوان", "العنوان الوطني", "national address",
        ]),
        (.detail(.iban), [
            "iban", "iban number", "iban no", "ايبان", "الايبان", "رقم الايبان", "رقم الايبان الدولي", "رقم الحساب البنكي",
            "رقم الحساب", "رقم الحساب الدولي", "account number", "account no",
        ]),
        (.notKept, [
            "account holder", "account name", "beneficiary", "اسم صاحب الحساب", "اسم المستفيد",
        ]),
        (.notKept, [
            "bank", "bank name", "البنك", "اسم البنك",
        ]),
    ]
}
