@testable import PDFEditor
import UIKit
import UIKit.UIGestureRecognizerSubclass
import XCTest

/// A quick press on a switch counts once: also when the switch, busy as the
/// finger landed, never heard it (iOS 26). What a real finger does is in
/// LibraryUITests and AIAndReadAloudTests.
@MainActor
final class SwitchTapsTests: XCTestCase {
    /// A finger the test moves: UIKit makes none for a unit test.
    private final class Finger: UITouch {
        var on: UIView?
        var at = CGPoint.zero
        var hearing: [UIGestureRecognizer] = []
        override var view: UIView? { on }
        override func location(in view: UIView?) -> CGPoint { at }
        override var gestureRecognizers: [UIGestureRecognizer]? { hearing }
    }

    /// The switch's own press, as far as it got.
    private final class Heard: UIGestureRecognizer {
        var got = State.possible
        override var state: State {
            get { got }
            set { got = newValue }
        }
    }

    private final class Count: NSObject {
        var turns = 0
        @objc func turned() { turns += 1 }
    }

    private lazy var taps = SwitchTaps(target: nil, action: nil)
    private lazy var window = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
    private lazy var control = UISwitch()
    private lazy var count = Count()
    private lazy var finger = Finger()
    private lazy var event = UIEvent()

    override func setUp() async throws {
        window.addSubview(control)
        window.addGestureRecognizer(taps)
        control.addTarget(count, action: #selector(Count.turned), for: .valueChanged)
        finger.on = control
    }

    private func wait() async throws {
        try await Task.sleep(for: SwitchTaps.patience + .milliseconds(150))
    }

    func testAPressTheSwitchNeverHeardTurnsItOnce() async throws {
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        XCTAssertFalse(control.isOn, "the switch has its chance first")
        try await wait()
        XCTAssertTrue(control.isOn)
        XCTAssertEqual(count.turns, 1, "and says so once")
    }

    func testAPressTheSwitchHeardIsLeftToIt() async throws {
        for state in [UIGestureRecognizer.State.began, .changed, .ended] {
            let heard = Heard()
            heard.got = state
            control.addGestureRecognizer(heard)
            finger.hearing = [heard]
            taps.reset()
            taps.touchesBegan([finger], with: event)
            taps.touchesEnded([finger], with: event)
            try await wait()
            XCTAssertFalse(control.isOn, "\(state.rawValue)")
            control.removeGestureRecognizer(heard)
        }
        XCTAssertEqual(count.turns, 0)
    }

    func testASwitchThatTurnsByItselfAfterAllIsNotTurnedBack() async throws {
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        control.setOn(true, animated: false)
        try await wait()
        XCTAssertTrue(control.isOn)
        XCTAssertEqual(count.turns, 0)
    }

    func testADragACancelledTouchADisabledSwitchAndATouchElsewhereTurnNothing() async throws {
        taps.touchesBegan([finger], with: event)
        finger.at = CGPoint(x: 0, y: 30)
        taps.touchesMoved([finger], with: event)
        XCTAssertEqual(taps.state, .failed, "a list is scrolled from a switch")
        taps.reset()

        finger.at = .zero
        taps.touchesBegan([finger], with: event)
        taps.touchesCancelled([finger], with: event)
        taps.reset()

        control.isEnabled = false
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        taps.reset()
        control.isEnabled = true

        finger.on = window
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn)
        XCTAssertEqual(count.turns, 0)
    }
}
