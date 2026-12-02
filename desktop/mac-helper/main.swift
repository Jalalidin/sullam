// sullam-mac: the small program through which Sullam reads and changes the person's Calendar, Reminders
// and Contacts on this Mac (stage 11). EventKit expands repeating events properly and sees every account
// the Mac's own apps show (iCloud, Exchange, Google), and what the iPhone syncs through iCloud.
//
// One command per run: `sullam-mac <command>`, a JSON request on stdin, one JSON object on stdout.
//   ok:    exit 0   {"ok":true,"data":{...}}
//   error: exit N   {"ok":false,"code":"...","kind":"calendar|reminders|contacts","message":"..."}
//   2 bad_request  10 not_determined  11 denied  12 restricted  13 write_only  20 not_found
//   21 read_only   40 timeout         70 internal
// files.trash (stage 13) moves one file or folder to the Trash, as Finder does, so Put Back works.
// screen.* (stage 14, screen.swift) reads and uses one app's window while the person watches.
// Only `request` may make macOS ask the person; every other command checks first and says
// not_determined instead, so a question asked from the phone never waits on a dialog nobody sees.
// Built by desktop/build-helper.mjs with the Command Line Tools (no Xcode).
import Contacts
import EventKit
import Foundation

setvbuf(stdout, nil, _IOFBF, 1 << 16)

// ---- output ----------------------------------------------------------------------------------------
struct Fail: Error {
  let code: String
  let exit: Int32
  let kind: String
  let message: String
}
func out(_ obj: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{\"ok\":false,\"code\":\"internal\",\"message\":\"Could not write the answer.\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}
func fail(_ code: String, _ exit: Int32, _ kind: String, _ message: String) -> Fail { Fail(code: code, exit: exit, kind: kind, message: message) }

// ---- dates -----------------------------------------------------------------------------------------
let isoOut: ISO8601DateFormatter = {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime]
  f.timeZone = TimeZone.current
  return f
}()
let isoIn = ISO8601DateFormatter()
func local(_ format: String) -> DateFormatter {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.timeZone = TimeZone.current
  f.dateFormat = format
  return f
}
let minuteIn = local("yyyy-MM-dd'T'HH:mm")
let secondIn = local("yyyy-MM-dd'T'HH:mm:ss")
let dayIn = local("yyyy-MM-dd")
/** "2026-11-30T09:00", "2026-11-30T09:00:00+04:00" or "2026-11-30" (local midnight). */
func date(_ v: Any?) -> Date? {
  guard let s = v as? String, !s.isEmpty else { return nil }
  return isoIn.date(from: s) ?? secondIn.date(from: s) ?? minuteIn.date(from: s) ?? dayIn.date(from: s)
}
func iso(_ d: Date?) -> Any { d.map { isoOut.string(from: $0) } ?? NSNull() }
func clip(_ s: String?, _ n: Int) -> String {
  guard let s = s else { return "" }
  return s.count > n ? String(s.prefix(n - 1)) + "…" : s
}

// ---- access ----------------------------------------------------------------------------------------
let store = EKEventStore()
func statusWord(_ s: EKAuthorizationStatus) -> String {
  switch s {
  case .notDetermined: return "not_determined"
  case .denied: return "denied"
  case .restricted: return "restricted"
  default:
    if #available(macOS 14.0, *) {
      if s == .writeOnly { return "write_only" }
      if s == .fullAccess { return "granted" }
    }
    return "granted"
  }
}
func contactsWord(_ s: CNAuthorizationStatus) -> String {
  switch s {
  case .notDetermined: return "not_determined"
  case .denied: return "denied"
  case .restricted: return "restricted"
  default: return "granted"
  }
}
func need(_ entity: EKEntityType) throws {
  let kind = entity == .event ? "calendar" : "reminders"
  switch statusWord(EKEventStore.authorizationStatus(for: entity)) {
  case "granted": return
  case "not_determined": throw fail("not_determined", 10, kind, "macOS has not been asked yet.")
  case "denied": throw fail("denied", 11, kind, "macOS does not allow it.")
  case "restricted": throw fail("restricted", 12, kind, "This Mac's settings do not allow it.")
  default: throw fail("write_only", 13, kind, "Sullam may only add, not read.")
  }
}
func needContacts() throws {
  switch contactsWord(CNContactStore.authorizationStatus(for: .contacts)) {
  case "granted": return
  case "not_determined": throw fail("not_determined", 10, "contacts", "macOS has not been asked yet.")
  case "denied": throw fail("denied", 11, "contacts", "macOS does not allow it.")
  default: throw fail("restricted", 12, "contacts", "This Mac's settings do not allow it.")
  }
}
/** Waits for a callback-style API; macOS's question can take a while for the person to answer. */
func wait<T>(_ seconds: Double, _ kind: String, _ start: (@escaping (T) -> Void) -> Void) throws -> T {
  let sem = DispatchSemaphore(value: 0)
  var value: T?
  start { v in
    value = v
    sem.signal()
  }
  if sem.wait(timeout: .now() + seconds) == .timedOut { throw fail("timeout", 40, kind, "macOS did not answer in time.") }
  return value!
}

