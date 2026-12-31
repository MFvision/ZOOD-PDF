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
}
