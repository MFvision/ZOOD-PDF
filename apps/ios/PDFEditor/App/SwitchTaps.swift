import UIKit
import UIKit.UIGestureRecognizerSubclass

/// A quick press on a switch always counts.
///
/// Since iOS 26 a switch begins to listen a moment after the finger lands, by
/// a timer. When the app is busy in that moment and the finger is gone again
/// before the timer has had its turn, the switch drops the press and says
/// nothing. On an iPad's simulator Autofill's switch lost 19 of 34 quick
/// presses that way and none of 48 longer ones (2027-01-01, run 53114493321),
/// and so did "Scans only" in the search's filters: 13 of 16 without this and
/// none with it (run 53122389617). Other apps met the same.
///
/// This looks on at every window's touches and takes none of them. When a
/// quick press on a switch ends and the switch never began to hear it, the
/// switch is turned here, and says so as it always does. A press the switch
/// did hear is left alone, so none counts twice.
final class SwitchTaps: UIGestureRecognizer {
    /// How far a finger may wander and still have pressed.
    private static let reach: CGFloat = 10
    /// How long the switch has to turn by itself after all.
    static let patience = Duration.milliseconds(50)

    private weak var control: UISwitch?
    private var wasOn = false
    private var began = CGPoint.zero

    /// Looks on in `window`, once.
    static func watch(_ window: UIWindow) {
        guard #available(iOS 26, *) else { return }
        guard !(window.gestureRecognizers ?? []).contains(where: { $0 is SwitchTaps }) else { return }
        let taps = SwitchTaps(target: nil, action: nil)
        taps.cancelsTouchesInView = false
        taps.delaysTouchesBegan = false
        taps.delaysTouchesEnded = false
        window.addGestureRecognizer(taps)
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        // A second finger, or one beside every switch, is none of this.
        guard control == nil, (event.allTouches ?? touches).count == 1, let touch = touches.first,
              let found = Self.control(under: touch.view), found.isEnabled, !Self.listMoves(under: found) else {
            giveUp()
            return
        }
        control = found
        wasOn = found.isOn
        began = touch.location(in: view)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let at = touches.first?.location(in: view) else { return }
        if hypot(at.x - began.x, at.y - began.y) > Self.reach { giveUp() }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        defer { state = .failed }
        guard let control, let touch = touches.first, !Self.taken(touch, from: control) else { return }
        let wasOn = wasOn
        Task { @MainActor [weak control] in
            try? await Task.sleep(for: Self.patience)
            guard let control, control.isEnabled, !control.isTracking, control.isOn == wasOn else { return }
            control.setOn(!wasOn, animated: true)
            control.sendActions(for: .valueChanged)
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        giveUp()
    }

    private func giveUp() {
        control = nil
        state = .failed
    }

    override func reset() {
        super.reset()
        control = nil
    }

    private static func control(under view: UIView?) -> UISwitch? {
        var at = view
        while let one = at {
            if let found = one as? UISwitch { return found }
            at = one.superview
        }
        return nil
    }

    /// A list still gliding is stopped by the finger, and nothing in it is pressed.
    private static func listMoves(under control: UISwitch) -> Bool {
        var at = control.superview
        while let one = at {
            if let list = one as? UIScrollView, list.isDecelerating || list.isDragging { return true }
            at = one.superview
        }
        return false
    }

    /// Whether the press is another's: the switch's own press or drag has
    /// begun, or the list around it took the finger to scroll.
    private static func taken(_ touch: UITouch, from control: UISwitch) -> Bool {
        (touch.gestureRecognizers ?? []).contains { one in
            guard let on = one.view, on.isDescendant(of: control) || one is UIPanGestureRecognizer else { return false }
            return [.began, .changed, .ended].contains(one.state)
        }
    }
}
