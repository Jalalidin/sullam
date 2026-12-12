// Seeing and using one app's window (stage 14), for Sullam's screen tools while the person watches.
// Accessibility reads the front window as a list of items (buttons, fields, text, rows) and acts on them;
// a picture of that one window is taken only when asked. Nothing here asks macOS anything except
// screen.request, which the person starts from the Allow button at the Mac.
//
//   screen.status   accessibility / screen recording granted, screen locked, which app is in front
//   screen.request  {kind: accessibility|screen}  shows macOS's own question
//   screen.apps     the open apps with windows
//   screen.read     {bundle, enhance?}  the front window as items, each with a path for screen.act; in a
//                   browser also the page's address, and for each item whether it is on the page (web),
//                   in a frame from another address (in) or a link's address (href)
//   screen.act      {bundle, action, path?, role?, label?, text?, keys?, direction?, amount?, x?, y?, menu?,
//                   expect?: {page, in?}}  with expect (a page in a browser, stage 16), the page and the
//                   item's frame must still have those addresses, or nothing is done (page_changed)
//   screen.shot     {bundle}  a JPEG of the app's front window, at most 1280 pixels wide
//   screen.release  {bundle}  hands a Chromium browser's page tree back (AXEnhancedUserInterface off)
//
// Every action first brings the app to the front and checks that it is there, so a key or a click can
// never land in another app or in a macOS question that appeared meanwhile. Password fields are never
// typed into and their contents never read.
import AppKit
import ApplicationServices
import Foundation
import ImageIO

// ---- permissions -------------------------------------------------------------------------------------
func screenLocked() -> Bool {
  guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
  if (d["CGSSessionScreenIsLocked"] as? Bool) == true { return true }
  if (d["kCGSSessionOnConsoleKey"] as? Bool) == false { return true }
  return false
}
func screenStatus() -> [String: Any] {
  let front = NSWorkspace.shared.frontmostApplication
  return [
    "accessibility": AXIsProcessTrusted() ? "granted" : "off",
    "screen": CGPreflightScreenCaptureAccess() ? "granted" : "off",
    "locked": screenLocked(),
    "front": front?.bundleIdentifier ?? "",
  ]
}
func screenRequest(_ kind: String) throws -> Any {
  switch kind {
  case "accessibility":
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(opts)
  case "screen":
    _ = CGRequestScreenCaptureAccess()
  default:
    throw fail("bad_request", 2, "screen", "Unknown kind.")
  }
  return screenStatus()
}
func needAccessibility() throws {
  if !AXIsProcessTrusted() { throw fail("denied", 11, "screen", "macOS does not let Sullam use apps yet: allow it in System Settings → Privacy & Security → Accessibility.") }
  if screenLocked() { throw fail("locked", 31, "screen", "The screen is locked.") }
}

// ---- apps ---------------------------------------------------------------------------------------------
func windowCounts() -> [pid_t: Int] {
  let wins = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  var n: [pid_t: Int] = [:]
  for w in wins where (w[kCGWindowLayer as String] as? Int) == 0 {
    if let p = w[kCGWindowOwnerPID as String] as? pid_t { n[p, default: 0] += 1 }
  }
  return n
}
func screenApps() -> Any {
  let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
  let counts = windowCounts()
  let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated }
  return ["apps": apps.map { a -> [String: Any] in
    ["name": a.localizedName ?? "", "bundle": a.bundleIdentifier ?? "", "front": a.processIdentifier == front, "windows": counts[a.processIdentifier] ?? 0, "hidden": a.isHidden]
  }]
}
func targetApp(_ req: [String: Any]) throws -> NSRunningApplication {
  guard let b = req["bundle"] as? String, !b.isEmpty else { throw fail("bad_request", 2, "screen", "Give the app's bundle id.") }
  guard let a = NSRunningApplication.runningApplications(withBundleIdentifier: b).first(where: { !$0.isTerminated }) else { throw fail("not_running", 20, "screen", "That app is not open.") }
  return a
}

