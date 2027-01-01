@testable import PDFEditor
import XCTest

/// A kept detail as a form's box takes it: the desktop's cases (`fit.test.ts`),
/// and the ways a birth date is typed into the phone's own profile, which
/// takes any words.
final class FormBoxTests: XCTestCase {
    func testTheSameNumberShorterAndNeverCut() {
        let phone = "+966 50 123 4567"
        XCTAssertEqual(FormBox().fitted(phone), phone)
        XCTAssertEqual(FormBox(maxLength: 16).fitted(phone), phone)
        XCTAssertEqual(FormBox(maxLength: 13).fitted(phone), "+966501234567")
        XCTAssertEqual(FormBox(maxLength: 10).fitted(phone), "0501234567")
        XCTAssertEqual(FormBox(maxLength: 10).fitted("00966 11 234 5678"), "0112345678")
        XCTAssertEqual(FormBox(maxLength: 9).fitted(phone), phone)
        XCTAssertTrue(FormBox(maxLength: 9).isTooLong(phone))
        XCTAssertEqual(FormBox(maxLength: 24).fitted("SA03 8000 0000 6080 1016 7519"), "SA0380000000608010167519")
        XCTAssertEqual(FormBox(maxLength: 10).fitted("+971 50 123 4567"), "+971 50 123 4567")
        XCTAssertEqual(FormBox(maxLength: 8).fitted("Mohammed Ahmed"), "Mohammed Ahmed")
        XCTAssertEqual(FormBox(maxLength: 8).fitted("1990-03-07"), "1990-03-07")
    }

    func testABirthDateInTheBoxsOrderHoweverItIsKept() {
        for kept in ["1990-03-07", "07/03/1990", "7/3/1990", "7-3-1990", "٧/٣/١٩٩٠", "1990/3/7"] {
            XCTAssertEqual(FormBox(datePattern: "dd/mm/yyyy").fitted(kept), "07/03/1990", kept)
            XCTAssertEqual(FormBox(datePattern: "mm/dd/yyyy").fitted(kept), "03/07/1990", kept)
            XCTAssertEqual(FormBox().fitted(kept), kept, "a box that says nothing")
        }
        XCTAssertEqual(FormBox(datePattern: "d-mmm-yy").fitted("1990-03-07"), "7-Mar-90")
        XCTAssertEqual(FormBox(datePattern: "dd/mm/yyyy").fitted("03/25/1990"), "25/03/1990", "only the month first can be right")
        XCTAssertEqual(FormBox(datePattern: "mm/dd/yyyy HH:MM").fitted("1990-03-07"), "1990-03-07")
        for unsure in ["March 1990", "7/3/90", "31/02/1990", "10/08/1410", ""] {
            XCTAssertNil(FormBox.day(unsure), unsure)
        }
    }

    func testADateThatCannotBeReadIsOfferedSwitchedOff() {
        var profile = Profile()
        func offered(_ kept: String, _ box: FormBox) -> [Bool] {
            profile.dateOfBirth = kept
            let field = FillableField(name: "b", label: "Date of birth", tooltip: "", current: "", page: 0, rect: .zero, box: box)
            return FormAutofill.check([FieldAssignment(field: "b", profileKey: .dateOfBirth, documentQuote: nil)],
                                      fields: [field], profile: profile, documentText: "").map(\.accepted)
        }
        XCTAssertEqual(offered("1990-03-07", FormBox(datePattern: "dd/mm/yyyy")), [true])
        XCTAssertEqual(offered("7 March 90", FormBox(datePattern: "dd/mm/yyyy")), [false])
        XCTAssertEqual(offered("1990-03-07", FormBox(hijri: true)), [])
    }
}
