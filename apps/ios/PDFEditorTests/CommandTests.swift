@testable import PDFEditor
import XCTest

/// What Ask ZOOD on the iPhone takes for a command, and which file it opens
/// (rows P21 and P22 of the break-test, 2026-12-31): a tool's word anywhere
/// in a sentence was enough, so 12 of 12 ordinary requests opened a tool,
/// and "open it" opened "Credit note 14".
@MainActor
final class CommandTests: XCTestCase {
    func testOrdinaryRequestsAreForTheModel() {
        let requests = [
            "اكتب لي فقرة حول السعودية", "كم عدد سكان الرياض", "متى ينزل المرتب", "اكتب رسالة أطلب فيها دعم المدير", "عندي مشكلة مع زميلي في العمل",
            "اكتب نص عن تنظيم الوقت", "Write a paragraph about the Watergate scandal", "Tell me about cloud computing",
            "Write an email that says I will join the meeting", "Help me write a reply to a customer", "Find me a good title for my report",
            "Give me ideas for a holiday resort", "how do I compress a file?", "what is the total on this invoice", "كيف أوقّع ملف PDF؟",
            "Convert 500 dollars to riyals", "حول 100 دولار إلى ريال", "Join the meeting at 3", "رتب لي جدول سفر", "نظم لي وقتي",
            "Combine these ideas into one plan", "اجمع أرقام الفاتورة", "Write an email about my presentation", "Give me tips for a good presentation",
            "summarize the last world cup", "Write a summary of the last decade", "دور المدير في الشركة", "ضغط الدم المرتفع", "عندي ضغط في العمل",
            "تقرير حول الدعم", "Open an account at the bank", "Merge these two sentences", "Sort out my life", "Split the bill between us",
            "I need help with my homework", "اقسم بالله", "سكان جدة", "help me sort my thoughts in order", "What's a cloud?", "Can I compress a file?",
            "هل أقدر أضغط الملف", "Write a review of this presentation", "اكتب رد على دعوة العرض التقديمي", "مقسم الكهرباء",
            "The camera on my phone is broken", "Support the team with a message", "صور القطط الجميلة", "امسح الطاولة", "تحويل بنكي 500 ريال",
            "Convert this report into a poem", "Watermark meaning", "find some ideas", "معنى كلمة سحابة", "I love sorting things",
            "Who won the last match", "Summarize the news", "لخص لي كتاب الأمير",
        ]
        for request in requests {
            XCTAssertNil(CommandBook.match(request), "“\(request)” was taken for a command")
        }
    }

    /// Written without the shadda, "number", "about", "department" and
    /// "termination" are the same words as "number", "convert", "split" and
    /// "separate" said to someone: "رقم الفاتورة" opened Quick tools.
    func testANounThatLooksLikeACommandIsForTheModel() {
        for request in ["رقم الفاتورة", "رقم جواز السفر", "رقم الهوية", "رقم العقد", "رقم البطاقة", "رقم الملف", "رقمه", "حول العقد", "حول هذه الفاتورة",
                        "قسم العقود", "قسم الفواتير", "فصل العقد"] {
            XCTAssertNil(CommandBook.match(request), "“\(request)” was taken for a command")
        }
        for command in ["رقّم الصفحات", "رقم الصفحات", "رقم كل الصفحات", "رقم لي الصفحات", "رقّم الملف", "ارقم الصفحات", "حوّل العقد", "حول العقد إلى وورد", "حول الفاتورة لإكسل",
                        "حول الملف", "حول لي هذا الملف", "قسّم العقد", "قسم العقد إلى جزئين", "قسم الصفحات", "أبغى أقسم العقد", "افصل العقد", "فصل الصفحات"] {
            XCTAssertEqual(CommandBook.match(command), .tool(.quickTools), command)
        }
    }

