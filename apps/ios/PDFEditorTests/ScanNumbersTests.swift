@testable import PDFEditor
import CoreImage
import UIKit
import Vision
import WarraqCore
import XCTest

/// What Vision makes of the numbers, dates and codes of a scanned page, on
/// this device. The computer's reader was mended for these one by one
/// (11/11/2026 came back as 1/11/2026, A4 as «4م», ٨٧ as AV); the iPhone and
/// iPad read with Apple's, which nobody had measured. Every reading is in the
/// log (`SCAN-NUMBERS`).
@MainActor
final class ScanNumbersTests: XCTestCase {
    /// A label and what stands beside it, a row each.
    private static let english = [
        ("Date", "11/11/2026"), ("Due", "1/2/2027"), ("Invoice", "CN-2026-0457"), ("Paper", "A4"), ("Pages", "5-7"),
        ("Length", "21.5"), ("Total", "1,250.75"), ("Loss", "(450.00)"), ("Phone", "0551234567"), ("VAT", "15%"),
        ("Quantity", "1"), ("IBAN", "SA03 8000 0000 6080 1016 7519"),
    ]
    private static let arabic = [
        ("التاريخ", "١١/١١/٢٠٢٦"), ("الكمية", "٨٧"), ("العمر", "٧٥"), ("المبلغ", "١٢٥٠٫٧٥"), ("الهاتف", "٠٥٥١٢٣٤٥٦٧"),
        ("رقم الفاتورة", "INV-2026-0042"), ("الإجمالي", "3,450.00"), ("الطول", "٢١٫٥"),
    ]

