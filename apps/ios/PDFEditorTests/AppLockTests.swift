@testable import PDFEditor
import UIKit
import XCTest

/// The app lock lies over everything the app shows. It was once drawn over
/// the Library's own view, under any sheet, and over no other window.
@MainActor
final class AppLockTests: XCTestCase {
    private var was: Any?

    override func setUp() async throws {
        was = UserDefaults.standard.object(forKey: SettingsKey.appLock)
    }

    override func tearDown() async throws {
        AppLock.shared.letIn()
        UserDefaults.standard.set(was, forKey: SettingsKey.appLock)
    }

    private var scenes: [UIWindowScene] {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    }

    /// The windows of a scene that lie over alerts and are seen.
    private func covers(_ scene: UIWindowScene) -> [UIWindow] {
        scene.windows.filter { !$0.isHidden && $0.accessibilityViewIsModal && $0.windowLevel.rawValue > UIWindow.Level.alert.rawValue }
    }

    func testTheLockLiesOverASheetAndGivesTheKeyboardBack() async throws {
        let scene = try XCTUnwrap(scenes.first, "the app has a window")
        let front = try XCTUnwrap(scene.keyWindow ?? scene.windows.first)
        let sheet = UIViewController()
        let root = try XCTUnwrap(front.rootViewController)
        root.present(sheet, animated: false)
        defer { sheet.dismiss(animated: false) }

        UserDefaults.standard.set(true, forKey: SettingsKey.appLock)
        AppLock.shared.lock()
        XCTAssertEqual(AppLock.shared.state, .locked)
        for scene in scenes {
            XCTAssertEqual(covers(scene).count, 1, "one cover over each window")
        }
        let middle = CGPoint(x: front.bounds.midX, y: front.bounds.midY)
        let cover = try XCTUnwrap(covers(scene).first)
        XCTAssertNotNil(cover.hitTest(middle, with: nil), "a finger lands on the lock")
        XCTAssertFalse(front.isKeyWindow, "what is typed doesn't reach the page behind")

        // Locked twice (left again before it was opened): still one.
        AppLock.shared.lock()
        XCTAssertEqual(covers(scene).count, 1)

        AppLock.shared.letIn()
        XCTAssertEqual(AppLock.shared.state, .unlocked)
        XCTAssertTrue(covers(scene).isEmpty, "nothing is left over the app")
        XCTAssertTrue(front.isKeyWindow, "and the keyboard is the app's again")
    }

    func testNothingIsLockedWhileTheLockIsOff() throws {
        UserDefaults.standard.set(false, forKey: SettingsKey.appLock)
        AppLock.shared.lock()
        XCTAssertEqual(AppLock.shared.state, .unlocked)
        XCTAssertTrue(scenes.allSatisfy { covers($0).isEmpty })
    }
}