// ---- calendar --------------------------------------------------------------------------------------
func calendarRow(_ c: EKCalendar) -> [String: Any] {
  ["id": c.calendarIdentifier, "name": c.title, "account": c.source?.title ?? "", "writable": c.allowsContentModifications]
}
func eventRow(_ e: EKEvent) -> [String: Any] {
  var r: [String: Any] = [
    "id": e.eventIdentifier ?? "",
    "uid": e.calendarItemExternalIdentifier ?? "",
    "title": clip(e.title, 200),
    "start": iso(e.startDate),
    "end": iso(e.endDate),
    "allDay": e.isAllDay,
    "calendar": e.calendar?.title ?? "",
    "repeats": e.hasRecurrenceRules,
    "others": (e.attendees ?? []).count,
  ]
  if let o = e.occurrenceDate { r["occ"] = iso(o) }
  if let l = e.location, !l.isEmpty { r["location"] = clip(l, 200) }
  if let n = e.notes, !n.isEmpty { r["notes"] = clip(n, 600) }
  return r
}
func calendars(_ names: Any?, for entity: EKEntityType) -> [EKCalendar]? {
  guard let want = names as? [String], !want.isEmpty else { return nil }
  let all = store.calendars(for: entity)
  let picked = all.filter { c in want.contains { $0.caseInsensitiveCompare(c.title) == .orderedSame || $0 == c.calendarIdentifier } }
  return picked.isEmpty ? [] : picked
}
/** One occurrence of an event: by id, and for a repeating one by the date of that occurrence. */
func findEvent(_ req: [String: Any]) throws -> EKEvent {
  if let id = req["id"] as? String, !id.isEmpty, let first = store.event(withIdentifier: id) {
    guard let occ = date(req["occ"]), first.hasRecurrenceRules else { return first }
    let around = store.predicateForEvents(withStart: occ.addingTimeInterval(-86400), end: occ.addingTimeInterval(86400), calendars: [first.calendar])
    if let hit = store.events(matching: around).first(where: { $0.eventIdentifier == id && abs(($0.occurrenceDate ?? $0.startDate).timeIntervalSince(occ)) < 60 }) { return hit }
    throw fail("not_found", 20, "calendar", "That occurrence of the event was not found.")
  }
  // Events added before the helper existed are known by their iCal uid.
  if let uid = req["uid"] as? String, !uid.isEmpty {
    for e in store.calendarItems(withExternalIdentifier: uid) { if let ev = e as? EKEvent { return ev } }
  }
  throw fail("not_found", 20, "calendar", "That event was not found.")
}
func applyEvent(_ e: EKEvent, _ set: [String: Any]) throws {
  if let t = set["title"] as? String { e.title = clip(t, 200) }
  if let s = date(set["start"]) {
    let length = e.endDate.timeIntervalSince(e.startDate)
    e.startDate = s
    if set["end"] == nil && set["minutes"] == nil { e.endDate = s.addingTimeInterval(max(length, 60)) }
  }
  if let m = set["minutes"] as? Double { e.endDate = e.startDate.addingTimeInterval(max(1, m) * 60) }
  if let end = date(set["end"]) { e.endDate = end }
  if let a = set["allDay"] as? Bool { e.isAllDay = a }
  if let l = set["location"] as? String { e.location = l.isEmpty ? nil : clip(l, 200) }
  if let n = set["notes"] as? String { e.notes = n.isEmpty ? nil : clip(n, 2000) }
  if let name = set["calendar"] as? String, !name.isEmpty {
    guard let c = store.calendars(for: .event).first(where: { $0.title.caseInsensitiveCompare(name) == .orderedSame && $0.allowsContentModifications }) else {
      throw fail("not_found", 20, "calendar", "There is no calendar called \(name) that can be written to.")
    }
    e.calendar = c
  }
  if e.endDate < e.startDate { throw fail("bad_request", 2, "calendar", "The end is before the start.") }
}
func repeatRule(_ v: Any?) -> EKRecurrenceRule? {
  guard let s = v as? String else { return nil }
  let f: EKRecurrenceFrequency
  switch s {
  case "daily": f = .daily
  case "weekly": f = .weekly
  case "monthly": f = .monthly
  case "yearly": f = .yearly
  default: return nil
  }
  return EKRecurrenceRule(recurrenceWith: f, interval: 1, end: nil)
}