    func testCommandsStayCommands() {
        let commands: [(String, CommandBook.Command)] = [
            ("merge my scans", .tool(.combine)), ("ادمج الملفات", .tool(.combine)), ("رتب ملفاتي", .tool(.sort)),
            ("convert to excel", .tool(.quickTools)), ("open the lease", .open("the lease")), ("ابحث عن عقد", .search("عقد")),
            ("make me a presentation about our new service", .presentation), ("summarize the last file", .summarizeLast),
            ("لخّص آخر مستند لي", .summarizeLast), ("اكتب عرضًا تقديميًا عن توفير الطاقة في المنزل", .presentation),
            ("اضغط ملف PDF", .tool(.quickTools)), ("«ادمج ملفاتي الممسوحة»", .tool(.combine)), ("«افتح عقد الإيجار»", .open("عقد الإيجار")),
            ("Compress a PDF", .tool(.quickTools)), ("scan", .tool(.scan)), ("compress", .tool(.quickTools)), ("convert to word", .tool(.quickTools)),
            ("Please compress this file", .tool(.quickTools)), ("Can you merge these two files for me?", .tool(.combine)),
            ("I want to scan my passport", .tool(.scan)), ("امسح جوازي", .tool(.scan)), ("امسح لي المستند ضوئياً", .tool(.scan)),
            ("مسح ضوئي", .tool(.scan)), ("help", .tool(.help)), ("help me", .tool(.help)), ("ساعدني", .tool(.help)), ("مساعدة", .tool(.help)),
            ("I need help", .tool(.help)), ("عندي مشكلة", .tool(.help)), ("report a problem with signing", .tool(.help)), ("onedrive", .tool(.cloud)),
            ("open google drive", .tool(.cloud)), ("افتح السحابة", .tool(.cloud)), ("افتح ون درايف", .tool(.cloud)),
            ("page numbers", .tool(.quickTools)), ("add page numbers to the bottom right corner", .tool(.quickTools)),
            ("Add a watermark saying Confidential", .tool(.quickTools)), ("أضف علامة مائية", .tool(.quickTools)),
            ("make this file smaller", .tool(.quickTools)), ("أبغى أحول الملف إلى بوربوينت", .tool(.quickTools)),
            ("حوّل هذا الملف إلى وورد", .tool(.quickTools)), ("حول الملف للوورد", .tool(.quickTools)), ("ممكن تضغط الملف", .tool(.quickTools)),
            ("صغر حجم الملف", .tool(.quickTools)), ("فك القفل عن الملف", .tool(.quickTools)), ("قسم الملف", .tool(.quickTools)),
            ("split the contract", .tool(.quickTools)), ("rotate the pages", .tool(.quickTools)), ("صور إلى PDF", .tool(.create)),
            ("photos to pdf", .tool(.create)), ("convert photos to pdf", .tool(.create)), ("صور مستند", .tool(.scan)), ("sort", .tool(.sort)),
            ("organize my files", .tool(.sort)), ("نظم الملفات", .tool(.sort)), ("Sort with ZOOD", .tool(.sort)), ("رتب مع زود", .tool(.sort)),
            ("batch", .tool(.batch)), ("ملفات كثيرة", .tool(.batch)), ("open the camera", .tool(.scan)), ("سكانر", .tool(.scan)),
            ("search for Aramco", .search("Aramco")), ("Find the lease", .search("lease")), ("ابحث لي عن عقد أرامكو", .search("عقد أرامكو")),
            ("دور لي على فاتورة الكهرباء", .search("فاتورة الكهرباء")), ("search my files for INV-2044", .search("INV-2044")),
            ("find a contract with Aramco", .search("a contract with Aramco")), ("افتح لي عقد المكتب", .open("عقد المكتب")),
            ("open the lease please", .open("the lease")), ("open it", .open("it")), ("سوي لي عرض تقديمي عن المبيعات", .presentation),
            ("أنشئ عرضًا تقديميًا حول المبيعات", .presentation), ("Write slides about our Q3 sales", .presentation),
            ("I need a presentation for Monday", .presentation), ("Create a deck on safety", .presentation),
            ("جهز العرض التقديمي عن الميزانية", .presentation), ("convert this PDF to PowerPoint", .tool(.quickTools)),
            ("Scan the invoice and send it", .tool(.scan)), ("Merge the lease and the invoice", .tool(.combine)),
            ("ادمج العقد مع الفاتورة", .tool(.combine)), ("quick tools", .tool(.quickTools)), ("أدوات سريعة", .tool(.quickTools)),
            ("split it", .tool(.quickTools)), ("اضغطه", .tool(.quickTools)), ("cloud drives", .tool(.cloud)),
            ("get my file from onedrive", .tool(.cloud)), ("Turn this PDF into Word", .tool(.quickTools)), ("go to google drive", .tool(.cloud)),
            ("رقّم الصفحات", .tool(.quickTools)), ("الدعم الفني", .tool(.help)),
        ]
        for (said, command) in commands {
            XCTAssertEqual(CommandBook.match(said), command, "“\(said)”")
        }
    }

    func testOnlyTheFileThatWasNamedIsOpened() {
        let mine = files(["Credit note 14", "عقد إيجار المكتب", "Meeting with Ahmed"])
        for said in ["it", "the salary with bonus", "الملف في المجلد", "credit note 15", "عقد إيجار الشقة", "the file", "Meeting with Sara", "a", "ed"] {
            XCTAssertNil(CommandBook.bestDocument(named: said, in: mine)?.name, "“\(said)” names none of these")
        }
        let named = [
            ("the credit note", "Credit note 14"), ("credit note ١٤", "Credit note 14"), ("عقد الايجار", "عقد إيجار المكتب"),
            ("ملف ايجار المكتب", "عقد إيجار المكتب"), ("my meeting with ahmed", "Meeting with Ahmed"), ("my last file", "Credit note 14"), ("آخر ملف", "Credit note 14"),
        ]
        for (said, name) in named { XCTAssertEqual(CommandBook.bestDocument(named: said, in: mine)?.name, name, "“\(said)”") }
        XCTAssertEqual(CommandBook.bestDocument(named: "invoices", in: files(["Invoice 3", "Invoice"]))?.name, "Invoice", "the closest name")
        XCTAssertEqual(CommandBook.bestDocument(named: "invoice", in: files(["Invoice 9", "Invoice 3"]))?.name, "Invoice 9", "the newest of two")
        XCTAssertEqual(CommandBook.bestDocument(named: "lease contract", in: files(["LeaseContract-2026"]))?.name, "LeaseContract-2026")
        XCTAssertEqual(CommandBook.bestDocument(named: "فاتورتي", in: files(["فاتورة الكهرباء"]))?.name, "فاتورة الكهرباء")
        XCTAssertNil(CommandBook.bestDocument(named: "عقد أمين", in: files(["عقد أمينة"])), "another person's")
    }

    /// The name of one of the person's own files is enough for a tool.
    func testAToolTakesAFileByItsName() {
        XCTAssertEqual(CommandBook.match("compress Aramco offer", documents: files(["Aramco offer 2026"])), .tool(.quickTools))
        XCTAssertNil(CommandBook.match("compress Aramco offer", documents: files(["Lease"])))
    }

    private func files(_ names: [String]) -> [LocalDocument] {
        names.map { LocalDocument(url: URL(filePath: "/tmp/\($0).pdf"), name: $0, size: 1, modified: .now) }
    }
}
