@testable import PDFEditor
import UIKit
import UIKit.UIGestureRecognizerSubclass
import XCTest

/// A quick press on a switch counts once: also when the switch, busy as the
/// finger landed, never heard it (iOS 26). What a real finger does is in
/// SwitchUITests and AIAndReadAloudTests.
@MainActor
final class SwitchTapsTests: XCTestCase {
    /// A finger the test moves: UIKit makes none for a unit test.
    private final class Finger: UITouch {
        var on: UIView?
        var at = CGPoint.zero
        override var timestamp: TimeInterval { CACurrentMediaTime() }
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

    private final class Scroll: UIPanGestureRecognizer {
        override var state: State {
            get { .began }
            set {}
        }
    }

    /// A list that still glides from the flick before.
    private final class Gliding: UIScrollView {
        var glides = true
        override var isDecelerating: Bool { glides }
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

    /// A finger put down to stop a gliding list, and one the list took to
    /// scroll, press nothing in it.
    func testAFingerThatStopsOrScrollsTheListTurnsNothing() async throws {
        let list = Gliding(frame: window.bounds)
        window.addSubview(list)
        list.addSubview(control)
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn, "the list was gliding")
        taps.reset()

        list.glides = false
        let scroll = Scroll()
        list.addGestureRecognizer(scroll)
        finger.hearing = [scroll]
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn, "the list had the finger")
        taps.reset()

        finger.hearing = []
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertTrue(control.isOn, "a list at rest keeps nothing from its switch")
        XCTAssertEqual(count.turns, 1)
    }

    /// The finger that stops a gliding list stops it before it is heard of
    /// here: the list says it is at rest, and only its last move tells.
    func testAListThatMovedJustNowTurnsNothingUntilItHasRested() async throws {
        let list = UIScrollView(frame: window.bounds)
        list.contentSize = CGSize(width: 200, height: 2000)
        window.addSubview(list)
        list.addSubview(control)
        finger.on = list
        taps.touchesBegan([finger], with: event)
        taps.reset()
        list.contentOffset.y = 300

        finger.on = control
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn, "the list moved just now")
        taps.reset()

        try await Task.sleep(for: .seconds(SwitchTaps.atRest))
        taps.touchesBegan([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertTrue(control.isOn, "the list has rested")
        XCTAssertEqual(count.turns, 1)
    }

    func testADragACancelledTouchADisabledSwitchAndATouchElsewhereTurnNothing() async throws {
        taps.touchesBegan([finger], with: event)
        finger.at = CGPoint(x: 0, y: 30)
        taps.touchesMoved([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn, "a list is scrolled from a switch")
        taps.reset()

        finger.at = .zero
        taps.touchesBegan([finger], with: event)
        taps.touchesCancelled([finger], with: event)
        taps.touchesEnded([finger], with: event)
        try await wait()
        XCTAssertFalse(control.isOn, "the system took the finger back")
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