// ---- accessibility ------------------------------------------------------------------------------------
func ax(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func axElement(_ v: AnyObject?) -> AXUIElement? {
  guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
  return (v as! AXUIElement)
}
func axText(_ e: AXUIElement, _ name: String) -> String {
  guard let v = ax(e, name) else { return "" }
  if let s = v as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
  if let a = v as? NSAttributedString { return a.string.trimmingCharacters(in: .whitespacesAndNewlines) }
  return ""
}
func axFrame(_ e: AXUIElement) -> CGRect? {
  guard let p = ax(e, kAXPositionAttribute), let s = ax(e, kAXSizeAttribute), CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
  var pt = CGPoint.zero
  var sz = CGSize.zero
  AXValueGetValue(p as! AXValue, .cgPoint, &pt)
  AXValueGetValue(s as! AXValue, .cgSize, &sz)
  return CGRect(origin: pt, size: sz)
}
/** A page's or a link's address: AXURL is a URL object, not text. */
func axURL(_ e: AXUIElement) -> String {
  guard let v = ax(e, "AXURL") else { return "" }
  if let u = v as? URL { return u.absoluteString }
  if let s = v as? String { return s }
  return ""
}
/** An address without its #part, which a page changes as it scrolls. */
func sansFragment(_ u: String) -> String { u.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? u }
/** Whether e is the element, or holds the element, that pt or focus names (walking up from it). */
func within(_ inner: AXUIElement?, _ e: AXUIElement) -> Bool {
  var cur = inner
  for _ in 0..<8 {
    guard let c = cur else { return false }
    if CFEqual(c, e) { return true }
    cur = axElement(ax(c, kAXParentAttribute))
  }
  return false
}
/** Children in reading order; a table or list gives only the rows on screen. */
func axKids(_ e: AXUIElement, _ role: String) -> [AXUIElement] {
  if ["AXTable", "AXOutline", "AXList", "AXBrowser"].contains(role) {
    if let v = ax(e, "AXVisibleRows") as? [AXUIElement] { return v }
    if let v = ax(e, kAXVisibleChildrenAttribute) as? [AXUIElement] { return v }
  }
  return (ax(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}
func frontWindow(_ app: AXUIElement) -> AXUIElement? {
  if let w = axElement(ax(app, kAXFocusedWindowAttribute)) { return w }
  if let w = axElement(ax(app, kAXMainWindowAttribute)) { return w }
  return (ax(app, kAXWindowsAttribute) as? [AXUIElement])?.first
}
func isSecure(_ e: AXUIElement) -> Bool {
  axText(e, kAXRoleAttribute) == "AXSecureTextField" || axText(e, kAXSubroleAttribute) == "AXSecureTextField"
}

let ROLE_WORD: [String: String] = [
  "AXButton": "button", "AXCheckBox": "checkbox", "AXRadioButton": "option", "AXPopUpButton": "pop-up menu",
  "AXMenuButton": "menu button", "AXComboBox": "combo box", "AXTextField": "text field", "AXTextArea": "text area",
  "AXSecureTextField": "password field", "AXSlider": "slider", "AXIncrementor": "stepper", "AXLink": "link",
  "AXDisclosureTriangle": "disclosure", "AXStaticText": "text", "AXHeading": "heading", "AXImage": "image",
  "AXRow": "row", "AXCell": "cell", "AXColorWell": "colour well", "AXDateTimeArea": "date field", "AXMenuItem": "menu item",
  "AXTab": "tab", "AXSearchField": "search field",
]
/** Items whose words already include their texts: those texts are not listed again. */
let LABELLED: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXLink", "AXRow", "AXCell", "AXMenuItem", "AXTab", "AXDisclosureTriangle"]

func clipped(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }
/** Texts inside an element (a row's cells), for its label. */
func innerText(_ e: AXUIElement, _ depth: Int, _ out: inout [String]) {
  if depth > 4 || out.count >= 5 { return }
  for k in axKids(e, axText(e, kAXRoleAttribute)).prefix(20) {
    let r = axText(k, kAXRoleAttribute)
    if r == "AXStaticText" || r == "AXTextField" {
      let v = axText(k, kAXValueAttribute)
      if !v.isEmpty && !isSecure(k) { out.append(clipped(v, 60)) }
    } else {
      innerText(k, depth + 1, &out)
    }
    if out.count >= 5 { return }
  }
}

struct Described {
  let role: String
  let word: String
  let label: String
  let value: String
  let state: [String]
}
func describe(_ e: AXUIElement) -> Described {
  let role = axText(e, kAXRoleAttribute)
  let sub = axText(e, kAXSubroleAttribute)
  let secure = role == "AXSecureTextField" || sub == "AXSecureTextField"
  let word = secure ? "password field" : sub == "AXSearchField" ? "search field" : sub == "AXTabButton" ? "tab" : ROLE_WORD[role] ?? role.replacingOccurrences(of: "AX", with: "").lowercased()
  var label = axText(e, kAXTitleAttribute)
  if label.isEmpty { label = axText(e, kAXDescriptionAttribute) }
  if label.isEmpty, let t = axElement(ax(e, kAXTitleUIElementAttribute)) { label = axText(t, kAXValueAttribute) }
  if label.isEmpty { label = axText(e, kAXPlaceholderValueAttribute) }
  if label.isEmpty { label = axText(e, kAXHelpAttribute) }
  var value = ""
  var state: [String] = []
  switch role {
  case "AXStaticText", "AXHeading":
    if label.isEmpty { label = axText(e, kAXValueAttribute) }
  case "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXDateTimeArea":
    if !secure { value = axText(e, kAXValueAttribute) }
  case "AXCheckBox", "AXRadioButton", "AXDisclosureTriangle":
    if let n = ax(e, kAXValueAttribute) as? NSNumber { state.append(n.intValue == 0 ? "off" : "on") }
  case "AXSlider", "AXIncrementor":
    if let n = ax(e, kAXValueAttribute) as? NSNumber { value = n.stringValue }
  case "AXPopUpButton", "AXMenuButton":
    value = axText(e, kAXValueAttribute)
  case "AXRow", "AXCell":
    if label.isEmpty {
      var t: [String] = []
      innerText(e, 0, &t)
      label = t.joined(separator: " · ")
    }
    if (ax(e, kAXSelectedAttribute) as? NSNumber)?.boolValue == true { state.append("selected") }
  default:
    break
  }
  if (ax(e, kAXEnabledAttribute) as? NSNumber)?.boolValue == false { state.append("dimmed") }
  if (ax(e, kAXFocusedAttribute) as? NSNumber)?.boolValue == true { state.append("focused") }
  return Described(role: role, word: word, label: clipped(label, role == "AXStaticText" ? 200 : 100), value: clipped(value, 300), state: state)
}

struct Reading {
  var items: [[String: Any]] = []
  var visited = 0
  var truncated = false
  /** The first page on screen (a browser's tab in front), by address. */
  var page: String? = nil
  let window: CGRect
}
/** web: the addresses of the pages this element is inside, outermost first (a frame is a page in a page). */
func readTree(_ e: AXUIElement, _ path: [Int], _ depth: Int, _ labelled: Bool, _ web: [String], _ r: inout Reading) {
  if r.items.count >= 400 || r.visited >= 5000 || depth > 40 {
    r.truncated = true
    return
  }
  r.visited += 1
  let role = axText(e, kAXRoleAttribute)
  let frame = axFrame(e)
  // Off screen (scrolled away, a hidden tab): left out with everything inside it.
  if let f = frame, f.width > 0, f.height > 0, !f.intersects(r.window.insetBy(dx: -2, dy: -2)) { return }
  var inside = labelled
  var pages = web
  if role == "AXWebArea" {
    let u = axURL(e)
    pages.append(u)
    if r.page == nil { r.page = u }
  }
  if !path.isEmpty, ROLE_WORD[role] != nil || axText(e, kAXSubroleAttribute) == "AXSearchField" {
    let d = describe(e)
    let skip = (role == "AXStaticText" && (labelled || d.label.isEmpty)) || (role == "AXImage" && d.label.isEmpty) || ((role == "AXRow" || role == "AXCell") && d.label.isEmpty)
    if !skip {
      var item: [String: Any] = ["path": path.map(String.init).joined(separator: "."), "role": d.word, "label": d.label]
      if !d.value.isEmpty { item["value"] = d.value }
      if !d.state.isEmpty { item["state"] = d.state }
      if let f = frame { item["frame"] = [Int(f.minX - r.window.minX), Int(f.minY - r.window.minY), Int(f.width), Int(f.height)] }
      if let inner = pages.last {
        item["web"] = true
        if sansFragment(inner) != sansFragment(r.page ?? "") { item["in"] = inner }
        if role == "AXLink" { let h = axURL(e); if !h.isEmpty { item["href"] = h } }
      }
      r.items.append(item)
    }
    if LABELLED.contains(role) { inside = true }
  }
  for (i, k) in axKids(e, role).prefix(300).enumerated() {
    readTree(k, path + [i], depth + 1, inside, pages, &r)
  }
}
/** The address of the first page on screen in the window, found the way readTree finds it. */
func pageURL(_ win: AXUIElement) -> String? {
  let wf = axFrame(win) ?? .zero
  var visited = 0
  func walk(_ e: AXUIElement, _ depth: Int) -> String? {
    visited += 1
    if visited > 5000 || depth > 40 { return nil }
    if let f = axFrame(e), f.width > 0, f.height > 0, !f.intersects(wf.insetBy(dx: -2, dy: -2)) { return nil }
    let role = axText(e, kAXRoleAttribute)
    if role == "AXWebArea" { return axURL(e) }
    for k in axKids(e, role).prefix(300) { if let u = walk(k, depth + 1) { return u } }
    return nil
  }
  return walk(win, 0)
}
/** Electron apps (Slack, VS Code and the like) build their accessibility tree only when asked to. */
func askForTree(_ app: AXUIElement) {
  AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
}
func screenRead(_ req: [String: Any]) throws -> Any {
  try needAccessibility()
  let a = try targetApp(req)
  let app = AXUIElementCreateApplication(a.processIdentifier)
  askForTree(app)
  guard let win = frontWindow(app) else { throw fail("not_found", 20, "screen", "\(a.localizedName ?? "That app") has no open window.") }
  let wf = axFrame(win) ?? .zero
  var r = Reading(window: wf)
  readTree(win, [], 0, false, [], &r)
  // A Chromium browser builds its page's tree only for assistive apps that say so: asked only when the
  // page came back empty, and handed back when the session ends (screen.release).
  var enhanced = false
  if (req["enhance"] as? Bool) == true, !r.items.contains(where: { $0["web"] != nil }), (ax(app, "AXEnhancedUserInterface") as? NSNumber)?.boolValue != true {
    AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    enhanced = true
    RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    r = Reading(window: wf)
    readTree(win, [], 0, false, [], &r)
  }
  let others = ((ax(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []).map { axText($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
  var out: [String: Any] = [
    "app": a.localizedName ?? "", "bundle": a.bundleIdentifier ?? "", "window": axText(win, kAXTitleAttribute),
    "windows": others, "frame": [Int(wf.minX), Int(wf.minY), Int(wf.width), Int(wf.height)],
    "items": r.items, "truncated": r.truncated, "front": NSWorkspace.shared.frontmostApplication?.processIdentifier == a.processIdentifier,
  ]
  if let p = r.page { out["page"] = p }
  if enhanced { out["enhanced"] = true }
  return out
}
func screenRelease(_ req: [String: Any]) throws -> Any {
  let a = try targetApp(req)
  AXUIElementSetAttributeValue(AXUIElementCreateApplication(a.processIdentifier), "AXEnhancedUserInterface" as CFString, kCFBooleanFalse)
  return ["released": true]
}

// ---- acting ---------------------------------------------------------------------------------------------
func bringToFront(_ a: NSRunningApplication, _ app: AXUIElement) throws {
  if NSWorkspace.shared.frontmostApplication?.processIdentifier != a.processIdentifier {
    // Accessibility can raise an app where a program in the background may not activate one (macOS 14).
    AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if let w = frontWindow(app) { AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
    let until = Date().addingTimeInterval(1.5)
    while Date() < until && NSWorkspace.shared.frontmostApplication?.processIdentifier != a.processIdentifier {
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != a.processIdentifier { a.activate(options: []) }
    let later = Date().addingTimeInterval(0.8)
    while Date() < later && NSWorkspace.shared.frontmostApplication?.processIdentifier != a.processIdentifier {
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
  }
  let front = NSWorkspace.shared.frontmostApplication
  if front?.processIdentifier != a.processIdentifier {
    throw fail("not_front", 30, "screen", "\(a.localizedName ?? "The app") did not come to the front: \(front?.localizedName ?? "something else") is in front, perhaps with a question for the person.")
  }
}
/** The element at a path, and the addresses of the pages passed on the way to it (outermost first). */
func resolve(_ win: AXUIElement, _ path: String) -> (AXUIElement, [String])? {
  var e = win
  var pages: [String] = []
  for part in path.split(separator: ".") {
    guard let i = Int(part) else { return nil }
    let kids = axKids(e, axText(e, kAXRoleAttribute))
    guard i >= 0, i < kids.count else { return nil }
    e = kids[i]
    if axText(e, kAXRoleAttribute) == "AXWebArea" { pages.append(axURL(e)) }
  }
  return (e, pages)
}
let PAGE_CHANGED = "The page is not the one Sullam read (another tab, address or frame), so nothing was done. Read it again."
/** The item the reading named, if the window still has it where it was; otherwise the window changed. */
func item(_ win: AXUIElement, _ req: [String: Any]) throws -> AXUIElement {
  guard let path = req["path"] as? String, !path.isEmpty, let (e, pages) = resolve(win, path) else { throw fail("changed", 32, "screen", "That item is no longer there: the window changed. Read it again.") }
  let d = describe(e)
  let role = (req["role"] as? String) ?? ""
  let label = (req["label"] as? String) ?? ""
  if (!role.isEmpty && d.word != role) || (!label.isEmpty && d.label != label) { throw fail("changed", 32, "screen", "That item is no longer there: the window changed. Read it again.") }
  // On a page: the item must be in the frame Sullam read it in, at the same address.
  if let exp = req["expect"] as? [String: Any] {
    let want = (exp["in"] as? String) ?? (exp["page"] as? String) ?? ""
    guard let inner = pages.last, !want.isEmpty, sansFragment(inner) == sansFragment(want) else { throw fail("page_changed", 34, "screen", PAGE_CHANGED) }
  }
  return e
}
func center(_ e: AXUIElement) -> CGPoint? {
  guard let f = axFrame(e), f.width > 0, f.height > 0 else { return nil }
  return CGPoint(x: f.midX, y: f.midY)
}
/** What is at a point on the screen belongs to the app, and is not a password field. */
func checkPoint(_ p: CGPoint, _ pid: pid_t) throws {
  var hit: AXUIElement?
  guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success, let h = hit else { throw fail("changed", 32, "screen", "Nothing of the app is at that point.") }
  var owner: pid_t = 0
  AXUIElementGetPid(h, &owner)
  if owner != pid { throw fail("not_front", 30, "screen", "Something else is at that point on the screen.") }
  if isSecure(h) { throw fail("refused", 33, "screen", "Sullam does not click into password fields.") }
}
func click(_ p: CGPoint) {
  let src = CGEventSource(stateID: .hidSystemState)
  CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(40_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(40_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
}

let KEYCODES: [String: CGKeyCode] = [
  "return": 36, "enter": 76, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "forwarddelete": 117, "escape": 53, "esc": 53,
  "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
  "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
  "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
  "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
  "n": 45, "m": 46, ".": 47, "`": 50,
]
let MODIFIERS: [String: CGEventFlags] = ["cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "option": .maskAlternate, "alt": .maskAlternate, "ctrl": .maskControl, "control": .maskControl, "fn": .maskSecondaryFn]
/** Keys that leave the app, lock or log out, quit it, or take a picture of the screen: never pressed. */
let NEVER_KEYS: Set<String> = ["cmd+tab", "cmd+shift+tab", "cmd+space", "ctrl+space", "cmd+q", "cmd+option+escape", "ctrl+cmd+q", "cmd+shift+q", "cmd+option+shift+q", "cmd+shift+3", "cmd+shift+4", "cmd+shift+5", "cmd+shift+6", "ctrl+up", "ctrl+down", "ctrl+left", "ctrl+right", "cmd+option+d", "cmd+h", "cmd+option+h", "cmd+m"]

func parseKeys(_ s: String) throws -> (CGKeyCode, CGEventFlags, String) {
  let parts = s.lowercased().replacingOccurrences(of: " ", with: "").split(separator: "+").map(String.init)
  guard let last = parts.last, let code = KEYCODES[last == "esc" ? "escape" : last] else { throw fail("bad_request", 2, "screen", "Unknown key \(s).") }
  var flags: CGEventFlags = []
  var mods: [String] = []
  for m in parts.dropLast() {
    guard let f = MODIFIERS[m] else { throw fail("bad_request", 2, "screen", "Unknown modifier \(m).") }
    flags.insert(f)
    mods.append(["command": "cmd", "alt": "option", "control": "ctrl"][m] ?? m)
  }
  let order = ["ctrl", "cmd", "option", "shift", "fn"]
  let canon = (order.filter { mods.contains($0) } + [last == "esc" ? "escape" : last]).joined(separator: "+")
  return (code, flags, canon)
}
func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags, _ pid: pid_t) {
  let src = CGEventSource(stateID: .hidSystemState)
  let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
  let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
  down?.flags = flags
  up?.flags = flags
  // Straight to the app: never through the system's shortcuts (Sullam's own Esc stop among them).
  down?.postToPid(pid)
  usleep(12_000)
  up?.postToPid(pid)
  usleep(12_000)
}
func typeText(_ s: String, _ pid: pid_t) {
  let src = CGEventSource(stateID: .hidSystemState)
  let lines = s.components(separatedBy: "\n")
  for (n, line) in lines.enumerated() {
    let units = Array(line.utf16)
    var i = 0
    while i < units.count {
      var chunk = Array(units[i..<min(i + 16, units.count)])
      if let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true), let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) {
        down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
        up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
        down.postToPid(pid)
        up.postToPid(pid)
      }
      i += 16
      usleep(10_000)
    }
    if n < lines.count - 1 { pressKey(36, [], pid) }
  }
}
func focusedSecure(_ app: AXUIElement) -> Bool {
  guard let f = axElement(ax(app, kAXFocusedUIElementAttribute)) else { return false }
  return isSecure(f)
}
func scrollArea(_ from: AXUIElement?, _ win: AXUIElement) -> AXUIElement? {
  var e = from
  for _ in 0..<12 {
    guard let cur = e else { break }
    if axText(cur, kAXRoleAttribute) == "AXScrollArea" { return cur }
    e = axElement(ax(cur, kAXParentAttribute))
  }
  // The window's first scroll area, near the top of the tree.
  var queue: [(AXUIElement, Int)] = [(win, 0)]
  while !queue.isEmpty {
    let (cur, d) = queue.removeFirst()
    if axText(cur, kAXRoleAttribute) == "AXScrollArea" { return cur }
    if d < 6 { queue += axKids(cur, axText(cur, kAXRoleAttribute)).prefix(40).map { ($0, d + 1) } }
  }
  return nil
}
func normalised(_ s: String) -> String {
  s.lowercased().replacingOccurrences(of: "…", with: "...").trimmingCharacters(in: .whitespaces)
}
func pressMenu(_ app: AXUIElement, _ names: [String], _ pid: pid_t) throws -> String {
  guard let bar = axElement(ax(app, kAXMenuBarAttribute)) else { throw fail("not_found", 20, "screen", "That app has no menu bar.") }
  var level = axKids(bar, "AXMenuBar").dropFirst() // the Apple menu is never used
  var opened = false
  defer { if opened { pressKey(53, [], pid) } }
  for (n, name) in names.enumerated() {
    let titles = level.map { axText($0, kAXTitleAttribute) }
    guard let i = titles.firstIndex(where: { normalised($0) == normalised(name) }) else {
      throw fail("not_found", 20, "screen", "No menu item \"\(name)\" here. There are: \(titles.filter { !$0.isEmpty }.prefix(30).joined(separator: ", ")).")
    }
    let el = level[level.index(level.startIndex, offsetBy: i)]
    if n == names.count - 1 {
      if (ax(el, kAXEnabledAttribute) as? NSNumber)?.boolValue == false { throw fail("refused", 33, "screen", "\"\(name)\" is dimmed in that menu.") }
      AXUIElementPerformAction(el, kAXPressAction as CFString)
      opened = false
      return names.joined(separator: " > ")
    }
    if n == 0 {
      AXUIElementPerformAction(el, kAXPressAction as CFString)
      opened = true
      usleep(150_000)
    }
    guard let menu = axKids(el, axText(el, kAXRoleAttribute)).first(where: { axText($0, kAXRoleAttribute) == "AXMenu" }) else { throw fail("not_found", 20, "screen", "\"\(name)\" has no menu.") }
    level = axKids(menu, "AXMenu")[...]
  }
  throw fail("bad_request", 2, "screen", "Give the menu's path.")
}

func screenAct(_ req: [String: Any]) throws -> Any {
  try needAccessibility()
  let a = try targetApp(req)
  let pid = a.processIdentifier
  let app = AXUIElementCreateApplication(pid)
  askForTree(app)
  let action = (req["action"] as? String) ?? ""
  try bringToFront(a, app)
  guard let win = frontWindow(app) else { throw fail("not_found", 20, "screen", "\(a.localizedName ?? "That app") has no open window.") }
  // A page in a browser (stage 16): still the page the server decided on, checked right before acting.
  let onPage = req["expect"] as? [String: Any]
  if let exp = onPage {
    guard let want = exp["page"] as? String, !want.isEmpty, let now = pageURL(win), sansFragment(now) == sansFragment(want) else { throw fail("page_changed", 34, "screen", PAGE_CHANGED) }
    if ["click", "menu"].contains(action) || (action == "type" && req["path"] == nil) { throw fail("refused", 33, "screen", "On a page Sullam presses and types only into the numbered items.") }
  }
  var did = ""
  switch action {
  case "press":
    let e = try item(win, req)
    let pressed = AXUIElementPerformAction(e, kAXPressAction as CFString)
    if pressed != .success {
      // On a page a real click is a fallback only for an item that cannot be pressed, and only on it:
      // a page that did not take the press may be showing a question of its own.
      if onPage != nil && pressed != .actionUnsupported { throw fail("refused", 33, "screen", "The page did not take the press: it may be showing a question. Read it again.") }
      guard let p = center(e) else { throw fail("refused", 33, "screen", "That item cannot be pressed.") }
      try checkPoint(p, pid)
      if onPage != nil {
        var hit: AXUIElement?
        _ = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit)
        if !within(hit, e) { throw fail("changed", 32, "screen", "Something else is over that item now. Read the page again.") }
      }
      click(p)
    }
    did = "pressed"
  case "type":
    guard let text = req["text"] as? String, !text.isEmpty else { throw fail("bad_request", 2, "screen", "Give the text to type.") }
    if onPage != nil && (text.contains("\n") || text.contains("\r")) { throw fail("refused", 33, "screen", "On a page Sullam types no line breaks: Return is a step of its own.") }
    if req["path"] != nil {
      let e = try item(win, req)
      if isSecure(e) { throw fail("refused", 33, "screen", "Sullam does not type into password fields.") }
      AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      usleep(80_000)
      // On a page the typing goes nowhere but the field: the focus must be on it.
      if onPage != nil && !within(axElement(ax(app, kAXFocusedUIElementAttribute)), e) { throw fail("changed", 32, "screen", "The field did not take the focus, so nothing was typed. Read the page again.") }
      if (req["replace"] as? Bool) == true {
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable) == .success, settable.boolValue, AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, text as CFString) == .success {
          did = "replaced"
          break
        }
        pressKey(0, .maskCommand, pid) // select all, then type over it
      }
    }
    if focusedSecure(app) { throw fail("refused", 33, "screen", "Sullam does not type into password fields.") }
    typeText(text, pid)
    did = "typed"
  case "key":
    guard let keys = req["keys"] as? String, !keys.isEmpty else { throw fail("bad_request", 2, "screen", "Give the keys, e.g. cmd+s.") }
    let (code, flags, canon) = try parseKeys(keys)
    if NEVER_KEYS.contains(canon) { throw fail("refused", 33, "screen", "Sullam does not press \(canon): it leaves the app, quits it, locks the Mac or takes a picture of the screen.") }
    if focusedSecure(app) && !["tab", "shift+tab", "escape"].contains(canon) { throw fail("refused", 33, "screen", "A password field has the focus: Sullam presses only Tab or Esc there.") }
    pressKey(code, flags, pid)
    did = "pressed \(canon)"
  case "scroll":
    let dir = (req["direction"] as? String) ?? "down"
    let amount = max(1, min((req["amount"] as? Int) ?? 3, 20))
    let from: AXUIElement? = req["path"] != nil ? try item(win, req) : nil
    guard let area = scrollArea(from, win) else { throw fail("not_found", 20, "screen", "Nothing in that window scrolls.") }
    let vertical = dir == "up" || dir == "down"
    let sign: Double = (dir == "down" || dir == "right") ? 1 : -1
    var moved = false
    if let bar = axElement(ax(area, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute)), let v = ax(bar, kAXValueAttribute) as? NSNumber {
      var settable: DarwinBoolean = false
      if AXUIElementIsAttributeSettable(bar, kAXValueAttribute as CFString, &settable) == .success, settable.boolValue {
        let next = max(0, min(1, v.doubleValue + sign * 0.08 * Double(amount)))
        moved = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: next)) == .success
      }
    }
    if !moved {
      guard let p = center(area) else { throw fail("refused", 33, "screen", "That cannot be scrolled.") }
      try checkPoint(p, pid)
      CGWarpMouseCursorPosition(p)
      let lines = Int32(sign * Double(amount) * -3)
      CGEvent(scrollWheelEvent2Source: CGEventSource(stateID: .hidSystemState), units: .line, wheelCount: 2, wheel1: vertical ? lines : 0, wheel2: vertical ? 0 : lines, wheel3: 0)?.post(tap: .cghidEventTap)
    }
    did = "scrolled \(dir)"
  case "click":
    guard let x = req["x"] as? Double, let y = req["y"] as? Double, let wf = axFrame(win) else { throw fail("bad_request", 2, "screen", "Give x and y within the window.") }
    guard x >= 0, y >= 0, x <= wf.width, y <= wf.height else { throw fail("bad_request", 2, "screen", "That point is outside the window.") }
    let p = CGPoint(x: wf.minX + x, y: wf.minY + y)
    try checkPoint(p, pid)
    click(p)
    did = "clicked"
  case "menu":
    guard let names = req["menu"] as? [String], names.count >= 2, names.count <= 5 else { throw fail("bad_request", 2, "screen", "Give the menu and the item in it, e.g. [\"File\", \"Export To\", \"PDF…\"].") }
    did = "chose " + (try pressMenu(app, names, pid))
  default:
    throw fail("bad_request", 2, "screen", "Unknown action \(action).")
  }
  usleep(250_000)
  return ["did": did, "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""]
}

// ---- a picture of one window ------------------------------------------------------------------------------
func screenShot(_ req: [String: Any]) throws -> Any {
  if !CGPreflightScreenCaptureAccess() { throw fail("denied", 11, "screen", "macOS does not let Sullam see the screen yet: allow it in System Settings → Privacy & Security → Screen & System Audio Recording.") }
  if screenLocked() { throw fail("locked", 31, "screen", "The screen is locked.") }
  let a = try targetApp(req)
  let wins = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  guard let w = wins.first(where: { ($0[kCGWindowOwnerPID as String] as? pid_t) == a.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0 }), let id = w[kCGWindowNumber as String] as? Int else {
    throw fail("not_found", 20, "screen", "\(a.localizedName ?? "That app") has no window on the screen.")
  }
  var bounds = CGRect.zero
  if let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b as CFDictionary) { bounds = r }
  let tmp = NSTemporaryDirectory() + "sullam-window-\(getpid()).png"
  defer { try? FileManager.default.removeItem(atPath: tmp) }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", "-o", "-t", "png", "-l\(id)", tmp]
  try p.run()
  p.waitUntilExit()
  guard p.terminationStatus == 0, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: tmp) as CFURL, nil) else { throw fail("internal", 70, "screen", "The picture could not be taken.") }
  let opts = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1280, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary
  guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts) else { throw fail("internal", 70, "screen", "The picture could not be read.") }
  let data = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { throw fail("internal", 70, "screen", "The picture could not be made.") }
  CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.6] as CFDictionary)
  CGImageDestinationFinalize(dest)
  return ["jpeg": (data as Data).base64EncodedString(), "width": img.width, "height": img.height, "frame": [Int(bounds.minX), Int(bounds.minY), Int(bounds.width), Int(bounds.height)]]
}
