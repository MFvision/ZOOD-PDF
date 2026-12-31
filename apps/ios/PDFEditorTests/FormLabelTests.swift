@testable import PDFEditor
import XCTest

/// Whose detail a label asks for: the person's own, or somebody else's. The
/// desktop's own list of labels (`packages/ui/src/ai/profile/whose.test.ts`),
/// so the two read a form alike.
final class FormLabelTests: XCTestCase {
    func testLabelsThatAreThePersonsOwn() {
        let mine: [(FormDetail, [String])] = [
            (.nameEnglish, [
                "Name", "Full name:", "1. Name", "Employee name", "Applicant’s full name", "Name (as shown in passport)",
                "Name as per ID", "NAME *", "Please print your name", "Customer name", "Name & Signature",
            ]),
            (.nameArabic, [
                "الاسم", "اسم الموظف", "اسم مقدم الطلب", "الاسم الرباعي", "الاسم كما في الهوية", "الاسم حسب جواز السفر",
                "اسم العميل", "اسم المشترك", "اسم الموظف / Employee Name", "اسمك الكامل",
            ]),
            (.nationalID, [
                "ID Number", "National ID / Iqama No.", "Employee national ID", "رقم الهوية / الإقامة", "رقم هوية مقدم الطلب",
                "رقم الهوية الوطنية للموظف", "Your ID number (10 digits)",
            ]),
            (.phone, [
                "Mobile number (WhatsApp)", "رقم الجوال المسجل في أبشر", "رقم جوال الموظف", "Phone no.",
                "رقم الجوال ام الهاتف",
            ]),
            (.email, [
                "Email address (official)", "Employee e-mail", "البريد الإلكتروني للموظف",
            ]),
            (.passportNo, [
                "Passport No.", "رقم جواز السفر",
            ]),
            (.passportExpiry, [
                "Passport expiry date", "Expiry date of passport", "تاريخ انتهاء جواز السفر", "تاريخ انتهاء الجواز",
            ]),
            (.dateOfBirth, [
                "Date of birth", "تاريخ الميلاد", "Birth date (dd/mm/yyyy)",
            ]),
            (.employer, [
                "Company name", "Current employer", "Name of employer", "جهة العمل", "اسم الشركة",
            ]),
            (.crNumber, [
                "Company CR number", "رقم السجل التجاري للشركة",
            ]),
            (.vatNumber, [
                "Company VAT number", "الرقم الضريبي للشركة",
            ]),
            (.iban, [
                "Bank account number", "رقم الحساب البنكي (الآيبان)", "IBAN No.",
            ]),
            (.accountHolder, [
                "Account holder name", "اسم صاحب الحساب",
            ]),
            (.bank, [
                "Name of bank", "اسم البنك",
            ]),
            (.city, [
                "City", "اسم المدينة",
            ]),
            (.address, [
                "Home address", "عنوان السكن العنوان", "Permanent address",
            ]),
            (.jobTitle, [
                "Job title", "Position", "المسمى الوظيفي",
            ]),
        ]
        for (detail, labels) in mine {
            for label in labels { XCTAssertEqual(FormLabel.read(label), .mine(detail), label) }
        }
    }

    func testLabelsThatAreSomebodyElsesOrSomethingElse() {
        let theirs = [
            "Manager's email", "Direct manager phone", "Next of kin phone", "Name of person to contact",
            "Contact person mobile", "Sponsor ID number", "Children names", "Guarantor national ID", "Dependents’ names",
            "Previous employer", "Approved by (name)", "اسم الأم", "رقم جوال الأب", "اسم والدتك", "رقم جوال الزوجة",
            "رقم هوية الضامن", "هاتف المشرف", "البريد الإلكتروني للمدير", "اسم ولي الأمر", "اسم صاحب العمل",
            "رقم هوية المرافق", "جوال أقرب شخص", "جنسية الزوج", "تاريخ ميلاد الابن تاريخ الميلاد",
            "الطرف الثاني رقم الهوية", "اسم وتوقيع المدير", "School name", "Supplier phone", "Bank address", "File name",
            "User name", "Transaction ID number", "Order ID no", "اسم المنتج", "اسم الجهة", "City of birth",
            "مدينة الميلاد", "بلد الميلاد", "Place of issue (passport)", "جهة إصدار الهوية", "Company phone number",
            "Company website", "نشاط الشركة", "Bank SWIFT code", "Position applied for", "هاتف المنشأة", "First name",
            "Last name", "Family name", "الاسم الأول", "اسم العائلة",
        ]
        for label in theirs {
            let reading = FormLabel.read(label)
            XCTAssertTrue(reading == .other || reading == .unsure || reading == .unknown, "“\(label)” reads as \(reading)")
        }
    }

    func testWhicheverOfTheBoxsWordsSaysSo() {
        func reads(_ label: String, tooltip: String = "", name: String = "Text1") -> FormLabel.Reading {
            FormLabel.reading(label: label, tooltip: tooltip, name: name)
        }
        XCTAssertEqual(reads("Phone", name: "emergency_phone"), .other)
        XCTAssertEqual(reads("Name", tooltip: "Manager name"), .other)
        XCTAssertEqual(reads("Project name", name: "name"), .other)
        XCTAssertEqual(reads("", name: "managerName"), .other)
        XCTAssertEqual(reads("Full name", name: "topmostSubform[0].Page1[0].f1_name_x[0]"), .mine(.nameEnglish))
        XCTAssertEqual(reads("t2", tooltip: "تاريخ الميلاد", name: "t2"), .mine(.dateOfBirth))
    }

