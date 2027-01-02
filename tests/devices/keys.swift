// Presses real keys through the system's input path, and selects the input source.
//   keys select <input source id>
//   keys press <key code>[,shift][,command] ...
// Also reads and drives another application the way assistive technology does:
//   keys tree <pid>                  every named element, by window
//   keys focused <pid>               the element that has focus
//   keys raise <pid> <window title>
//   keys focus|act <pid> <label>     the first element whose label starts like this
import ApplicationServices
import Carbon
import Foundation

let arguments = Array(CommandLine.arguments.dropFirst())
func identifier(_ source: TISInputSource) -> String {
  Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(source, kTISPropertyInputSourceID)).takeUnretainedValue()
    as String
}
func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}
guard arguments.count > 1 else { fail("Usage: keys select <id> | press <code>...") }

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func children(_ element: AXUIElement) -> [AXUIElement] { attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func label(_ element: AXUIElement) -> String {
  for name in [kAXDescriptionAttribute, kAXTitleAttribute] {
    if let text = attribute(element, name) as? String, !text.isEmpty { return text }
  }
  return ""
}
func describe(_ element: AXUIElement) -> [String: Any] {
  var result: [String: Any] = ["role": attribute(element, kAXRoleAttribute) as? String ?? "", "label": label(element)]
  if let value = attribute(element, kAXValueAttribute), value is String || value is NSNumber { result["value"] = value }
  if let range = attribute(element, kAXSelectedTextRangeAttribute) {
    var selection = CFRange()
    if AXValueGetValue(range as! AXValue, .cfRange, &selection) {
      result["selection"] = [selection.location, selection.location + selection.length]
    }
  }
  return result
}
func walk(_ element: AXUIElement, _ visit: (AXUIElement) -> Bool) -> Bool {
  if visit(element) { return true }
  return children(element).contains { walk($0, visit) }
}
func printJSON(_ value: Any) {
  print(String(decoding: try! JSONSerialization.data(withJSONObject: value, options: .sortedKeys), as: UTF8.self))
}

if ["tree", "focused", "raise", "focus", "act"].contains(arguments[0]) {
  guard let pid = pid_t(arguments[1]) else { fail("Not a process: \(arguments[1])") }
  let application = AXUIElementCreateApplication(pid)
  let windows = attribute(application, kAXWindowsAttribute) as? [AXUIElement] ?? []
  let wanted = arguments.count > 2 ? arguments[2] : ""
  switch arguments[0] {
  case "tree":
    var result: [String: [[String: Any]]] = [:]
    for window in windows {
      var found: [[String: Any]] = []
      _ = walk(window) { element in
        if !label(element).isEmpty { found.append(describe(element)) }
        return false
      }
      result[label(window)] = found
    }
    printJSON(result)
  case "focused":
    guard let element = attribute(application, kAXFocusedUIElementAttribute) else { fail("Nothing has focus") }
    printJSON(describe(element as! AXUIElement))
  case "raise":
    guard let window = windows.first(where: { label($0) == wanted }) else { fail("No window \(wanted)") }
    AXUIElementSetAttributeValue(application, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    guard AXUIElementPerformAction(window, kAXRaiseAction as CFString) == .success else { fail("Not raised") }
  default:
    var target: AXUIElement?
    for window in windows where target == nil {
      _ = walk(window) { element in
        guard label(element).hasPrefix(wanted), attribute(element, kAXRoleAttribute) as? String != kAXWindowRole else {
          return false
        }
        target = element
        return true
      }
    }
    guard let target else { fail("No element \(wanted)") }
    let result =
      arguments[0] == "focus"
      ? AXUIElementSetAttributeValue(target, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      : AXUIElementPerformAction(target, kAXPressAction as CFString)
    guard result == .success else { fail("\(arguments[0]) \(wanted): error \(result.rawValue)") }
  }
} else if arguments[0] == "select" {
  let sources = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
  // A mode is only usable once the input method that owns it is enabled.
  for source in sources where arguments[1].hasPrefix(identifier(source)) { TISEnableInputSource(source) }
  guard let wanted = sources.first(where: { identifier($0) == arguments[1] }) else { fail("No such input source") }
  TISSelectInputSource(wanted)
  RunLoop.current.run(until: Date().addingTimeInterval(1))
  let current = identifier(TISCopyCurrentKeyboardInputSource().takeRetainedValue())
  guard current == arguments[1] else { fail("The input source is still \(current)") }
} else {
  let system = CGEventSource(stateID: .hidSystemState)
  for argument in arguments.dropFirst() {
    let parts = argument.split(separator: ",")
    guard let code = CGKeyCode(parts[0]) else { fail("Not a key code: \(argument)") }
    var flags: CGEventFlags = []
    func post(_ key: CGKeyCode, _ down: Bool) {
      guard let event = CGEvent(keyboardEventSource: system, virtualKey: key, keyDown: down) else { fail("No event") }
      event.flags = flags
      event.post(tap: .cghidEventTap)
      usleep(40_000)
    }
    // Press and release the modifiers as keys too. With the flag alone, Command could still count for the next key.
    let modifiers: [(CGKeyCode, CGEventFlags)] =
      (parts.contains("shift") ? [(56, .maskShift)] : []) + (parts.contains("command") ? [(55, .maskCommand)] : [])
    for (key, flag) in modifiers {
      flags.insert(flag)
      post(key, true)
    }
    post(code, true)
    post(code, false)
    for (key, flag) in modifiers.reversed() {
      flags.remove(flag)
      post(key, false)
    }
    usleep(120_000)
  }
}