func calendarCommand(_ cmd: String, _ req: [String: Any]) throws -> Any {
  try need(.event)
  switch cmd {
  case "calendar.list":
    return ["calendars": store.calendars(for: .event).map(calendarRow)]
  case "calendar.events":
    let from = date(req["from"]) ?? Calendar.current.startOfDay(for: Date())
    let to = date(req["to"]) ?? from.addingTimeInterval(7 * 86400)
    guard to > from, to.timeIntervalSince(from) <= 400 * 86400 else { throw fail("bad_request", 2, "calendar", "Give a time span of at most a year.") }
    let cals = calendars(req["calendars"], for: .event)
    if let c = cals, c.isEmpty { return ["events": [], "total": 0] }
    var events = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: cals)).sorted { $0.startDate < $1.startDate }
    if let q = (req["query"] as? String)?.lowercased(), !q.isEmpty {
      events = events.filter { ($0.title ?? "").lowercased().contains(q) || ($0.location ?? "").lowercased().contains(q) || ($0.notes ?? "").lowercased().contains(q) }
    }
    let limit = min(max((req["limit"] as? Int) ?? 50, 1), 200)
    return ["events": events.prefix(limit).map(eventRow), "total": events.count]
  case "calendar.add":
    guard let title = req["title"] as? String, !title.isEmpty, let start = date(req["start"]) else { throw fail("bad_request", 2, "calendar", "An event needs a title and a start.") }
    let e = EKEvent(eventStore: store)
    e.title = clip(title, 200)
    e.startDate = start
    e.endDate = start.addingTimeInterval(((req["minutes"] as? Double) ?? 60) * 60)
    e.calendar = store.defaultCalendarForNewEvents
    try applyEvent(e, req.filter { ["end", "allDay", "location", "notes", "calendar"].contains($0.key) })
    if let rule = repeatRule(req["repeat"]) { e.addRecurrenceRule(rule) }
    guard e.calendar != nil else { throw fail("read_only", 21, "calendar", "There is no calendar that can be written to.") }
    try store.save(e, span: .thisEvent, commit: true)
    return ["event": eventRow(e)]
  case "calendar.change":
    let e = try findEvent(req)
    if (e.attendees ?? []).count > 0 { throw fail("read_only", 21, "calendar", "This event has other people invited; change it in Calendar.") }
    if !(e.calendar?.allowsContentModifications ?? false) { throw fail("read_only", 21, "calendar", "This calendar cannot be changed.") }
    let before = eventRow(e)
    try applyEvent(e, (req["set"] as? [String: Any]) ?? [:])
    try store.save(e, span: (req["span"] as? String) == "future" ? .futureEvents : .thisEvent, commit: true)
    return ["before": before, "event": eventRow(e)]
  case "calendar.remove":
    let e = try findEvent(req)
    if (e.attendees ?? []).count > 0 { throw fail("read_only", 21, "calendar", "This event has other people invited; remove it in Calendar.") }
    if !(e.calendar?.allowsContentModifications ?? false) { throw fail("read_only", 21, "calendar", "This calendar cannot be changed.") }
    let before = eventRow(e)
    try store.remove(e, span: (req["span"] as? String) == "future" ? .futureEvents : .thisEvent, commit: true)
    return ["before": before]
  default:
    throw fail("bad_request", 2, "calendar", "Unknown command.")
  }
}

