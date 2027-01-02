// A person's hands for the last test on a Mac: it reads what the app shows
// through the system's own accessibility, as VoiceOver does, and clicks and
// types through the system. Nothing in the app is changed or reached into.
// One request a line on stdin, one answer a line on stdout (JSON).
//   {"do":"tree"}                      everything in the app's windows
//   {"do":"press","role":..,"name":..} presses the first one with that name
//   {"do":"click","x":..,"y":..,"times":1}   {"do":"drag","x":..,"y":..,"tox":..,"toy":..}
//   {"do":"type","text":..}            {"do":"key","code":..,"cmd":true,"shift":false}
//   {"do":"move","x":..,"y":..}      the mouse, without a press
//   {"do":"front"}
//   {"do":"select","name":..,"from":..,"length":..}  puts the caret in a text, or chooses a part of it
import AppKit
import ApplicationServices

func say(_ value: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{\"error\":\"not JSON\"}".utf8)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}
func read(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func frame(_ element: AXUIElement) -> CGRect {
  var point = CGPoint.zero, size = CGSize.zero
  if let value = read(element, kAXPositionAttribute) { AXValueGetValue(value as! AXValue, .cgPoint, &point) }
  if let value = read(element, kAXSizeAttribute) { AXValueGetValue(value as! AXValue, .cgSize, &size) }
  return CGRect(origin: point, size: size)
}
struct Seen { let element: AXUIElement; let role: String; let name: String; let value: String; let box: CGRect; let depth: Int }
func words(_ element: AXUIElement) -> String {
  for key in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"] {
    if let text = read(element, key) as? String, !text.isEmpty { return text }
  }
  return ""
}
let limit = 6000
func walk(_ element: AXUIElement, _ depth: Int, _ into: inout [Seen]) {
  if into.count >= limit || depth > 80 { return }
  let role = (read(element, kAXRoleAttribute) as? String) ?? "?"
  let value = read(element, kAXValueAttribute).map { String(describing: $0) } ?? ""
  into.append(Seen(element: element, role: role, name: words(element), value: value, box: frame(element), depth: depth))
  for child in (read(element, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(child, depth + 1, &into) }
}
// The list of running apps is only brought up to date while the run loop
// turns: without this the app started a second time was never seen.
func app() -> NSRunningApplication? {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
  return NSWorkspace.shared.runningApplications.first { $0.executableURL?.lastPathComponent == "warraq-desktop" && !$0.isTerminated }
}
func all() -> [Seen] {
  guard let running = app() else { return [] }
  let root = AXUIElementCreateApplication(running.processIdentifier)
  AXUIElementSetMessagingTimeout(root, 10)
  AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
  var seen: [Seen] = []
  for window in (read(root, kAXWindowsAttribute) as? [AXUIElement]) ?? [] { walk(window, 0, &seen) }
  return seen
}
let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ at: CGPoint, _ count: Int64 = 1) {
  let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: .left)
  event?.setIntegerValueField(.mouseEventClickState, value: count)
  event?.post(tap: .cghidEventTap)
  usleep(30_000)
}
func number(_ value: Any?) -> Double { (value as? NSNumber)?.doubleValue ?? 0 }

say(["ok": true, "trusted": AXIsProcessTrusted()])
while let line = readLine() {
  guard let ask = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let what = ask["do"] as? String else { say(["error": "not a request"]); continue }
  let at = CGPoint(x: number(ask["x"]), y: number(ask["y"]))
  switch what {
  case "front":
    app()?.activate(options: [.activateAllWindows])
    usleep(400_000)
    say(["ok": true, "front": NSWorkspace.shared.frontmostApplication?.executableURL?.lastPathComponent ?? ""])
  case "tree":
    say(["ok": true, "seen": all().map { ["r": $0.role, "n": String($0.name.prefix(200)), "v": String($0.value.prefix(400)), "d": $0.depth,
      "b": [$0.box.minX, $0.box.minY, $0.box.width, $0.box.height].map { $0.isFinite ? $0 : 0 }] }])
  case "press":
    let role = ask["role"] as? String, name = ask["name"] as? String ?? ""
    if let one = all().first(where: { (role == nil || $0.role == role) && $0.name == name }) {
      let result = AXUIElementPerformAction(one.element, kAXPressAction as CFString)
      say(result == .success ? ["ok": true] : ["error": "press refused (\(result.rawValue))"])
    } else { say(["error": "nothing called \(name)"]) }
  case "select":
    let name = ask["name"] as? String ?? ""
    if let one = all().first(where: { ($0.role == "AXTextArea" || $0.role == "AXTextField") && $0.name.hasPrefix(name) }) {
      AXUIElementSetAttributeValue(one.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      var range = CFRange(location: Int(number(ask["from"])), length: Int(number(ask["length"])))
      let result = AXUIElementSetAttributeValue(one.element, kAXSelectedTextRangeAttribute as CFString, AXValueCreate(.cfRange, &range)!)
      usleep(200_000)
      say(result == .success ? ["ok": true] : ["error": "select refused (\(result.rawValue))"])
    } else { say(["error": "no text called \(name)"]) }
  case "click":
    mouse(.mouseMoved, at)
    for n in 1...max(1, Int(number(ask["times"]))) { mouse(.leftMouseDown, at, Int64(n)); mouse(.leftMouseUp, at, Int64(n)) }
    say(["ok": true])
  case "move":
    mouse(.mouseMoved, at)
    say(["ok": true])
  case "drag":
    let to = CGPoint(x: number(ask["tox"]), y: number(ask["toy"]))
    mouse(.mouseMoved, at); mouse(.leftMouseDown, at)
    for step in 1...12 { let part = Double(step) / 12; mouse(.leftMouseDragged, CGPoint(x: at.x + (to.x - at.x) * part, y: at.y + (to.y - at.y) * part)) }
    mouse(.leftMouseUp, to)
    say(["ok": true])
  case "type":
    for letter in (ask["text"] as? String ?? "") {
      let units = Array(String(letter).utf16)
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        // Said outright: letters typed after Cmd+Enter were taken with Cmd, and an "s" opened Save.
        event?.flags = []
        event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        event?.post(tap: .cghidEventTap)
      }
      usleep(25_000)
    }
    say(["ok": true])
  case "key":
    var flags: CGEventFlags = []
    if ask["cmd"] as? Bool == true { flags.insert(.maskCommand) }
    if ask["shift"] as? Bool == true { flags.insert(.maskShift) }
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(number(ask["code"])), keyDown: down)
      event?.flags = flags
      event?.post(tap: .cghidEventTap)
      usleep(40_000)
    }
    say(["ok": true])
  default: say(["error": "no request called \(what)"])
  }
}
