import PDFKit
@testable import PDFEditor
import WarraqCore
import XCTest

/// Form autofill over PDFKit's fields: the fields of an Arabic AcroForm
/// with their labels, the never-invent check, the fake engine's mapping,
/// and the values written and read back — with the file untouched until
/// Save.
@MainActor
final class FormAutofillTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "FormAutofillTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func copyFixture(_ name: String) throws -> URL {
        let source = try XCTUnwrap(Bundle(for: FormAutofillTests.self).url(forResource: name, withExtension: "pdf"))
        let destination = folder.appending(path: "\(name).pdf")
        try FileManager.default.copyItem(at: source, to: destination)
        return destination
    }

    private var profile: Profile {
        var profile = Profile()
        profile.nameArabic = "محمد الغماس"
        profile.nameEnglish = "Mohammed Alghammas"
        profile.nationalID = "1234567890"
        profile.email = "m@example.com"
        profile.phone = "0500000000"
        return profile
    }

    func testListsTheArabicFormsTextFieldsWithTheirLabels() async throws {
        let model = try DocumentModel(url: try copyFixture("acroform-pdflib-arabic-fields"))
        await model.load()
        XCTAssertEqual(model.state, .ready)
        let fields = await FormAutofill.fields(in: model)
        // The four text fields, in the page's order, each with the line
        // printed beside it and what it holds; the check boxes are not text.
        XCTAssertEqual(fields.map(\.name), ["الاسم الكامل", "رقم الهوية", "الجنسية", "البريد الإلكتروني"])
        XCTAssertEqual(fields.map(\.label), ["الاسم الكامل:", "رقم الهوية:", "الجنسية:", "البريد الإلكتروني:"])
        XCTAssertEqual(fields.map(\.current), ["محمد عبد الله", "1098765432", "", ""])
        XCTAssertEqual(fields.map(\.page), [0, 0, 0, 0])
        for field in fields {
            XCTAssertGreaterThan(field.rect.width, 0)
        }
        model.close()
    }

    func testTheFakeEngineMapsFieldsToTheProfile() async throws {
        let model = try DocumentModel(url: try copyFixture("acroform-pdflib-arabic-fields"))
        await model.load()
        let fields = await FormAutofill.fields(in: model)
        let text = await model.text(ofPage: 0) ?? ""
        let proposals = try await FormAutofill.propose(fields: fields, profile: profile, documentText: text, engine: FakeEngine())
        // Name, ID and email answered by the profile; nationality by
        // nothing. The two fields that already hold a value are proposed
        // switched off: replacing them is the person's choice.
        XCTAssertEqual(proposals.map(\.field.name), ["الاسم الكامل", "رقم الهوية", "البريد الإلكتروني"])
        XCTAssertEqual(proposals.map(\.value), ["محمد الغماس", "1234567890", "m@example.com"])
        XCTAssertEqual(proposals.map(\.source), [.profile(.nameArabic), .profile(.nationalID), .profile(.email)])
        XCTAssertEqual(proposals.map(\.accepted), [false, false, true])
        model.close()
    }

    func testTheEngineIsHandedKeysNeverValues() async throws {
        let model = try DocumentModel(url: try copyFixture("acroform-pdflib-arabic-fields"))
        await model.load()
        let fields = await FormAutofill.fields(in: model)
        let engine = RecordingEngine()
        await engine.set(answer: [FieldAssignment(field: "البريد الإلكتروني", profileKey: .email, documentQuote: nil)])
        let proposals = try await FormAutofill.propose(fields: fields, profile: profile, documentText: "", engine: engine)
        let handed = await engine.assignments
        XCTAssertEqual(handed, [fields.map(\.description)])
        XCTAssertEqual(proposals.map(\.value), ["m@example.com"])
        model.close()
    }

    func testNothingInventedReachesAField() {
        let field = FillableField(name: "email", label: "Email", tooltip: "", current: "", page: 0, rect: .zero)
        let other = FillableField(name: "city", label: "City", tooltip: "", current: "", page: 0, rect: .zero)
        var profile = Profile()
        profile.email = "m@example.com"
        let text = "The city is Riyadh."
        let proposals = FormAutofill.check([
            FieldAssignment(field: "email", profileKey: .email, documentQuote: nil),
            FieldAssignment(field: "email", profileKey: .phone, documentQuote: nil),            // second answer for a field: ignored
            FieldAssignment(field: "city", profileKey: .phone, documentQuote: nil),             // an empty detail: dropped
            FieldAssignment(field: "city", profileKey: nil, documentQuote: "Jeddah"),           // not in the document: dropped
            FieldAssignment(field: "nowhere", profileKey: .email, documentQuote: nil),          // no such field: dropped
            FieldAssignment(field: "city", profileKey: nil, documentQuote: "Riyadh"),           // quoted from the document: kept
        ], fields: [field, other], profile: profile, documentText: text)
        XCTAssertEqual(proposals.map(\.value), ["m@example.com", "Riyadh"])
        XCTAssertEqual(proposals.map(\.source), [.profile(.email), .document])
        XCTAssertEqual(proposals.map(\.accepted), [true, true])

        // A field that already says the same is not proposed; one that says
        // something else is proposed switched off.
        let same = FillableField(name: "email", label: "Email", tooltip: "", current: "m@example.com", page: 0, rect: .zero)
        XCTAssertEqual(FormAutofill.check([FieldAssignment(field: "email", profileKey: .email, documentQuote: nil)],
                                          fields: [same], profile: profile, documentText: text), [])
        let other2 = FillableField(name: "email", label: "Email", tooltip: "", current: "old@example.com", page: 0, rect: .zero)
        XCTAssertEqual(FormAutofill.check([FieldAssignment(field: "email", profileKey: .email, documentQuote: nil)],
                                          fields: [other2], profile: profile, documentText: text).map(\.accepted), [false])
    }

    func testLabelsComeFromTheLineBesideTheField() {
        func line(_ text: String, x: Float, y: Float, width: Float, rtl: Bool) -> TextLine {
            TestLines.line(text, x: x, y: y, width: width, height: 12, rtl: rtl)
        }
        // An Arabic label sits to the right of its field.
        let arabicLines = [line("الاسم:", x: 400, y: 100, width: 60, rtl: true), line("عنوان", x: 400, y: 160, width: 60, rtl: true)]
        XCTAssertEqual(FormAutofill.labelFor(rect: CGRect(x: 200, y: 98, width: 180, height: 16), lines: arabicLines), "الاسم:")
        // An English label to its left, or just above it.
        let englishLines = [line("Email", x: 40, y: 100, width: 40, rtl: false), line("Phone", x: 200, y: 140, width: 40, rtl: false)]
        XCTAssertEqual(FormAutofill.labelFor(rect: CGRect(x: 100, y: 98, width: 180, height: 16), lines: englishLines), "Email")
        XCTAssertEqual(FormAutofill.labelFor(rect: CGRect(x: 200, y: 156, width: 180, height: 16), lines: englishLines), "Phone")
        // Nothing near: no label.
        XCTAssertEqual(FormAutofill.labelFor(rect: CGRect(x: 100, y: 500, width: 180, height: 16), lines: englishLines), "")
    }

    /// The desktop's cases for lines cut at their boxes (`extras.test.ts`).
    func testEachBoxOfALineTakesItsOwnWords() {
        /// A line as drawn: each run at its x, 6 points a char.
        func drawn(_ runs: [(String, Float)], rtl: Bool = false, y: Float = 100) -> TextLine {
            var spans: [[Float]] = []
            for (n, run) in runs.enumerated() {
                if n > 0, let last = spans.last { spans.append([last[1], last[1]]) }
                for i in 0..<run.0.unicodeScalars.count {
                    let left = rtl ? run.1 - Float(i) * 6 - 6 : run.1 + Float(i) * 6
                    spans.append([left, left + 6])
                }
            }
            let x = spans.map { $0[0] }.min()!, right = spans.map { $0[1] }.max()!
            return TextLine(text: runs.map { $0.0 }.joined(separator: " "), x: x, y: y, width: right - x, height: 14,
                            direction: rtl ? "rtl" : "ltr", spans: spans)
        }
        func box(_ x0: CGFloat, _ top: CGFloat, _ x1: CGFloat, _ bottom: CGFloat) -> CGRect {
            CGRect(x: x0, y: top, width: x1 - x0, height: bottom - top)
        }
        func labels(_ boxes: [CGRect], _ lines: TextLine..., holding: [String] = []) -> [String] {
            let pieces = FormAutofill.pieces(of: lines, at: boxes)
            return boxes.indices.map { at in
                FormAutofill.labelFor(rect: boxes[at], lines: pieces, others: boxes.indices.filter { $0 != at }.map { boxes[$0] },
                                      current: at < holding.count ? holding[at] : "")
            }
        }
        let three = [box(110, 98, 220, 116), box(270, 98, 380, 116), box(440, 98, 560, 116)]
        XCTAssertEqual(labels(three, drawn([("Date of birth:", 20), ("Phone:", 230), ("Email:", 400)])), ["Date of birth:", "Phone:", "Email:"])
        // What one box holds is no label of the next.
        XCTAssertEqual(labels(Array(three.prefix(2)), drawn([("Date of birth:", 20), ("Riyadh", 120), ("Phone:", 230), ("________", 280)]),
                              holding: ["Riyadh"]), ["Date of birth:", "Phone:"])
        XCTAssertEqual(labels([box(340, 98, 520, 116), box(80, 98, 255, 116)], drawn([("الاسم", 560), ("الجوال", 300)], rtl: true)), ["الاسم", "الجوال"])
        // Not the label of the line above.
        XCTAssertEqual(labels([box(242, 133, 346, 149), box(198, 168, 551, 198)], drawn([("Phone:", 200)], y: 134), drawn([("Email", 49)], y: 175)),
                       ["Phone:", "Email"])
        // Across a wide column, before a title or another box's words above.
        XCTAssertEqual(labels([box(44, 96, 397, 124), box(44, 131, 397, 159)],
                              drawn([("نموذج طلب", 420)], rtl: true, y: 73), drawn([("الاسم:", 547), ("محمد", 390)], rtl: true, y: 100),
                              drawn([("الهوية:", 547), ("1098", 390)], rtl: true, y: 135), holding: ["محمد", "1098"]), ["الاسم:", "الهوية:"])
        // A second box after one label has none; headings are read by column.
        XCTAssertEqual(labels([box(60, 98, 90, 116), box(95, 98, 200, 116)], drawn([("Phone:", 20)])), ["Phone:", ""])
        XCTAssertEqual(labels([box(20, 120, 180, 138), box(220, 120, 380, 138)], drawn([("Phone", 20), ("Email", 220)])), ["Phone", "Email"])
    }

    func testAFieldsBoxIsComparedWithTheLinesInTheCoresSpace() {
        // A crop box away from the origin: a widget's user-space bounds,
        // into the core's stored space and back through PageSpace.
        let frame = PageSpace.Frame(crop: CGRect(x: 20, y: 30, width: 500, height: 700), rotation: 0)
        let user = CGRect(x: 120, y: 600, width: 200, height: 20)
        let stored = FormAutofill.storedRect(fromUser: user, in: frame)
        XCTAssertEqual(stored, CGRect(x: 100, y: 110, width: 200, height: 20))
        XCTAssertEqual(PageSpace.userRect(fromStored: stored, in: frame), user)
    }

    func testWritesValuesThatReadBackAndLeavesTheFileUntilSave() async throws {
        let url = try copyFixture("acroform-pdflib-arabic-fields")
        let before = try Data(contentsOf: url)
        let model = try DocumentModel(url: url)
        await model.load()
        let fields = await FormAutofill.fields(in: model)
        let text = await model.text(ofPage: 0) ?? ""
        var proposals = try await FormAutofill.propose(fields: fields, profile: profile, documentText: text, engine: FakeEngine())
        // The person turns on the name (it held another), keeps the email,
        // and leaves the ID as it is.
        proposals[0].accepted = true
        XCTAssertEqual(proposals.filter(\.accepted).map(\.field.name), ["الاسم الكامل", "البريد الإلكتروني"])

        let undo = UndoManager()
        let written = try await FormAutofill.write(proposals, into: model, undoManager: undo)
        XCTAssertEqual(written, 2)
        XCTAssertTrue(model.isEdited)
        XCTAssertEqual(try Data(contentsOf: url), before, "nothing written to the file yet")
        XCTAssertEqual(model.bytes.prefix(before.count), before, "an incremental update: the original bytes stand")

        // The core reads the values back from the new bytes, exactly; the
        // field left alone keeps its own.
        struct Inspect: Encodable { let password: String? }
        struct Field: Decodable { let name: String; let value: String? }
        struct Report: Decodable { let fields: [Field] }
        let report: Report = try await Core.callStatic(op: "forms.inspect", args: Inspect(password: nil), blobs: [model.bytes]).decode()
        let values = Dictionary(report.fields.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        XCTAssertEqual(values["الاسم الكامل"], "محمد الغماس")
        XCTAssertEqual(values["البريد الإلكتروني"], "m@example.com")
        XCTAssertEqual(values["رقم الهوية"], "1098765432")
        XCTAssertEqual(values["الجنسية"], "")
        // PDFKit too.
        let reread = try XCTUnwrap(PDFDocument(data: model.bytes))
        let page = try XCTUnwrap(reread.page(at: 0))
        XCTAssertEqual(page.annotations.first { $0.fieldName == "الاسم الكامل" }?.widgetStringValue, "محمد الغماس")
        // The Arabic value is drawn shaped, once, and reads back off the
        // page in logical order.
        let core = try XCTUnwrap(model.engine)
        let lines = try await core.textLines(page: 0).map { $0.text.trimmingCharacters(in: .whitespaces) }
        // (The core reads a field's drawing into the line of its label.)
        XCTAssertEqual(lines, [
            "نموذج طلب تجديد رخصة",
            "الاسم الكامل: محمد الغماس",
            "رقم الهوية: 1098765432",
            "تاريخ الميلاد:",
            "الجنسية:",
            "البريد الإلكتروني: m@example.com",
            "رقم الجوال:",
            "الجنس: ذكر ☐ أنثى ☐",
            "أقرّ بأن جميع البيانات المذكورة أعلاه صحيحة وأتحمل المسؤولية القانونية في حال ثبوت خلاف",
            "ذلك.",
            "التوقيع: ____________ التاريخ: ____/____/______",
        ])

        // Filled now: proposing again offers nothing for those two.
        let again = await FormAutofill.fields(in: model)
        XCTAssertEqual(again.map(\.current), ["محمد الغماس", "1098765432", "", "m@example.com"])
        let more = try await FormAutofill.propose(fields: again, profile: profile, documentText: text, engine: FakeEngine())
        XCTAssertEqual(more.map(\.field.name), ["رقم الهوية"])

        XCTAssertTrue(undo.canUndo)
        undo.undo()
        XCTAssertFalse(model.isEdited)
        undo.redo()
        XCTAssertTrue(model.isEdited)

        try await model.save()
        let saved = try XCTUnwrap(PDFDocument(url: url)?.page(at: 0))
        XCTAssertEqual(saved.annotations.first { $0.fieldName == "الاسم الكامل" }?.widgetStringValue, "محمد الغماس")
        XCTAssertEqual(saved.annotations.first { $0.fieldName == "البريد الإلكتروني" }?.widgetStringValue, "m@example.com")
        XCTAssertEqual(saved.annotations.first { $0.fieldName == "رقم الهوية" }?.widgetStringValue, "1098765432")
        model.close()
    }

    // MARK: - The break-test of 2026-12-31 (docs/bugs/BUGS.md, I1 to I5)

    /// The form's values as the core reads them off `bytes`.
    private func values(in bytes: Data) async throws -> [String: String] {
        struct Answer: Decodable { let fields: [FormModel.Field] }
        let reply = try await Core.callStatic(op: "forms.inspect", args: PasswordArgs(password: nil), blobs: [bytes])
        return Dictionary(try reply.decode(Answer.self).fields.map { ($0.name, $0.value) }, uniquingKeysWith: { a, _ in a })
    }

    private func labelled(_ label: String, name: String = "Text1") -> FillableField {
        FillableField(name: name, label: label, tooltip: "", current: "", page: 0, rect: .zero)
    }

    private var everyDetail: Profile {
        var profile = profile
        profile.employer = "ZOOD"
        profile.address = "Riyadh"
        profile.dateOfBirth = "1990-03-07"
        profile.iban = "SA0380000000608010167519"
        return profile
    }

    /// I1: whatever the model answers, and by the word list, another
    /// person's box is never offered the person's own details.
    func testAnotherPersonsFieldIsNeverOfferedMyDetails() async throws {
        let others: [(String, ProfileKey)] = [
            ("Emergency contact name", .nameEnglish), ("Emergency contact number", .phone), ("رقم جوال شخص للطوارئ", .phone),
            ("Manager name", .nameEnglish), ("اسم المدير المباشر", .nameArabic), ("Manager email", .email),
            ("Father name", .nameEnglish), ("اسم الأب", .nameArabic), ("Spouse name", .nameEnglish), ("اسم الزوجة", .nameArabic),
            ("رقم هوية الزوجة", .nationalID), ("اسم الكفيل", .nameArabic), ("رقم هوية الكفيل", .nationalID),
            ("Witness name", .nameEnglish), ("اسم الشاهد", .nameArabic), ("Next of kin phone", .phone),
            ("Project name", .nameEnglish), ("مكان الميلاد", .dateOfBirth), ("Iqama expiry date", .nationalID),
            ("Company address", .address), ("هاتف الشركة", .phone),
        ]
        for (label, key) in others {
            let field = labelled(label)
            let picked = FormAutofill.check([FieldAssignment(field: "Text1", profileKey: key, documentQuote: nil)],
                                            fields: [field], profile: everyDetail, documentText: "")
            XCTAssertEqual(picked.map(\.value), [], "a model's pick for “\(label)”")
            let listed = try await FormAutofill.propose(fields: [field], profile: everyDetail, documentText: "", engine: WordListEngine())
            XCTAssertEqual(listed.map(\.value), [], "the word list for “\(label)”")
        }
        // The box's own name can say whose it is, too.
        XCTAssertEqual(FormAutofill.check([FieldAssignment(field: "emergency_phone", profileKey: .phone, documentQuote: nil)],
                                          fields: [labelled("Phone", name: "emergency_phone")], profile: everyDetail, documentText: ""), [])
    }

    /// Beside I1: the person's own boxes are still filled.
    func testMyOwnFieldsAreStillOffered() async throws {
        let mine: [(String, String)] = [
            ("Full name", "Mohammed Alghammas"), ("Employee name", "Mohammed Alghammas"), ("اسم الموظف", "محمد الغماس"),
            ("الاسم الرباعي", "محمد الغماس"), ("رقم الهوية / الإقامة", "1234567890"), ("Mobile number", "0500000000"),
            ("رقم جوال الموظف", "0500000000"), ("Email address", "m@example.com"), ("جهة العمل", "ZOOD"),
            ("Date of birth", "1990-03-07"), ("تاريخ الميلاد", "1990-03-07"), ("Home address", "Riyadh"),
        ]
        for (label, value) in mine {
            let listed = try await FormAutofill.propose(fields: [labelled(label)], profile: everyDetail, documentText: "", engine: WordListEngine())
            XCTAssertEqual(listed.map(\.value), [value], label)
            XCTAssertEqual(listed.map(\.accepted), [true], label)
        }
    }

    /// I2: "Phone ____ Email ____" is one line of text and two boxes.
    func testFieldsOnOneLineEachTakeTheirOwnDetail() async throws {
        let model = try await PartB.loadedModel("en-form", in: folder)
        let form = FormModel(model: model)
        await form.readFields()
        await form.detect()
        await form.create()
        XCTAssertNil(form.error)
        let fields = await FormAutofill.fields(in: model)
        let labels = Dictionary(fields.map { ($0.name, $0.label) }, uniquingKeysWith: { a, _ in a })
        for (name, other) in [("Phone", "Email"), ("Email", "Phone")] {
            let label = try XCTUnwrap(labels[name], "\(labels)")
            XCTAssertTrue(label.contains(name), "\(name) is labelled “\(label)”")
            XCTAssertFalse(label.contains(other) || label.contains("birth"), "\(name) is labelled “\(label)”")
        }
        let proposals = try await FormAutofill.propose(fields: fields, profile: everyDetail, documentText: "", engine: WordListEngine())
        let values = Dictionary(proposals.map { ($0.field.name, $0.value) }, uniquingKeysWith: { a, _ in a })
        XCTAssertEqual(values["Phone"], "0500000000")
        XCTAssertEqual(values["Email"], "m@example.com")
        model.close()
    }

    /// Fills `break-hr.pdf` with `picks` as a model would, and answers what
    /// the file then holds.
    private func filled(_ picks: [String: ProfileKey], from profile: Profile) async throws -> [String: String] {
        let model = try await PartB.loadedModel("break-hr", in: folder)
        defer {
            model.close()
            try? FileManager.default.removeItem(at: folder.appending(path: "break-hr.pdf"))
        }
        let fields = await FormAutofill.fields(in: model)
        let proposals = FormAutofill.check(picks.map { FieldAssignment(field: $0.key, profileKey: $0.value, documentQuote: nil) },
                                           fields: fields, profile: profile, documentText: "")
        _ = try await FormAutofill.write(proposals, into: model, undoManager: nil)
        return try await values(in: model.bytes)
    }

    /// I3: `t3` takes ten characters.
    func testANumberLongerThanItsFieldIsNeverCutNorOverflows() async throws {
        var mine = Profile()
        mine.phone = "+966 50 123 4567"
        // The same number, written the short way.
        let short = try await filled(["t3": .phone], from: mine)
        XCTAssertEqual(short["t3"], "0501234567")
        // Another country's has no shorter way: left empty, not cut.
        mine.phone = "+971 50 123 4567"
        let long = try await filled(["t3": .phone], from: mine)
        XCTAssertEqual(long["t3"], "")
    }

    /// I4: `t2` asks for dd/mm/yyyy, `t11` for mm/dd/yyyy, `t5` says nothing.
    func testABirthDateIsWrittenAsTheFieldAsks() async throws {
        let values = try await filled(["t2": .dateOfBirth, "t11": .dateOfBirth, "t5": .dateOfBirth], from: everyDetail)
        XCTAssertEqual(values["t2"], "07/03/1990")
        XCTAssertEqual(values["t11"], "03/07/1990")
        XCTAssertEqual(values["t5"], "1990-03-07")
    }

    /// I5, Fill form: `d1` is a dd/mm/yyyy date box.
    func testFillFormDoesNotSaveADateTheFormRefuses() async throws {
        let model = try await PartB.loadedModel("break-hr", in: folder)
        let form = FormModel(model: model)
        await form.readFields()
        let wrong = await form.fill(["d1": "31/02/2026"])
        XCTAssertFalse(wrong)
        XCTAssertNotNil(form.error, "the person is told")
        var held = try await values(in: model.bytes)
        XCTAssertEqual(held["d1"], "")
        form.clearError()
        let right = await form.fill(["d1": "28/02/2026"])
        XCTAssertTrue(right)
        held = try await values(in: model.bytes)
        XCTAssertEqual(held["d1"], "28/02/2026")
        model.close()
    }

    /// I5, Autofill: a value changed by hand on the review sheet.
    func testAutofillDoesNotWriteADateTheFormRefuses() async throws {
        let model = try await PartB.loadedModel("break-hr", in: folder)
        let fields = await FormAutofill.fields(in: model)
        let box = try XCTUnwrap(fields.first { $0.name == "d1" })
        let typed = FillProposal(field: box, value: "31/02/2026", source: .profile(.dateOfBirth), accepted: true)
        _ = try? await FormAutofill.write([typed], into: model, undoManager: nil)
        let held = try await values(in: model.bytes)
        XCTAssertEqual(held["d1"], "")
        model.close()
    }

    /// The review sheet after such a value: nothing written, the box marked,
    /// and the rest filled on the next press.
    func testARefusedValueIsMarkedOnTheReviewSheet() async throws {
        let model = try await PartB.loadedModel("break-hr", in: folder)
        let fields = await FormAutofill.fields(in: model)
        let date = try XCTUnwrap(fields.first { $0.name == "d1" }), name = try XCTUnwrap(fields.first { $0.name == "t1" })
        let autofill = FormAutofillModel(model: model, engine: WordListEngine(), profile: everyDetail)
        autofill.proposals = [
            FillProposal(field: date, value: "31/02/2026", source: .profile(.dateOfBirth), accepted: true),
            FillProposal(field: name, value: "Sara", source: .profile(.nameEnglish), accepted: true),
        ]
        await autofill.write(undoManager: nil)
        XCTAssertNil(autofill.writtenCount)
        XCTAssertEqual(autofill.proposals.map(\.isRefused), [true, false])
        XCTAssertFalse(model.isEdited, "nothing was written")
        XCTAssertEqual(autofill.acceptedCount, 1)
        await autofill.write(undoManager: nil)
        XCTAssertEqual(autofill.writtenCount, 1)
        let held = try await values(in: model.bytes)
        XCTAssertEqual([held["d1"], held["t1"]], ["", "Sara"])
        model.close()
    }

    // MARK: - Somebody ZOOD does not know (docs/bugs/BUGS.md, A33)

    /// Starts another page among the lines of a `form`.
    private let nextPage = "next page"

    /// An English form in `folder`: each line's words and, where it has a
    /// name, an empty text field beside them. One named "tick" is a tick box.
    private func form(_ lines: [(words: String, field: String?)]) throws -> URL {
        let pages = lines.split(omittingEmptySubsequences: false) { $0.words == nextPage }.map { Array($0) }
        // The catalog, the tree and the font, then each page with its words,
        // then the fields.
        var fields: [String] = [], tree: [String] = []
        let firstField = 4 + pages.count * 2
        for (number, rows) in pages.enumerated() {
            let page = 4 + number * 2, first = fields.count
            var content = ""
            for (at, row) in rows.enumerated() {
                let top = 700 - at * 40
                content += "BT /F1 12 Tf 50 \(top) Td (\(row.words)) Tj ET\n"
                guard let name = row.field else { continue }
                let kind = name == "tick" ? "/FT /Btn /Rect [30 \(top) 42 \(top + 12)]" : "/FT /Tx /Rect [200 \(top - 5) 420 \(top + 15)] /DA (/Helv 11 Tf 0 g)"
                fields.append("<< /Type /Annot /Subtype /Widget /T (\(name)) \(kind) /F 4 /P \(page) 0 R >>")
            }
            let annotations = (first..<fields.count).map { "\($0 + firstField) 0 R" }.joined(separator: " ")
            tree.append("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents \(page + 1) 0 R /Resources << /Font << /F1 3 0 R >> >> /Annots [\(annotations)] >>")
            tree.append("<< /Length \(content.utf8.count) >>\nstream\n\(content)endstream")
        }
        let kids = pages.indices.map { "\(4 + $0 * 2) 0 R" }.joined(separator: " ")
        let all = fields.indices.map { "\($0 + firstField) 0 R" }.joined(separator: " ")
        let objects: [String] = [
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [\(all)] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 3 0 R >> >> >> >>",
            "<< /Type /Pages /Kids [\(kids)] /Count \(pages.count) >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        ] + tree + fields
        var pdf = "%PDF-1.7\n"
        var offsets: [Int] = []
        for (at, body) in objects.enumerated() {
            offsets.append(pdf.utf8.count)
            pdf += "\(at + 1) 0 obj\n\(body)\nendobj\n"
        }
        let xref = pdf.utf8.count
        pdf += "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n" + offsets.map { String(format: "%010d 00000 n \n", $0) }.joined()
        pdf += "trailer\n<< /Size \(objects.count + 1) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n"
        let url = folder.appending(path: "form-\(UUID().uuidString).pdf")
        try Data(pdf.utf8).write(to: url)
        return url
    }

    /// The form as Autofill reviews it: what is offered in each box, and
    /// whether it is turned on.
    private func review(_ lines: [(words: String, field: String?)], engine: any AIEngine = WordListEngine()) async throws -> [String: Bool] {
        let model = try DocumentModel(url: try form(lines))
        await model.load()
        XCTAssertEqual(model.state, .ready)
        let fields = await FormAutofill.fields(in: model)
        XCTAssertEqual(fields.map(\.name), lines.compactMap { $0.field }.filter { $0 != "tick" })
        let proposals = try await FormAutofill.propose(fields: fields, profile: everyDetail, documentText: "", engine: engine)
        model.close()
        return Dictionary(proposals.map { ($0.field.name, $0.accepted) }, uniquingKeysWith: { a, _ in a })
    }

    /// Beside "Uncle mobile" nothing is offered; under a heading about a
    /// guarantor the person's number is shown and not turned on; after the
    /// next heading the boxes are the person's again.
    func testAnotherPersonsNumberIsNeverThePersonsOwn() async throws {
        let offered = try await review([
            ("Email address:", "a"), ("Uncle mobile:", "b"), ("Guarantor details", nil), ("Mobile:", "c"), ("Contact details", nil), ("Phone:", "d"),
        ])
        XCTAssertEqual(offered, ["a": true, "c": false, "d": true])
    }

    /// The same under a heading that names nobody ZOOD knows, and for one of
    /// several applicants.
    func testUnderAHeadingThatIsNotKnownItIsAsked() async throws {
        let nanny = try await review([("Full name:", "a"), ("Nanny details", nil), ("Mobile:", "b"), ("Zorgle details", nil), ("Email:", "c")])
        XCTAssertEqual(nanny, ["a": true, "b": false, "c": false])
        let second = try await review([("First applicant", nil), ("Mobile:", "a"), ("Second applicant", nil), ("Mobile no.:", "b")])
        XCTAssertEqual(second, ["a": true, "b": false])
    }

    /// Whatever the model answers for such a box.
    func testAModelsPickForSomebodyNotKnownIsDropped() async throws {
        for (label, key) in [("Uncle mobile", ProfileKey.phone), ("جوال العم", .phone), ("Colleague date of birth", .dateOfBirth), ("Friend address", .address), ("هوية الكفيل", .nationalID)] {
            let picked = FormAutofill.check([FieldAssignment(field: "Text1", profileKey: key, documentQuote: nil)],
                                            fields: [labelled(label)], profile: everyDetail, documentText: "")
            XCTAssertEqual(picked.map(\.value), [], label)
        }
    }

    /// The desktop's cases for headings (`blankOffers.test.ts`), in both
    /// languages: which boxes are asked about.
    func testWhichBoxesAreAboutSomebodyElse() {
        XCTAssertEqual(asked([["استمارة تسجيل"], ["الاسم الكامل:"], ["رقم الجوال:", "تاريخ الميلاد:"]]), [])
        XCTAssertEqual(asked([["Email:"], ["In an emergency we call"], ["Name:", "Relationship:", "Telephone:"], ["About you"], ["ID number:"]]), ["2.0", "2.1", "2.2"])
        XCTAssertEqual(asked([["الاسم:"], ["بيانات ولي الأمر"], ["الاسم الكامل:"], ["رقم الجوال:"]]), ["2.0", "3.0"])
        XCTAssertEqual(asked([["اسم المدير المباشر:", "رقم الجوال:"], ["البريد الإلكتروني:"]]), ["0.1", "1.0"])
        XCTAssertEqual(asked([["Student name:"], ["Signed by a parent or guardian"]]), ["0.0"])
        XCTAssertEqual(asked([["اسم الطالب:"], ["رقم الجوال:"]]), [])
        for heading in ["بيانات القرطاس", "Zorgle details", "Second applicant", "بيانات الكفيل", "Guarantor details", "Details of uncle", "بيانات المتقدم الثاني", "بيانات المتقدم ٢"] {
            XCTAssertEqual(asked([[heading], ["Mobile:"]]), ["1.0"], heading)
        }
        for heading in ["Contact details", "البيانات الشخصية", "Applicant details", "First applicant", "بيانات الموظف", "Employment details", "Section 2", "القسم 2"] {
            XCTAssertEqual(asked([[heading], ["Mobile:"]]), [], heading)
        }
    }

    /// The title of a page says what the form is, not whose details it asks
    /// for: a clinic's sheet, «تسجيل مراجع», was offered nothing.
    func testATitleIsNotAHeading() {
        for title in ["تسجيل مراجع", "نموذج زيارة الطبيب", "مجمع الطبيب الحديث", "سجل مراجعة العيادة", "طلب إجازة - المدير المباشر", "نموذج معلومات القرطاس"] {
            XCTAssertEqual(asked([[title], ["اسم المريض:"], ["رقم الجوال:"]]), [], title)
        }
        for title in ["Doctor visit form", "Manager training registration", "Supplier information form"] {
            XCTAssertEqual(asked([[title], ["Full name:"], ["Mobile:"]]), [], title)
        }
        XCTAssertEqual(asked([["الرقم:"], ["التاريخ:"], ["تسجيل مراجع"], ["اسم المريض:"], ["رقم الجوال:"]]), [])
        XCTAssertEqual(asked([["مجمع الطبيب الحديث"], ["فرع الرياض"], ["تسجيل مراجع"], ["اسم المريض:"], ["رقم الجوال:"]]), [])
    }

    /// A title is told from a person by its main word: the last in English,
    /// the first in Arabic. "Clinic doctor" is the doctor.
    func testATitleIsToldFromAPersonByItsMainWord() {
        func under(_ top: String) -> [String] {
            let arabic = top.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
            return asked(arabic ? [[top], ["الاسم:"], ["رقم الجوال:"]] : [[top], ["Name:"], ["Mobile:"]])
        }
        for top in [
            "Centre manager", "Hospital director", "Clinic doctor", "Clinic nurse", "Visit supervisor",
            "Registration officer", "Registration witness", "Application guarantor", "Manager approval request",
            "Request for a companion", "Manager - clinic", "Clinic - doctor", "Director of the hospital",
            "Registration employee", "Form received by", "Application received by", "Request approved by manager",
            "Permit issued by", "Checked by", "To be completed by the office", "For clinic use", "For office use only",
            "Hospital use only", "For staff use only", "Application auditor", "مدير المركز", "مشرف المركز", "طبيب العيادة",
            "ممرض العيادة", "معلم المركز", "مستلم الطلب", "معتمد الطلب", "مراجع الطلب", "مدقق النموذج", "موظف التسجيل",
            "كفيل مقدم الطلب", "مرافق الزيارة", "المدير المعتمد للطلب", "المدير - المركز", "نموذج موافقة المدير",
            "الموظف المختص", "موظف الاستقبال", "Reception staff", "For use by the office", "طلب توصية المدير",
            "لاستخدام العيادة", "للاستخدام الرسمي", "خاص بالمستشفى", "خاص بالإدارة", "يعبأ من قبل الإدارة",
            "لاستخدام الموظف المختص",
        ] { XCTAssertEqual(under(top), ["1.0", "2.0"], top) }
        for top in [
            "Employee registration form", "Clinic registration form", "Visit request", "Patient registration",
            "Training application", "Doctor visit form", "Doctor visit", "Doctor Saleh Clinic",
            "Application for manager training", "Leave request - direct manager", "Form 12: doctor visit",
            "Doctor visit form 2", "Application details", "Visit details", "To be completed by the applicant",
            "Application submitted by", "Applications received by 5 March are considered", "Form to be completed by hand",
            "Please return this form to your manager", "طلب إجازة", "نموذج تسجيل مريض", "تسجيل مراجع", "نموذج زيارة الطبيب",
            "مجمع الطبيب الحديث", "بيانات الطلب", "تفاصيل الزيارة", "خاص بالمتقدم", "خاص بمقدم الطلب",
            "For use in Saudi Arabia", "Payment received by cheque", "يعبأ من قبل المتقدم", "بيانات الموظف",
            "Visit form نموذج زيارة الطبيب",
        ] { XCTAssertEqual(under(top), [], top) }
        // A box for the office beside the title does not empty the form.
        XCTAssertEqual(asked([["For office use only"], ["Doctor visit form"], ["Name:"], ["Mobile:"]]), [])
        XCTAssertEqual(asked([["For office use only"], ["Personal details"], ["Mobile:"]]), [])
        XCTAssertEqual(asked([["Application form"], ["Name:"], ["For office use only"], ["Mobile:"]]), ["3.0"])
    }

    func testATitleAboutSomebodyElseAsksButForThePersonsOwn() {
        for title in ["Emergency contact form", "Guarantor form"] {
            XCTAssertEqual(asked([[title], ["Employee name:"], ["Mobile:"]]), ["2.0"], title)
        }
        XCTAssertEqual(asked([["نموذج الكفيل"], ["الاسم:"], ["رقم الجوال:"]]), ["1.0", "2.0"])
        XCTAssertEqual(asked([["Emergency contact form"], ["Employee details"], ["Name:"], ["Emergency contact"], ["Telephone:"]]), ["4.0"])
    }

    func testAHeadingThatIsNoTitleStillCounts() {
        for heading in ["Guarantor", "Doctor", "Witness details", "Second applicant"] {
            XCTAssertEqual(asked([[heading], ["Name:"], ["Mobile:"]]), ["1.0", "2.0"], heading)
        }
        for heading in ["الكفيل", "موافقة المدير", "مندوب مقدم الطلب", "المدير المباشر"] {
            XCTAssertEqual(asked([[heading], ["الاسم:"], ["رقم الجوال:"]]), ["1.0", "2.0"], heading)
        }
        // Further down, a form's word makes no title of it.
        XCTAssertEqual(asked([["Full name:"], ["Email:"], ["ID number:"], ["Doctor report"], ["Name:"], ["Mobile:"]]), ["4.0", "5.0"])
        XCTAssertEqual(asked([["Guarantor"], ["Personal information"], ["Mobile:"]]), ["2.0"])
        // After a doctor's name, the patient's own name is the person's, and
        // so is what follows it.
        XCTAssertEqual(asked([["العيادة"], ["اسم الطبيب:"], ["اسم المريض:"], ["رقم الجوال:"]]), [])
    }

    // MARK: A heading of words that are not known

    // Every trade there is cannot be listed: under "Notary" or «أمين الصندوق»
    // the boxes were filled with the person's own details, ticked. Now only
    // under a heading of ordinary words are they (A35, 2026-12-31).
    func testUnderSomebodyByTheirTradeOrTheCompanyTheBoxesAreAsked() {
        for heading in [
            "School principal", "Hospital pharmacist", "Visit host", "Application assessor", "Interviewer",
            "Site engineer", "Course instructor", "Head teacher", "Contractor", "Bank teller", "Technician",
            "The translator", "Employer", "Company", "Company information", "Organisation details", "Your employer",
            "مستقبل الطلب", "مقيم الطلب", "محرر النموذج", "جهة العمل", "بيانات جهة العمل", "الشركة",
            "بيانات المنشأة", "صيدلي المستشفى", "مضيف الزيارة", "ناظر المدرسة", "عميد الكلية", "المهندس", "المترجم",
            "المستشار",
        ] {
            XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading)
            let arabic = isArabic(heading)
            XCTAssertEqual(asked([[arabic ? "البريد الإلكتروني:" : "Email:"], [heading], [arabic ? "رقم الجوال:" : "Mobile:"]]), ["2.0"], heading)
        }
    }

    func testUnderAHeadingOfOrdinaryWordsNothingIsAsked() {
        for heading in [
            "Section B", "Preferences", "Gender", "Cover letter", "Purchase order", "Career", "Disclaimer",
            "Waiver", "Other", "Register", "Money transfer", "Horizon Trading Company", "Employment", "Customer",
            "New member", "Membership number", "Please use capital letters", "Medical history",
            "Engineer registration form", "Trainer application", "Company visit request", "October", "موعد الزيارة",
            "موضوع الطلب", "سبب الزيارة", "مدة التصريح", "مرفقات الطلب", "ملخص الطلب", "مريض العيادة",
            "شركة الأفق للتجارة", "القسم الأول", "الحالة الاجتماعية", "معلومات العمل", "مقدمة", "ملاحظات",
            "نموذج تسجيل مهندس", "المتقدم",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
        for heading in [
            "Contact details", "Personal data", "Section 2: contact information", "Part two", "Step 1",
            "Terms and conditions", "Declaration", "Marital status", "Work experience", "Education", "Skills",
            "Languages", "Payment method", "Annual leave", "Leave type", "Loan amount", "Rental agreement",
            "Employment contract", "Salary certificate", "Reason for leave", "Travel details", "Order details",
            "Subscription type", "Date and time", "Notes", "Additional information", "Home address", "Bank details",
            "Required documents", "Please complete all fields", "Fields marked with * are required", "January 2027",
            "Ref no 1204", "Kingdom of Saudi Arabia", "Riyadh University", "Ministry of Health",
            "We are happy to help you", "Customer satisfaction survey", "Main contact", "Leave dates",
            "End of service", "Confidential", "HR-FM-01", "www.example.sa", "بيانات التواصل", "البيانات الأساسية",
            "القسم الثاني", "الجزء الثالث: بيانات الاتصال", "الشروط والأحكام", "إقرار وتعهد", "المؤهلات العلمية",
            "الخبرات العملية", "اللغات", "طريقة الدفع", "نوع الإجازة", "إجازة سنوية", "مبلغ القرض", "عقد إيجار",
            "عقد عمل", "شهادة راتب", "المستندات المطلوبة", "معلومات إضافية", "عنوان السكن", "البيانات البنكية",
            "يرجى تعبئة جميع الحقول", "المملكة العربية السعودية", "وزارة الصحة", "جامعة الملك سعود",
            "بسم الله الرحمن الرحيم", "يناير 2027", "أولاً: البيانات الشخصية", "الحساب البنكي",
            "إخلاء طرف", "سري للغاية",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
    }

    func testUnderAHeadingNobodyListedTheBoxesAreAsked() {
        for heading in [
            "Notary", "Approving authority", "Midwife", "Paramedic", "Chef", "Judge", "Sheikh", "Committee members",
            "Interview panel", "References", "Family", "Ahmed Saleh",
            "Name and signature of the approving authority", "Insurance company", "Other contact",
            "Property holder", "Approval", "Notary public details", "Bank staff", "Employee of the bank", "Pay to",
            "Work contact", "The bank", "Social worker", "Previous owner", "Buyer 2", "كاتب العدل", "المراقب",
            "أمين الصندوق", "رائد الصف", "الباحث الاجتماعي", "المرشد الطلابي", "القاضي", "العمدة", "لجنة المقابلة",
            "أعضاء اللجنة", "صاحب الصلاحية", "أمين السر", "شيخ القبيلة", "المعرف", "المزكي", "صاحب المنزل",
            "مقدم الخدمة", "شركة التأمين", "أحمد صالح", "جهة الاعتماد", "موظف البنك", "موظف الاستلام",
            "المراجع الداخلي", "القسم المالي", "المالك أو الوكيل",
        ] {
            XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading)
            // A title over it does not make it the person's.
            let arabic = isArabic(heading)
            XCTAssertEqual(asked([[arabic ? "نموذج طلب" : "Application form"], [heading], [arabic ? "رقم الجوال:" : "Mobile:"]]), ["2.0"], heading)
        }
    }

    func testTheOwnerOrTheTenantIsThePersonWhereNobodyElseCouldBe() {
        for heading in [
            "Owner", "Owner details", "Buyer", "Purchaser", "Tenant", "Tenant information", "Lessee", "Donor",
            "Jobseeker", "Job seeker", "Taxpayer", "Tourist", "Consumer", "Depositor", "Exhibitor", "Competitor",
            "Contributor", "Petitioner", "Worker", "Pensioner", "Shareholder", "Farmer", "Fisher", "Pilgrim",
            "Investor", "Account holder", "Card holder", "المستفيد", "المراجع", "المالك", "بيانات المالك",
            "المشتري", "المستأجر", "المتبرع", "المكلف", "المودع", "المتقاعد", "المزارع", "الحاج", "المعتمر",
            "المساهم", "المتسابق", "المستثمر", "العامل", "الباحث عن عمل", "صاحب الطلب", "صاحب الحساب",
            "Tenant المستأجر",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
    }

    func testOfTwoPeopleWhoAgreeNeitherIsTakenForThePerson() {
        func two(_ first: String, _ second: String) -> [String] { asked([[first], ["Name:"], [second], ["Mobile:"]]) }
        for (first, second) in [
            ("Owner", "Tenant"), ("Buyer", "Seller"), ("Tenant", "Landlord"), ("Worker", "Sponsor"), ("Donor", "Patient"),
            ("Shareholder", "Company"),
        ] {
            XCTAssertTrue(two(first, second).contains("1.0"), "\(first), \(second)")
            XCTAssertTrue(two(second, first).contains("3.0"), "\(second), \(first)")
        }
        XCTAssertEqual(two("Applicant", "Owner"), ["3.0"])
        XCTAssertEqual(asked([["المالك"], ["الاسم:"], ["المستأجر"], ["رقم الجوال:"]]), ["1.0", "3.0"])
        // Said by a label.
        XCTAssertTrue(asked([["Buyer"], ["Mobile:"], ["Seller name:"]]).contains("1.0"))
        // A witness, a manager or whom to call signs beside them, and is
        // nobody's other half.
        XCTAssertEqual(two("Tenant", "Emergency contact"), ["3.0"])
        XCTAssertEqual(two("Owner", "Witness"), ["3.0"])
        // «المستفيد» of a transfer is whoever is paid.
        XCTAssertTrue(asked([["المستفيد"], ["الاسم:"], ["رقم الآيبان:"]]).contains("1.0"))
    }

    /// The owner on one page and the tenant on the next.
    func testThePartsOfAFormAreReadOverAllItsPages() async throws {
        let two = try await review([("Owner", nil), ("Full name:", "a"), (nextPage, nil), ("Tenant", nil), ("Mobile:", "b")])
        XCTAssertEqual(two, ["a": false, "b": false])
        let one = try await review([("Owner", nil), ("Full name:", "a"), (nextPage, nil), ("Section B", nil), ("Mobile:", "b")])
        XCTAssertEqual(one, ["a": true, "b": true])
    }

    /// On a real form: under a trade no list has, and beside a tick box,
    /// whose words head nothing.
    func testUnderATradeNobodyListedTheFormIsAsked() async throws {
        let notary = try await review([("Full name:", "a"), ("Notary", nil), ("Mobile:", "b"), ("Contact details", nil), ("Email:", "c")])
        XCTAssertEqual(notary, ["a": true, "b": false, "c": true])
        let ticked = try await review([("Full name:", "a"), ("Interview", "tick"), ("Mobile:", "b")])
        XCTAssertEqual(ticked, ["a": true, "b": true])
    }

    func testUnderTheCompanysHeadingItsOwnNumbersAndTheJobAreNotAsked() {
        let rows = [["Company information"], ["Company name:"], ["CR number:"], ["Job title:"], ["Employee name:"], ["Email:"]]
        XCTAssertEqual(asked(rows), ["5.0"])
    }

    func testALineToReadAQuestionAndTheWordsOfATickBoxAreNoHeading() {
        for line in ["One letter in each box, capital letters only", "Which berth?", "About the course", "ما الدورة التي ترغب بها؟", "عن الدورة"] {
            XCTAssertEqual(asked(under(line)), [], line)
        }
    }

    func testALetterheadOverTheTitleSaysNothing() {
        XCTAssertEqual(asked([["نادي المرفأ للإبحار"], ["الرصيف الشمالي"], ["استمارة تسجيل في دورة"], ["رقم الجوال:"]]), [])
        // A title with a letter misread in the text laid under a scan.
        for title in ["نوذج تصرخ", "أطلب اشتراك", "اسقارة تسجيل في دورة"] {
            XCTAssertEqual(asked([["نادي المرفأ للإبحار"], [title], ["رقم الجوال:"]]), [], title)
        }
        XCTAssertEqual(asked([["مسجل المرفأ"], ["رقم الجوال:"]]), ["1.0"])
    }

    /// The checker's own headings, which nobody had seen while the rule was
    /// made, with the answers the desktop gives.
    func testTheCheckersHeadings() {
        for heading in [
            "Recipient", "Addressee", "Consignee", "Payee", "Next of kin", "Referee", "Reference", "Co-applicant",
            "Joint applicant", "Second applicant", "Spouse details", "Landlord", "Agent", "Broker",
            "Representative", "Attorney", "Proxy", "Supervisor", "Interviewer", "Recruiter", "Physician", "Surgeon",
            "Dentist", "Nurse", "Therapist", "Counsellor", "Coach", "Trainer", "Instructor", "Courier",
            "Technician", "Contractor", "Supplier", "Vendor", "Lessor", "Trustee", "Executor", "Heir",
            "Previous employer", "Bank officer", "Customs officer", "Verified by", "Checked by", "Approved by",
            "Received by", "Witnessed by", "For office use only", "To be completed by the employer",
            "To be filled in by the doctor", "Department head", "HR use", "Dependent", "Child", "Father", "Mother",
            "Friend to notify", "Site engineer", "Delivery driver", "Security guard", "Translator", "المستلم",
            "المرسل إليه", "الكفيل", "الضامن", "الوكيل", "المفوض", "الوسيط", "المندوب", "الشاهد", "الطبيب",
            "الطبيب المعالج", "الممرض", "الصيدلي", "المدرب", "المشرف", "الفني", "المقاول", "المورد", "البائع",
            "المؤجر", "الوصي", "الوريث", "الزوج", "الزوجة", "الأب", "الأم", "الابن", "المعرف", "صاحب العمل السابق",
            "موظف البنك", "للاستخدام الرسمي", "يعبأ من قبل صاحب العمل", "يعبأ من قبل الطبيب", "اعتمده", "راجعه",
            "استلمه", "رئيس القسم", "شؤون الموظفين", "التابع", "المرافق", "المترجم", "حارس الأمن", "مهندس الموقع",
            "سائق التوصيل",
        ] { XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading) }
        for heading in [
            "Applicant", "Applicant details", "Personal details", "Personal information", "Your details",
            "Your information", "About you", "My details", "Employee", "Employee details", "Employee information",
            "Staff member", "Member", "Member details", "Patient", "Patient details", "Student",
            "Student information", "Guest", "Guest details", "Participant", "Candidate", "Claimant", "Insured",
            "Tenant", "Resident", "Requester", "Complainant", "Trainee", "Citizen", "User details",
            "Contact details", "Contact information", "Personal data", "Basic information", "General information",
            "Section 1", "Part A", "Registration form", "Details", "Client", "Client details", "Depositor",
            "Attendee", "Registrant", "Main applicant", "First applicant", "Primary contact", "مقدم الطلب",
            "بيانات مقدم الطلب", "البيانات الشخصية", "المعلومات الشخصية", "بياناتك", "معلوماتك", "بيانات الموظف",
            "معلومات الموظف", "العضو", "بيانات العضو", "بيانات المريض", "بيانات الطالب", "الضيف", "المشارك",
            "المؤمن له", "المستأجر", "المقيم", "صاحب الطلب", "المواطن", "بيانات الاتصال", "معلومات الاتصال",
            "البيانات الأساسية", "معلومات عامة", "القسم الأول", "نموذج تسجيل", "البيانات", "المودع", "المسجل",
            "بيانات صاحب الطلب", "معلومات المتقدم",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
        for (first, second) in [
            ("Owner", "Agent"), ("Owner", "Lessee"), ("Owner", "Representative"), ("Buyer", "Vendor"),
            ("Buyer", "Supplier"), ("Buyer", "Recipient"), ("Property owner", "Occupier"),
            ("Vehicle owner", "Driver"), ("Account owner", "Authorised user"), ("Pet owner", "Veterinarian"),
            ("المالك", "الوكيل"), ("المالك", "المفوض"), ("المشتري", "المورد"), ("المشتري", "المستلم"),
            ("مالك العقار", "الساكن"), ("مالك المركبة", "السائق"), ("مالك العقار", "المستأجر"),
            ("المالك", "المستأجر"),
        ] {
            XCTAssertEqual(asked(under(first) + under(second)), ["1.0", "2.0", "4.0", "5.0"], "\(first), \(second)")
            XCTAssertEqual(asked(under(second) + under(first)), ["1.0", "2.0", "4.0", "5.0"], "\(second), \(first)")
        }
    }

    /// More of what a form calls the person who fills it in, and «الرئيسي»,
    /// which is "main" and not somebody's head (A36).
    func testMoreNamesForThePersonAndTheMainOne() {
        for heading in [
            "Signatory details", "Signatory", "Declarant", "مقدم الطلب الرئيسي", "العنوان الرئيسي", "المتقدم الرئيسي", "النزيل",
            "بيانات النزيل", "المشتكي", "بيانات المشتكي", "الحاضر",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
        for (first, second) in [
            ("Employee", "Signatory"), ("Company", "Signatory"), ("Owner", "Signatory"), ("Declarant", "Importer"), ("Applicant", "Declarant"),
        ] {
            XCTAssertTrue(asked([[first], ["Name:"], [second], ["Mobile:"]]).contains("3.0"), "\(first), \(second)")
        }
        for (first, second) in [("الزائر", "النزيل"), ("الشركة", "المشتكي"), ("الموظف", "المشتكي")] {
            XCTAssertTrue(asked([[first], ["الاسم:"], [second], ["رقم الجوال:"]]).contains("3.0"), "\(first), \(second)")
        }
        for heading in [
            "Authorised signatory", "Bank signatory", "Bank owner", "مالك البنك", "المشتكى عليه", "رئيس القسم", "الرئيس المباشر", "رئيسه",
            "المقر الرئيسي", "المحاضر",
        ] { XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading) }
    }

    /// "Patient" and "Insured" are each what a form calls the person, and
    /// both had their details turned on (A37).
    func testWhereTwoPartsAskForTheSameNeitherIsTurnedOn() {
        let all = ["1.0", "2.0", "4.0", "5.0"]
        for (first, second) in [
            ("Policy holder", "Insured"), ("Patient", "Insured"), ("Student", "Employee"), ("Card holder", "Passenger"), ("المريض", "المؤمن له"),
            ("المريض", "الموظف"), ("صاحب الوثيقة", "المؤمن له"),
        ] { XCTAssertEqual(asked(under(first) + under(second)), all, "\(first), \(second)") }
        // The owner is asked where somebody is insured, or holds the account.
        for other in ["المؤمن له", "صاحب الحساب", "صاحب الوثيقة"] {
            XCTAssertTrue(asked(under("المالك") + under(other)).contains("1.0"), other)
            XCTAssertTrue(asked(under(other) + under("المالك")).contains("4.0"), other)
        }
        // "You" is nobody else, and the other part is asked.
        XCTAssertEqual(asked(under("Your details") + under("Patient")), ["4.0", "5.0"])
        XCTAssertEqual(asked([["المستفيد من الخدمة"], ["بيانات المريض"], ["الاسم:"], ["رقم الجوال:"], ["مقدم الطلب"], ["الاسم:"], ["رقم الجوال:"]]), ["2.0", "3.0"])
        // Only what both ask for.
        XCTAssertEqual(asked([["Patient"], ["Name:"], ["Email:"], ["Insured"], ["Name:"], ["Mobile:"]]), ["1.0", "4.0"])
        // The labels say it as headings do.
        XCTAssertEqual(asked([["Patient name:"], ["Mobile:"], ["Employee name:"], ["Mobile:"], ["Email:"]]), ["0.0", "1.0", "2.0", "3.0"])
        XCTAssertEqual(asked([["اسم المريض:"], ["اسم الموظف:"]]), ["0.0", "1.0"])
        // The same person named twice, or signing at the end.
        XCTAssertEqual(asked(under("Employee details") + under("Employee contact information")), [])
        XCTAssertEqual(asked([["Personal details"], ["Name:"], ["Mobile:"], ["Employee declaration"], ["Name:"]]), [])
        XCTAssertEqual(asked(under("Patient") + under("Contact details")), [])
        XCTAssertEqual(asked(under("الموظف") + under("بيانات الموظفة")), [])
    }

    /// A38: in English "Co-applicant" was known; «المشارك» alone is a
    /// participant, who is the person.
    func testTheOneWhoAppliesWithThePersonIsSomebodyElse() {
        for second in [
            "مقدم الطلب المشارك", "بيانات مقدم الطلب المشارك", "مقدمة الطلب المشاركة", "المتقدم المشارك", "مقدم الطلب الثاني",
            "مقدم الطلب الإضافي", "مقدم طلب ثان", "مقدم الطلب 2", "مقدم الطلب (ب)", "صاحب الطلب الثاني", "صاحب الحساب المشارك",
            "المؤمن له المشارك", "الموظف الثاني",
        ] { XCTAssertEqual(asked(under("مقدم الطلب") + under(second)), ["4.0", "5.0"], second) }
        for heading in [
            "المشارك", "بيانات المشارك", "الموظف المشارك", "الطالب المشارك", "مقدم الطلب الأول", "مقدم الطلب الرئيسي", "مقدم الطلب", "صاحب الطلب",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
    }

    /// A39: «المشترك» is "joint" too, and a subscriber by itself, who is the
    /// person.
    func testTheJointHolderIsSomebodyElseAndWhoTakesPartIsThePerson() {
        for (first, second) in [
            ("مقدم الطلب", "مقدم الطلب المشترك"), ("مقدم الطلب", "مقدمة الطلب المشتركة"), ("المتقدم", "المتقدم المشترك"),
            ("العميل", "العميل المشترك"), ("العميل", "العميل المشارك"), ("صاحب الحساب", "صاحب الحساب المشترك"),
            ("صاحب الحساب", "صاحب الحساب المشارك"), ("المؤمن له", "المؤمن له المشترك"),
        ] {
            XCTAssertEqual(asked(under(first) + under(second)), ["4.0", "5.0"], "\(first), \(second)")
            XCTAssertEqual(asked(under(second) + under(first)), ["1.0", "2.0"], "\(second), \(first)")
        }
        for heading in [
            "المشترك", "بيانات المشترك", "صاحب الحساب المشترك", "المتدرب المشارك في البرنامج", "المشارك في الفعالية", "المشاركة في الورشة",
            "الموظف المشارك في المسابقة", "Program participant", "Event attendee", "Participant in the workshop", "Course participants",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
        for heading in [
            "Program", "Event", "Course", "Program coordinator", "Event host", "البرنامج", "الفعالية", "منسق البرنامج", "المتحدث في الفعالية",
        ] { XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading) }
    }

    /// A40: what has a name of its own. A form for one of them is still the
    /// person's, and who subscribes to something is the person.
    func testUnderACourseOrAHospitalTheNameIsItsOwn() {
        for heading in [
            "الدورة", "بيانات الدورة", "الدورة التدريبية", "معلومات الدورة المطلوبة", "الدورة الأولى", "الدورات التدريبية", "تاريخ الدورة",
            "بيانات المستشفى", "معلومات العيادة", "بيانات المركز", "بيانات المبنى", "Course details", "Hospital details", "Clinic information",
            "Centre details", "Building details", "Training courses", "الخدمة", "مقدم الخدمة", "التأمين", "شركة التأمين", "النادي",
            "موظف التأمين", "المشرف على الخدمة", "Service", "Service provider", "Insurance",
        ] { XCTAssertEqual(asked(under(heading)), ["1.0", "2.0"], heading) }
        for heading in [
            "طلب دورة تدريبية", "تسجيل في دورة", "نموذج الدورة", "بيانات المسجل في الدورة", "بيانات المتدرب والدورة", "تقييم الدورة",
            "بيانات البنك", "زيارة المستشفى", "مريض المستشفى", "Course registration", "Hospital visit", "Clinic patient",
            "Hospital admission form", "المشترك في الخدمة", "بيانات المشتركة في الخدمة", "الموظف المشترك في التأمين",
            "المشترك في التأمين الطبي", "المشارك في التأمين", "المشترك في النادي", "المشترك في البرنامج", "Service subscriber",
            "Subscriber to the service", "Insurance subscriber", "Insurance member",
        ] { XCTAssertEqual(asked(under(heading)), [], heading) }
    }

    private func isArabic(_ text: String) -> Bool { text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } }

    private func under(_ heading: String) -> [[String]] {
        isArabic(heading) ? [[heading], ["الاسم:"], ["رقم الجوال:"]] : [[heading], ["Name:"], ["Mobile:"]]
    }

    /// The ids of the boxes asked about. A row is what stands on one line,
    /// from the right in Arabic; a word with a colon has a box.
    private func asked(_ rows: [[String]]) -> [String] {
        var places: [FormSections.Placed] = []
        var lines: [TextLine] = []
        for (row, cells) in rows.enumerated() {
            let top = CGFloat(40 + row * 30)
            for (column, text) in cells.enumerated() {
                let rtl = text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
                let left = CGFloat(rtl ? 400 - column * 180 : 40 + column * 180), wide = CGFloat(text.count * 5)
                lines.append(TestLines.line(text, x: Float(rtl ? left + 170 - wide : left), y: Float(top), width: Float(wide), height: 12, rtl: rtl))
                guard text.hasSuffix(":") else { continue }
                let box = rtl ? CGRect(x: left, y: top, width: 166 - wide, height: 15) : CGRect(x: left + wide + 4, y: top, width: 166 - wide, height: 15)
                places.append(FormSections.Placed(id: "\(row).\(column)", label: text, rect: box))
            }
        }
        return FormSections.aboutOthers(places, lines: lines).sorted()
    }
}