    // MARK: - Somebody this does not know (docs/bugs/BUGS.md, A33)

    /// The desktop's cases (`whose-unknown.test.ts`): no list holds everybody
    /// a form may ask about, so a word this does not know beside a detail
    /// leaves the box empty.
    func testADetailBesideSomebodyNotKnownIsNotThePersons() {
        let theirs = [
            "Uncle mobile", "Colleague mobile", "Second applicant mobile", "Applicant 2 mobile", "Receiver mobile",
            "Neighbour phone", "Secondary contact phone", "Co-borrower mobile", "Friend email", "Uncle ID number",
            "Colleague date of birth", "Friend address", "Aunt phone", "Grandmother date of birth", "Kafeel mobile",
            "Sponsor iqama number", "Guardian email", "Roommate phone", "Nanny mobile", "Driver mobile",
            "Mobile of the person collecting", "Phone (applicant 3)", "Third passenger nationality", "Zorgle mobile",
            "Zorgle IBAN", "Mobile number 1 of witness", "Nominee passport number", "Housemaid iqama number",
            "Coach e-mail", "Tenant 2 national ID", "جوال صديق", "جوال العم", "جوال المتقدم الثاني", "بريد الزميل",
            "تاريخ ميلاد الصديق", "عنوان الجار", "جوال الخال", "هاتف العمة", "جوال الكفيل", "هوية الكفيل",
            "جوال ولي الأمر", "رقم هوية ولي الأمر", "بريد ولي الأمر", "جنسية الزوجة", "تاريخ ميلاد الجدة", "جوال السائق",
            "رقم إقامة العاملة", "جوال المتقدم 2", "آيبان المورث", "جوال شخص آخر", "رقم جواز المرافق", "جوال المستلم",
            "هاتف الخالة", "عنوان الجد", "جوال ابن العم", "جوال القرطاس",
        ]
        for label in theirs {
            let reading = FormLabel.read(label)
            XCTAssertTrue(reading == .other || reading == .unsure || reading == .unknown, "“\(label)” reads as \(reading)")
        }
    }

    /// One of several who ask together, numbered as an Arabic form numbers
    /// them, or by a letter. The first is the person.
    func testTheSecondApplicantIsNotThePerson() {
        for label in ["جوال المتقدم ٢", "رقم هوية المتقدم ٢", "الاسم (المتقدم ٢)", "المسافر ٣ رقم الجواز", "جوال المتقدم ۲", "Applicant B mobile", "Name of applicant C"] {
            let reading = FormLabel.read(label)
            XCTAssertTrue(reading == .other || reading == .unsure, "“\(label)” reads as \(reading)")
        }
        for (label, detail) in [("جوال المتقدم ١", FormDetail.phone), ("Applicant A mobile", .phone), ("Applicant D.O.B. (date of birth)", .dateOfBirth), ("Employee e-mail", .email),
                                ("رقم الجوال (٠٥xxxxxxxx)", .phone), ("رقم الجوال ٢", .phone)] {
            XCTAssertEqual(FormLabel.read(label), .mine(detail), label)
        }
    }

    func testThePersonsOwnOnRealFormsIsStillTheirs() {
        let mine: [(FormDetail, [String])] = [
            (.phone, [
                "Mobile number (with country code)", "Mobile / WhatsApp", "Your mobile number", "Employee mobile",
                "Applicant mobile no.", "Home phone", "Primary phone number", "Mobile (05xxxxxxxx)",
                "Mobile number registered in Absher", "رقم الجوال", "رقم جوالك", "جوال الموظف", "رقم الجوال (واتساب)",
                "رقم الجوال المسجل في أبشر", "رقم الجوال مع مفتاح الدولة", "رقم الجوال الشخصي", "هاتف المنزل", "رقم الجوال 1",
                "Mobile 1",
            ]),
            (.email, [
                "Personal email", "Email address (please print)", "Preferred e-mail", "البريد الإلكتروني للتواصل",
                "البريد الإلكتروني الشخصي",
            ]),
            (.dateOfBirth, [
                "Applicant date of birth", "Date of birth (DD/MM/YYYY)", "Date of birth (Gregorian)",
                "تاريخ الميلاد (يوم / شهر / سنة)", "تاريخ الميلاد الميلادي", "تاريخ ميلاد الموظف",
            ]),
            (.address, [
                "Home address", "Current address", "Permanent address in Saudi Arabia", "Mailing address", "عنوان السكن",
                "العنوان الحالي", "عنوان المنزل بالتفصيل", "العنوان الدائم في المملكة",
            ]),
            (.nationality, [
                "Nationality of applicant", "جنسية الموظف",
            ]),
            (.nationalID, [
                "Iqama number (10 digits)", "National ID / Iqama", "رقم الهوية الوطنية / الإقامة", "رقم هوية مقدم الطلب",
            ]),
            (.passportNo, [
                "Passport number (as in passport)",
            ]),
            (.iban, [
                "IBAN (24 characters)", "رقم الآيبان (24 خانة)",
            ]),
            (.city, [
                "City of residence",
            ]),
        ]
        for (detail, labels) in mine {
            for label in labels { XCTAssertEqual(FormLabel.read(label), .mine(detail), label) }
        }
    }
}