// ---- reminders -------------------------------------------------------------------------------------
func reminderRow(_ r: EKReminder) -> [String: Any] {
  var row: [String: Any] = [
    "id": r.calendarItemIdentifier,
    "title": clip(r.title, 200),
    "list": r.calendar?.title ?? "",
    "done": r.isCompleted,
    "priority": r.priority,
  ]
  if let d = r.dueDateComponents, let due = Calendar.current.date(from: d) {
    row["due"] = iso(due)
    row["dueHasTime"] = d.hour != nil
  }
  if let n = r.notes, !n.isEmpty { row["notes"] = clip(n, 600) }
  if let c = r.completionDate { row["completed"] = iso(c) }
  return row
}
func dueComponents(_ v: Any?) -> DateComponents? {
  guard let s = v as? String, let d = date(s) else { return nil }
  let withTime = s.contains("T")
  return Calendar.current.dateComponents(withTime ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day], from: d)
}
func findReminder(_ req: [String: Any]) throws -> EKReminder {
  guard let id = req["id"] as? String, let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw fail("not_found", 20, "reminders", "That reminder was not found.") }
  return r
}
func applyReminder(_ r: EKReminder, _ set: [String: Any]) throws {
  if let t = set["title"] as? String { r.title = clip(t, 200) }
  if set.keys.contains("due") {
    r.dueDateComponents = dueComponents(set["due"])
    r.alarms = nil
    if let c = r.dueDateComponents, c.hour != nil, let d = Calendar.current.date(from: c) { r.addAlarm(EKAlarm(absoluteDate: d)) }
  }
  if let done = set["done"] as? Bool { r.isCompleted = done }
  if let n = set["notes"] as? String { r.notes = n.isEmpty ? nil : clip(n, 2000) }
  if let p = set["priority"] as? Int { r.priority = max(0, min(9, p)) }
  if let name = set["list"] as? String, !name.isEmpty {
    guard let c = store.calendars(for: .reminder).first(where: { $0.title.caseInsensitiveCompare(name) == .orderedSame && $0.allowsContentModifications }) else {
      throw fail("not_found", 20, "reminders", "There is no list called \(name).")
    }
    r.calendar = c
  }
}

