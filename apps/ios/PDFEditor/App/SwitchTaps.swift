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

    /// How long a list has to have stood still before a switch in it is
    /// pressed. The finger that stops a gliding list stops it before this
    /// hears of the finger, so the list itself may say that it is at rest.
    static let atRest: TimeInterval = 0.15

    private weak var control: UISwitch?
    private var wasOn = false
    private var began = CGPoint.zero
    /// The lists the last finger was in, which may glide on without it, and
    /// which of them moved last and when.
    private var lists: [NSKeyValueObservation] = []
    private weak var moved: UIScrollView?
    private var movedAt = -TimeInterval.infinity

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
        guard control == nil, (event.allTouches ?? touches).count == 1, let touch = touches.first else {
            giveUp()
            return
        }
        let found = Self.control(under: touch.view)
        let gliding = found.map { glides(around: $0, at: touch.timestamp) } ?? false
        #if DEBUG
        if let found { note(found, gliding, touch) } else { TouchLog.say("down on \(touch.view.map { "\(type(of: $0))" } ?? "nothing")") }
        #endif
        follow(touch.view)
        guard let found, found.isEnabled, !gliding else {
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

    private static func lists(around view: UIView?) -> [UIScrollView] {
        var (found, at) = ([UIScrollView](), view)
        while let one = at {
            if let list = one as? UIScrollView { found.append(list) }
            at = one.superview
        }
        return found
    }

    /// A list still gliding is stopped by the finger, and nothing in it is pressed.
    private func glides(around control: UISwitch, at time: TimeInterval) -> Bool {
        if Self.lists(around: control).contains(where: { $0.isDecelerating || $0.isDragging }) { return true }
        guard let moved, control.isDescendant(of: moved) else { return false }
        return time - movedAt < Self.atRest
    }

    /// Remembers when the lists around a finger move, also after it is gone.
    private func follow(_ view: UIView?) {
        lists = Self.lists(around: view).map { list in
            list.observe(\.contentOffset, options: [.old, .new]) { [weak self] list, change in
                guard change.oldValue != change.newValue else { return }
                MainActor.assumeIsolated {
                    self?.moved = list
                    self?.movedAt = CACurrentMediaTime()
                }
            }
        }
    }

    #if DEBUG
    /// For a test that asks what a finger on a switch met.
    private func note(_ control: UISwitch, _ gliding: Bool, _ touch: UITouch) {
        let around = Self.lists(around: control)
        let ago = movedAt.isFinite ? "\(Int((touch.timestamp - movedAt) * 1000)) ms ago" : "never"
        let was = control.isOn
        TouchLog.say("down on a switch, \(gliding ? "gliding" : "at rest"), decelerating \(around.contains(where: \.isDecelerating)), dragging \(around.contains(where: \.isDragging)), moved \(ago)")
        Task { [weak control] in
            try? await Task.sleep(for: .seconds(1))
            guard let control else { return TouchLog.say("the switch is gone") }
            TouchLog.say("the switch \(control.isOn == was ? "stayed" : "turned")")
        }
    }
    #endif

    /// Whether the press is another's: the switch's own press or drag has
    /// begun, or the list around it took the finger to scroll.
    private static func taken(_ touch: UITouch, from control: UISwitch) -> Bool {
        (touch.gestureRecognizers ?? []).contains { one in
            guard let on = one.view, on.isDescendant(of: control) || one is UIPanGestureRecognizer else { return false }
            return [.began, .changed, .ended].contains(one.state)
        }
    }
}
