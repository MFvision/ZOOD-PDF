import UIKit
import UIKit.UIGestureRecognizerSubclass

/// A one-finger drag on a page that knows where the finger came down. UIKit
/// calls a drag begun only once the finger has moved some way, and says where
/// it is by then: a field drawn on an iPad began 14 points beside the finger
/// (2026-12-31), and a redaction or a highlight could leave out the first
/// letters of the words it was drawn over.
final class PageDrag: UIPanGestureRecognizer {
    private var cameDown: CGPoint?

    /// Where the finger touched, in the recognizer's own view.
    var start: CGPoint { cameDown ?? location(in: view) }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if cameDown == nil, let touch = touches.first { cameDown = touch.location(in: view) }
        super.touchesBegan(touches, with: event)
    }

    override func reset() {
        super.reset()
        cameDown = nil
    }
}