    /// The rows as a page scanned at 200 dpi, grey on white, a little soft.
    private func scan(_ rows: [(String, String)], arabic: Bool, blur: Double = 0.6) throws -> CGImage {
        let size = CGSize(width: 1654, height: 2339)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let picture = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let words: [NSAttributedString.Key: Any] = [
                .font: UIFont(name: arabic ? "GeezaPro" : "TimesNewRomanPSMT", size: 34) ?? .systemFont(ofSize: 34),
                .foregroundColor: UIColor(white: 0.15, alpha: 1),
            ]
            for (row, (label, value)) in rows.enumerated() {
                let y = 200 + CGFloat(row) * 110
                let wide = (label as NSString).size(withAttributes: words).width
                let value = value as NSString
                (label as NSString).draw(at: CGPoint(x: arabic ? 1454 - wide : 200, y: y), withAttributes: words)
                value.draw(at: CGPoint(x: arabic ? 900 - value.size(withAttributes: words).width : 750, y: y), withAttributes: words)
            }
        }
        let drawn = CIImage(cgImage: try XCTUnwrap(picture.cgImage))
        let soft = drawn.clampedToExtent().applyingGaussianBlur(sigma: blur).cropped(to: drawn.extent)
        return try XCTUnwrap(CIContext().createCGImage(soft, from: drawn.extent))
    }

    /// Digits of either script as one, and no spaces.
    private func plain(_ text: String) -> String {
        String(String.UnicodeScalarView(text.unicodeScalars.compactMap { scalar -> Unicode.Scalar? in
            switch scalar.value {
            case 0x0660...0x0669: Unicode.Scalar(scalar.value - 0x0660 + 48)
            case 0x066B: "."
            case 0x066C, 0x060C: ","
            case 0x200E, 0x200F, 0x2066...0x2069: nil
            default: scalar.properties.isWhitespace ? nil : scalar
            }
        }))
    }

    private func read(_ image: CGImage) throws -> Recognition {
        let languages = TextRecognizer.languages(chosen: ["ar", "en"], supported: TextRecognizer.supportedLanguages())
        return try TextRecognizer.recognize(image, languages: languages)
    }

    /// Only measured, as the one below.
    func testNumbersDatesAndCodesMeasured() throws {
        for (name, rows, arabic) in [("English", Self.english, false), ("Arabic", Self.arabic, true)] {
            let reading = try read(scan(rows, arabic: arabic))
            for line in reading.lines { print("SCAN-NUMBERS \(name) \(line.confidence): \(line.text)") }
            let text = plain(reading.text)
            let wrong = rows.map(\.1).filter { !text.contains(plain($0)) }
            print("SCAN-NUMBERS \(name) wrong \(wrong.count) of \(rows.count): \(wrong)")
            XCTAssertFalse(reading.lines.isEmpty, name)
        }
    }

    /// A page lying on its side or on its head is read as the same page
    /// upright is: every value, the lines in their order.
    func testAPageLyingOnItsSideReadsAsItDoesUpright() throws {
        let languages = TextRecognizer.languages(chosen: ["ar", "en"], supported: TextRecognizer.supportedLanguages())
        for (name, rows, arabic) in [("English", Self.english, false), ("Arabic", Self.arabic, true)] {
            let page = CIImage(cgImage: try scan(rows, arabic: arabic))
            let upright = try read(scan(rows, arabic: arabic))
            XCTAssertEqual(upright.turn, 0, name)
            for (way, angle) in [(CGImagePropertyOrientation.left, 90.0), (.down, 180), (.right, -90)] {
                let turned = page.oriented(way)
                let image = try XCTUnwrap(CIContext().createCGImage(turned, from: turned.extent))
                // What Vision says of the first lines: the log tells why a turn was missed.
                let request = VNRecognizeTextRequest()
                request.recognitionLanguages = languages
                try VNImageRequestHandler(cgImage: image).perform([request])
                for line in (request.results ?? []).prefix(3) {
                    print("SCAN-NUMBERS \(name) \(angle) corners \(line.topCandidates(1).first?.string ?? ""): \(line.bottomLeft) to \(line.bottomRight), top \(line.topLeft)")
                }
                let (reading, found) = try TextRecognizer.readAnyWay(image) { try TextRecognizer.recognize($0, languages: languages) }
                print("SCAN-NUMBERS \(name) \(angle) any way \(found): \(reading.text.replacingOccurrences(of: "\n", with: " | "))")
                XCTAssertEqual(found, angle, accuracy: 1, "\(name): how the page lies")
                XCTAssertEqual(plain(reading.text), plain(upright.text), "\(name) turned \(angle)")
            }
        }
    }

    /// And its words are written where they stand: the file says the same
    /// whichever way its page lies.
    func testAPageOnItsSideGetsItsTextInOrder() async throws {
        let page = CIImage(cgImage: try scan(Self.english, arabic: false))
        let context = BatchContext(name: "test", openPassword: nil, ownerPassword: nil, languages: ["ar", "en"], now: .now, locale: Locale(identifier: "en"))
        var texts: [String] = []
        for way in [CGImagePropertyOrientation.up, .left, .down, .right] {
            let turned = page.oriented(way)
            let image = try XCTUnwrap(CIContext().createCGImage(turned, from: turned.extent))
            let made = try await ScanExporter.makePDF(pictures: [image], recognitions: [nil], angles: [0], title: "On its side")
            let done = try await BatchEngine.run(BatchStep(kind: .ocr), on: BatchDoc(bytes: made.bytes), context: context)
            let core = try await Core.open(bytes: done.bytes)
            texts.append(plain(try await core.extractText(page: 0)))
            print("SCAN-NUMBERS written \(way.rawValue): \(texts.last ?? "")")
        }
        XCTAssertTrue(texts[0].contains("1,250.75"), texts[0])
        for text in texts.dropFirst() { XCTAssertEqual(text, texts[0]) }
    }

    /// The letters of the lines vote on how the page lies.
    func testAStampOnItsSideDoesNotTurnThePage() {
        let right = CGVector(dx: 300, dy: 4), up = CGVector(dx: -2, dy: 90), left = CGVector(dx: -300, dy: 1), down = CGVector(dx: 0, dy: -80)
        XCTAssertEqual(TextRecognizer.turn(of: [(40, right), (12, up)]), 0)
        XCTAssertEqual(TextRecognizer.turn(of: [(40, up), (3, right)]), 90)
        XCTAssertEqual(TextRecognizer.turn(of: [(40, left)]), 180)
        XCTAssertEqual(TextRecognizer.turn(of: [(40, down)]), 270)
        XCTAssertEqual(TextRecognizer.turn(of: [(10, up), (10, right)]), 0, "no side has most of them")
        XCTAssertEqual(TextRecognizer.turn(of: []), 0)
    }

    /// A page lying on its side or on its head, and a poor copy: how many of
    /// its values Vision reads by itself, and how sure it is of each line.
    func testTurnedAndPoorPagesMeasured() throws {
        for (name, rows, arabic) in [("English", Self.english, false), ("Arabic", Self.arabic, true)] {
            let page = CIImage(cgImage: try scan(rows, arabic: arabic))
            var pages: [(String, CGImage)] = [("soft", try scan(rows, arabic: arabic, blur: 3)), ("very soft", try scan(rows, arabic: arabic, blur: 6))]
            for (turn, way) in [("right", CGImagePropertyOrientation.right), ("left", .left), ("down", .down)] {
                let turned = page.oriented(way)
                pages.append((turn, try XCTUnwrap(CIContext().createCGImage(turned, from: turned.extent))))
            }
            for (kind, image) in pages {
                let reading = try read(image)
                let text = plain(reading.text)
                let right = rows.count { text.contains(plain($0.1)) }
                let sure = reading.lines.map { String(format: "%.1f", $0.confidence) }.joined(separator: " ")
                let tall = reading.lines.count { $0.box.height > $0.box.width }
                print("SCAN-NUMBERS \(name) \(kind): \(right) of \(rows.count) values, \(reading.lines.count) lines (\(tall) upright), sure \(sure)")
                print("SCAN-NUMBERS \(name) \(kind) text: \(reading.text.replacingOccurrences(of: "\n", with: " | "))")
            }
        }
    }
}