func remindersCommand(_ cmd: String, _ req: [String: Any]) throws -> Any {
  try need(.reminder)
  switch cmd {
  case "reminders.lists":
    return ["lists": store.calendars(for: .reminder).map(calendarRow)]
  case "reminders.list":
    let lists = calendars(req["lists"], for: .reminder)
    if let l = lists, l.isEmpty { return ["reminders": [], "total": 0] }
    let show = (req["show"] as? String) ?? "due"
    let predicate: NSPredicate
    switch show {
    case "done": predicate = store.predicateForCompletedReminders(withCompletionDateStarting: Date().addingTimeInterval(-30 * 86400), ending: Date(), calendars: lists)
    case "open": predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
    default: predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: date(req["dueBefore"]) ?? Calendar.current.startOfDay(for: Date()).addingTimeInterval(2 * 86400), calendars: lists)
    }
    var items: [EKReminder] = try wait(20, "reminders") { done in store.fetchReminders(matching: predicate) { done($0 ?? []) } }
    if let q = (req["query"] as? String)?.lowercased(), !q.isEmpty {
      items = items.filter { ($0.title ?? "").lowercased().contains(q) || ($0.notes ?? "").lowercased().contains(q) }
    }
    let far = Date.distantFuture
    items.sort { (($0.dueDateComponents.flatMap { Calendar.current.date(from: $0) }) ?? far) < (($1.dueDateComponents.flatMap { Calendar.current.date(from: $0) }) ?? far) }
    let limit = min(max((req["limit"] as? Int) ?? 50, 1), 200)
    return ["reminders": items.prefix(limit).map(reminderRow), "total": items.count]
  case "reminders.add":
    guard let title = req["title"] as? String, !title.isEmpty else { throw fail("bad_request", 2, "reminders", "A reminder needs a title.") }
    let r = EKReminder(eventStore: store)
    r.title = clip(title, 200)
    r.calendar = store.defaultCalendarForNewReminders()
    try applyReminder(r, req.filter { ["due", "notes", "priority", "list"].contains($0.key) })
    guard r.calendar != nil else { throw fail("read_only", 21, "reminders", "There is no list that can be written to.") }
    try store.save(r, commit: true)
    return ["reminder": reminderRow(r)]
  case "reminders.change":
    let r = try findReminder(req)
    let before = reminderRow(r)
    try applyReminder(r, (req["set"] as? [String: Any]) ?? [:])
    try store.save(r, commit: true)
    return ["before": before, "reminder": reminderRow(r)]
  case "reminders.remove":
    let r = try findReminder(req)
    let before = reminderRow(r)
    try store.remove(r, commit: true)
    return ["before": before]
  default:
    throw fail("bad_request", 2, "reminders", "Unknown command.")
  }
}

// ---- contacts --------------------------------------------------------------------------------------
func contactsCommand(_ req: [String: Any]) throws -> Any {
  try needContacts()
  guard let q = (req["query"] as? String)?.trimmingCharacters(in: .whitespaces), q.count >= 2 else { throw fail("bad_request", 2, "contacts", "Give at least two letters to look for.") }
  let keys: [CNKeyDescriptor] = [CNContactGivenNameKey, CNContactFamilyNameKey, CNContactOrganizationNameKey, CNContactJobTitleKey, CNContactEmailAddressesKey, CNContactPhoneNumbersKey].map { $0 as CNKeyDescriptor }
  let cs = CNContactStore()
  var found: [String: CNContact] = [:]
  let predicates: [NSPredicate] = q.contains("@") ? [CNContact.predicateForContacts(matchingEmailAddress: q)] : q.rangeOfCharacter(from: .letters) == nil ? [CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: q))] : [CNContact.predicateForContacts(matchingName: q)]
  for p in predicates { for c in try cs.unifiedContacts(matching: p, keysToFetch: keys) { found[c.identifier] = c } }
  // A company's name is not matched by name search; a short scan of organisations catches it.
  if found.isEmpty && q.rangeOfCharacter(from: .letters) != nil {
    let fetch = CNContactFetchRequest(keysToFetch: keys)
    try cs.enumerateContacts(with: fetch) { c, stop in
      if c.organizationName.localizedCaseInsensitiveContains(q) { found[c.identifier] = c }
      if found.count >= 20 { stop.pointee = true }
    }
  }
  let limit = min(max((req["limit"] as? Int) ?? 10, 1), 30)
  let rows: [[String: Any]] = found.values.prefix(limit).map { c in
    [
      "name": [c.givenName, c.familyName].filter { !$0.isEmpty }.joined(separator: " "),
      "organisation": c.organizationName,
      "title": c.jobTitle,
      "emails": c.emailAddresses.prefix(4).map { $0.value as String },
      "phones": c.phoneNumbers.prefix(4).map { $0.value.stringValue },
    ]
  }
  return ["contacts": rows, "total": found.count]
}

