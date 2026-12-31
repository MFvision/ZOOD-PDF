import XCTest

/// Rows of a sheet or a form that lie outside what is on screen: a list
/// makes its rows as they scroll in, so one below the fold does not exist
/// until it is brought up. (Several tests of October asked for such a row at
/// once and called it missing: the break-test run of 2026-12-31.)
extension PartBApp {
    /// Brings a row up from under the fold, until it can be tapped.
    @discardableResult
    func bringUp(_ element: XCUIElement, timeout: TimeInterval = 15) -> Bool {
        bring(element, swipes: 12, timeout: timeout) { self.pull(in: $0, from: 0.42, to: 0.15) }
    }

    /// Brings a row back down that has gone over the top.
    @discardableResult
    func bringDown(_ element: XCUIElement, timeout: TimeInterval = 15) -> Bool {
        bring(element, swipes: 12, timeout: timeout) { self.pull(in: $0, from: 0.2, to: 0.45) }
    }

    private func bring(_ element: XCUIElement, swipes: Int, timeout: TimeInterval, move: (XCUIElement) -> Void) -> Bool {
        for _ in 0..<swipes {
            if poll(timeout: 1, { element.exists && element.isHittable }) { return true }
            guard let list = frontList else { break }
            move(list)
        }
        if poll(timeout: timeout, { element.exists && element.isHittable }) { return true }
        // What was there instead: a log keeps one line of a failure.
        print("TOUCH | never in reach: \(element); lists \(app.collectionViews.allElementsBoundByIndex.map { "\($0.identifier) \($0.frame)" })")
        for line in app.debugDescription.split(separator: "\n").prefix(220) { print("TOUCH | \(line.trimmingCharacters(in: .whitespaces).prefix(220))") }
        return false
    }

    /// The list in front: the last one made is the sheet's, over the screen.
    private var frontList: XCUIElement? {
        let lists = app.collectionViews.allElementsBoundByIndex
        return lists.last { $0.exists && $0.isHittable } ?? lists.last ?? (app.scrollViews.firstMatch.exists ? app.scrollViews.firstMatch : nil)
    }

    /// A slow, short drag in the upper half of the list (the keyboard can be
    /// over the lower), so that a row is never carried past and a sheet is
    /// never thrown away.
    private func pull(in list: XCUIElement, from: Double, to: Double) {
        let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: from))
        let end = list.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: to))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
    }
}
