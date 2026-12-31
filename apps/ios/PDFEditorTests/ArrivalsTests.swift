@testable import PDFEditor
import WarraqCore
import XCTest

/// Files shared to the app: taken in at the top of My documents whatever
/// their own date, one opened at once, several listed as new, and nothing
/// the person is working on pushed aside.
@MainActor
final class ArrivalsTests: XCTestCase {
    private var folder: URL!
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }
    private var inbox: URL { folder.appending(path: "Inbox", directoryHint: .isDirectory) }
    private var store: ArrivalsStore { ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")) }
    private let old = Date(timeIntervalSince1970: 1_500_000_000)

    override func setUp() async throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "ArrivalsTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        for url in [documents, inbox] { try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func library() -> LibraryModel {
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                                   documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"),
                                   arrivalsStore: store, inboxURL: inbox)
        library.refresh()
        return library
    }

    private func fixture(_ name: String = "coretext-sfarabic-mixed-invoice") throws -> URL {
        try XCTUnwrap(Bundle(for: ArrivalsTests.self).url(forResource: name, withExtension: "pdf"))
    }

    /// A PDF made years ago, shared `ago` seconds ago the way the extension does it.
    @discardableResult
    private func share(_ name: String, ago: TimeInterval = 0) throws -> URL {
        let source = folder.appending(path: "source-\(UUID().uuidString).pdf")
        try FileManager.default.copyItem(at: fixture(), to: source)
        ShareInbox.stamp(source, old)
        return try ShareInbox.put(source, named: name, in: inbox, now: Date.now.addingTimeInterval(-ago))
    }

    private func existing(_ name: String) throws {
        let file = documents.appending(path: name)
        try FileManager.default.copyItem(at: fixture(), to: file)
        ShareInbox.stamp(file, Date.now.addingTimeInterval(-60))
    }

    func testASharedFileIsFirstAndOpensByItself() throws {
        try existing("Yesterday.pdf")
        try share("عقد.pdf")
        let library = library()
        library.takeInbox()
        XCTAssertEqual(library.documents.map(\.name), ["عقد", "Yesterday"], "an old PDF shared now comes first")
        XCTAssertEqual(library.opened?.name, "عقد")
        XCTAssertEqual(library.opened?.arrived, true, "its quick options are offered")
        XCTAssertTrue(library.justAdded.isEmpty, "opened is no longer new")
        XCTAssertTrue(store.load().isEmpty)
        XCTAssertTrue(library.tookArrivals)
        library.closeDocument()
    }

    func testAnOldFileLeftByAnEarlierExtensionComesFirstToo() throws {
        try existing("Yesterday.pdf")
        let left = inbox.appending(path: "Old.pdf")
        try FileManager.default.copyItem(at: fixture(), to: left)
        ShareInbox.stamp(left, old)
        let library = library()
        library.takeInbox(mayOpen: false)
        XCTAssertEqual(library.documents.map(\.name), ["Old", "Yesterday"])
    }

    func testSeveralAreListedNewestFirstUntilOpened() throws {
        try share("A.pdf", ago: 30)
        try share("B.pdf", ago: 20)
        try share("C.pdf", ago: 10)
        let library = library()
        library.takeInbox()
        XCTAssertNil(library.opened)
        XCTAssertEqual(library.homeRequests, 1)
        XCTAssertEqual(library.justAdded.map(\.name), ["C", "B", "A"])

        library.open(new: library.justAdded[1], quickly: .summarize)
        XCTAssertEqual(library.opened?.quickOption, .summarize)
        XCTAssertEqual(library.justAdded.map(\.name), ["C", "A"])

        // Still new after the app is closed and opened again.
        let next = self.library()
        XCTAssertEqual(next.justAdded.map(\.name), ["C", "A"])
        // Renamed, it is still new; deleted, it is gone from the list.
        let renamed = try XCTUnwrap(next.rename(next.justAdded[0].url, to: "Contract"))
        XCTAssertEqual(Set(next.justAdded.map(\.name)), ["Contract", "A"])
        next.trash([renamed])
        XCTAssertEqual(next.justAdded.map(\.name), ["A"])
        next.clearArrivals()
        XCTAssertTrue(next.justAdded.isEmpty)
        XCTAssertEqual(Set(next.documents.map(\.name)), ["A", "B"], "Clear leaves the files")
        library.closeDocument()
    }

    func testWorkInProgressIsNotPushedAside() async throws {
        try existing("Mine.pdf")
        let library = library()
        let model = try DocumentModel(url: documents.appending(path: "Mine.pdf"))
        let screen = model.screen
        await model.load()
        library.opened = model
        screen.markup = true
        try share("New.pdf")
        library.takeInbox()
        XCTAssertTrue(library.opened === model, "a tool is open")
        XCTAssertEqual(library.justAdded.map(\.name), ["New"])
        XCTAssertNotNil(library.notice)

        screen.markup = false
        struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }
        try await model.apply("pages.rotate", args: Rotate(pages: [0], quarterTurns: 1))
        try share("Newer.pdf")
        library.takeInbox()
        XCTAssertTrue(library.opened === model, "changes are not saved")
        XCTAssertEqual(library.justAdded.map(\.name), ["Newer", "New"])
        library.closeDocument()
    }

    func testAWidgetTapWinsInEitherOrder() throws {
        try share("New.pdf")
        let library = library()
        library.takeInbox()
        XCTAssertEqual(library.opened?.name, "New")
        library.handle(.search("x"))
        XCTAssertEqual(library.justAdded.map(\.name), ["New"], "still new: the person asked for something else")
        library.closeDocument()

        let other = self.library()
        other.clearArrivals()
        other.handle(.search("x"))
        try share("Second.pdf")
        other.takeInbox()
        XCTAssertNil(other.opened)
        XCTAssertEqual(other.justAdded.map(\.name), ["Second"])
    }

    func testTheInboxGivesOnlyWholePDFs() throws {
        try Data("half".utf8).write(to: inbox.appending(path: ".half.part"))
        let stale = inbox.appending(path: ".stale.part")
        try Data("half".utf8).write(to: stale)
        ShareInbox.stamp(stale, old)
        XCTAssertEqual(try share("download").lastPathComponent, "download.pdf", "a name with no ending gets one")
        XCTAssertEqual(try share(".pdf").lastPathComponent, "Document.pdf")
        XCTAssertEqual(try share("download.pdf").lastPathComponent, "download 2.pdf")
        XCTAssertEqual(ShareInbox.waiting(in: inbox).count, 3)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stale.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: inbox.appending(path: ".half.part").path))
    }

    func testADamagedListReadsAsEmpty() throws {
        try Data("{not json".utf8).write(to: store.fileURL)
        XCTAssertEqual(store.load(), [])
        try share("New.pdf")
        let library = library()
        library.takeInbox(mayOpen: false)
        XCTAssertEqual(library.justAdded.map(\.name), ["New"])
    }

    // MARK: - Autofill without a model

    private func key(_ label: String, name: String = "field1", among keys: [ProfileKey] = ProfileKey.allCases) -> ProfileKey? {
        WordListEngine.key(for: FieldDescription(name: name, label: label, current: "", page: 1), among: keys)
    }

    func testTheWordListKnowsWhatAFieldAsksFor() {
        XCTAssertEqual(key("الاسم الكامل:"), .nameArabic)
        XCTAssertEqual(key("Full name"), .nameEnglish)
        XCTAssertEqual(key("الاسم بالإنجليزية"), .nameEnglish)
        XCTAssertEqual(key("رَقْم الهُويّة"), .nationalID)
        XCTAssertEqual(key("Mobile no."), .phone)
        XCTAssertEqual(key("E-mail"), .email)
        XCTAssertEqual(key("جهة العمل"), .employer)
        XCTAssertEqual(key("تاريخ الميلاد"), .dateOfBirth)
        XCTAssertEqual(key("رقم الآيبان"), .iban)
        XCTAssertEqual(key("", name: "mobile_no"), .phone)
        XCTAssertEqual(key("", name: "fullName"), .nameEnglish)
        XCTAssertEqual(key("Name", among: [.nameArabic]), .nameArabic, "the only name there is")
        // Details the profile does not keep never take another's value.
        XCTAssertNil(key("Passport number", name: "email"))
        XCTAssertNil(key("اسم البنك"))
        XCTAssertNil(key("Company VAT number"))
        XCTAssertNil(key("Signature"))
        XCTAssertNil(key("المدينة"))
    }

    func testAFormIsProposedForWithNoModel() async throws {
        let model = DocumentModel(bytes: try Data(contentsOf: fixture("acroform-pdflib-arabic-fields")), name: "form")
        await model.load()
        XCTAssertTrue(FormAutofill.hasTextFields(model.pdf))
        var profile = Profile()
        profile.email = "m@example.com"
        let autofill = FormAutofillModel(model: model, engine: WordListEngine(), profile: Profile())
        await autofill.start()
        XCTAssertEqual(autofill.state, .noProfile)
        await autofill.detailsChanged(profile)
        XCTAssertEqual(autofill.state, .proposed)
        XCTAssertEqual(autofill.proposals.map(\.value), ["m@example.com"])
        model.close()
    }

    /// Apple's model on, ZOOD's not fetched, an Arabic document: Summarize
    /// gave an error where a phone with no model at all gave a summary.
    func testAnArabicFileIsSummarizedWhereAppleDoesNotReadArabic() async throws {
        let model = DocumentModel(bytes: try Data(contentsOf: fixture("chrome-notonaskh-justified-3pages")), name: "report")
        await model.load()
        let engine = RoutedEngine(zood: nil, apple: FakeEngine(), appleReadsArabic: false)
        let assistant = AIAssistant(model: model, engine: engine)
        await assistant.run()
        guard case .answered = assistant.state else { return XCTFail("\(assistant.state)") }
        XCTAssertTrue(assistant.pickedSentences)
        // A question needs a model: it still says so.
        assistant.task = .ask
        assistant.question = "ما هو ورّاق؟"
        await assistant.run()
        guard case .failed = assistant.state else { return XCTFail("\(assistant.state)") }
        model.close()
    }

    /// Whose detail a label asks for: the desktop's own cases (`whose.test.ts`).
    func testTheWordListKnowsWhoseDetailIsAskedFor() {
        let own: [(WordListEngine.Target, [String])] = [
            (.nameEn, [
                "Name", "Full name:", "1. Name", "Employee name", "Applicant’s full name", "Name (as shown in passport)",
                "Name as per ID", "NAME *", "Please print your name", "Customer name", "Name & Signature",
            ]),
            (.nameAr, [
                "الاسم", "اسم الموظف", "اسم مقدم الطلب", "الاسم الرباعي", "الاسم كما في الهوية", "الاسم حسب جواز السفر",
                "اسم العميل", "اسم المشترك", "اسم الموظف / Employee Name", "اسمك الكامل",
            ]),
            (.nationalId, [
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
            (.birthDate, [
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
            (.bankHolder, [
                "Account holder name", "اسم صاحب الحساب",
            ]),
            (.bankName, [
                "Name of bank", "اسم البنك",
            ]),
            (.addressCity, [
                "City", "اسم المدينة",
            ]),
            (.address, [
                "Home address", "عنوان السكن العنوان", "Permanent address",
            ]),
            (.jobTitle, [
                "Job title", "Position", "المسمى الوظيفي",
            ]),
        ]
        for (target, labels) in own {
            for label in labels { XCTAssertEqual(WordListEngine.read(label), .detail(target), label) }
        }
        let notTheirs = [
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
        for label in notTheirs {
            if case let .detail(target) = WordListEngine.read(label) { XCTFail("\(label) read as \(target)") }
        }
        XCTAssertNil(key("Phone", name: "emergency_phone"))
        XCTAssertNil(key("Project name", name: "name"))
        XCTAssertNil(key("", name: "managerName"))
        XCTAssertEqual(key("Full name", name: "topmostSubform[0].Page1[0].f1_name_x[0]"), .nameEnglish)
        let hinted = FieldDescription(name: "Text1", label: "Name", current: "", page: 1, hint: "Manager name")
        XCTAssertNil(WordListEngine.key(for: hinted, among: ProfileKey.allCases))
    }

    /// Whatever a model answers, another person's box is not proposed for.
    func testAModelCannotGiveAnotherPersonsBoxTheseDetails() {
        var profile = Profile()
        profile.phone = "0500000000"
        func field(_ label: String) -> FillableField {
            FillableField(name: label, label: label, tooltip: "", current: "", page: 0, rect: .zero)
        }
        let fields = [field("Mobile number"), field("Emergency contact number")]
        let said = fields.map { FieldAssignment(field: $0.name, profileKey: .phone, documentQuote: nil) }
        XCTAssertEqual(FormAutofill.check(said, fields: fields, profile: profile, documentText: "").map(\.field.name), ["Mobile number"])
    }
}