// ---- the command -----------------------------------------------------------------------------------
func status() -> [String: Any] {
  ["calendar": statusWord(EKEventStore.authorizationStatus(for: .event)), "reminders": statusWord(EKEventStore.authorizationStatus(for: .reminder)), "contacts": contactsWord(CNContactStore.authorizationStatus(for: .contacts))]
}
/** The one command that may show macOS's question; the person answers it at the Mac. */
func request(_ kind: String) throws -> Any {
  switch kind {
  case "calendar", "reminders":
    let entity: EKEntityType = kind == "calendar" ? .event : .reminder
    if statusWord(EKEventStore.authorizationStatus(for: entity)) == "not_determined" {
      let _: Bool = try wait(300, kind) { done in
        if #available(macOS 14.0, *) {
          if entity == .event { store.requestFullAccessToEvents { ok, _ in done(ok) } } else { store.requestFullAccessToReminders { ok, _ in done(ok) } }
        } else {
          store.requestAccess(to: entity) { ok, _ in done(ok) }
        }
      }
    }
  case "contacts":
    if contactsWord(CNContactStore.authorizationStatus(for: .contacts)) == "not_determined" {
      let _: Bool = try wait(300, kind) { done in CNContactStore().requestAccess(for: .contacts) { ok, _ in done(ok) } }
    }
  default:
    throw fail("bad_request", 2, kind, "Unknown kind.")
  }
  return status()
}

// ---- the Trash (stage 13) ------------------------------------------------------------------------------
func trashCommand(_ req: [String: Any]) throws -> [String: Any] {
  guard let p = req["path"] as? String, p.hasPrefix("/") else { throw fail("bad_request", 2, "files", "Give the full path.") }
  var landed: NSURL?
  do {
    try FileManager.default.trashItem(at: URL(fileURLWithPath: p), resultingItemURL: &landed)
  } catch {
    let e = error as NSError
    if e.code == NSFileNoSuchFileError || e.code == NSFileReadNoSuchFileError { throw fail("not_found", 20, "files", "That file was not found.") }
    if e.code == NSFileWriteNoPermissionError || e.code == NSFileReadNoPermissionError { throw fail("denied", 11, "files", "macOS does not allow it.") }
    throw fail("internal", 70, "files", e.localizedDescription)
  }
  return ["trashed": landed?.path ?? ""]
}

let args = CommandLine.arguments
let cmd = args.count > 1 ? args[1] : "version"
let input = FileHandle.standardInput.readDataToEndOfFile()
let req = (input.isEmpty ? [:] : (try? JSONSerialization.jsonObject(with: input)) as? [String: Any]) ?? [:]
do {
  let data: Any
  switch cmd {
  case "version": data = ["version": 1]
  case "status": data = status()
  case "request": data = try request((req["kind"] as? String) ?? "")
  case "contacts.find": data = try contactsCommand(req)
  case "files.trash": data = try trashCommand(req)
  case "screen.status": data = screenStatus()
  case "screen.request": data = try screenRequest((req["kind"] as? String) ?? "")
  case "screen.apps": data = screenApps()
  case "screen.read": data = try screenRead(req)
  case "screen.act": data = try screenAct(req)
  case "screen.shot": data = try screenShot(req)
  case "screen.release": data = try screenRelease(req)
  default:
    if cmd.hasPrefix("calendar.") { data = try calendarCommand(cmd, req) }
    else if cmd.hasPrefix("reminders.") { data = try remindersCommand(cmd, req) }
    else { throw fail("bad_request", 2, "", "Unknown command \(cmd).") }
  }
  out(["ok": true, "data": data])
  fflush(stdout)
  exit(0)
} catch let f as Fail {
  out(["ok": false, "code": f.code, "kind": f.kind, "message": f.message])
  fflush(stdout)
  exit(f.exit)
} catch {
  out(["ok": false, "code": "internal", "kind": "", "message": error.localizedDescription])
  fflush(stdout)
  exit(70)
}
