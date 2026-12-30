import EventKit
import Foundation

// Usage: mac_pim [--request]
// Prints JSON with calendar events (next 7 days) and incomplete reminders.
let allowRequest = CommandLine.arguments.contains("--request")
let store = EKEventStore()
let sema = DispatchSemaphore(value: 0)

func jsonOut(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("{\"ok\":false}")
    }
}

func checkAccess(
    status: EKAuthorizationStatus,
    requestFn: (@escaping (Bool, Error?) -> Void) -> Void
) -> (granted: Bool, statusName: String) {
    switch status {
    case .fullAccess, .authorized:
        return (true, "authorized")
    case .writeOnly:
        return (false, "write_only")
    case .denied:
        return (false, "denied")
    case .restricted:
        return (false, "restricted")
    case .notDetermined:
        if !allowRequest {
            return (false, "not_determined")
        }
        var ok = false
        let reqSema = DispatchSemaphore(value: 0)
        requestFn { granted, _ in
            ok = granted
            reqSema.signal()
        }
        _ = reqSema.wait(timeout: .now() + 8.0)
        return (ok, ok ? "authorized" : "denied")
    @unknown default:
        return (false, "unknown")
    }
}

let calStatus = checkAccess(status: EKEventStore.authorizationStatus(for: .event)) { cb in
    store.requestFullAccessToEvents(completion: cb)
}

let remStatus = checkAccess(status: EKEventStore.authorizationStatus(for: .reminder)) { cb in
    store.requestFullAccessToReminders(completion: cb)
}

var eventsOut: [[String: Any]] = []
if calStatus.granted {
    let cal = Calendar.current
    let start = cal.startOfDay(for: Date())
    let end = cal.date(byAdding: .day, value: 7, to: start) ?? Date().addingTimeInterval(7 * 86400)
    let pred = store.predicateForEvents(withStart: start, end: end, calendars: nil)
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime]
    for ev in store.events(matching: pred).sorted(by: { $0.startDate < $1.startDate }).prefix(12) {
        eventsOut.append([
            "title": ev.title ?? "",
            "start": iso.string(from: ev.startDate),
            "end": iso.string(from: ev.endDate),
            "all_day": ev.isAllDay,
            "location": ev.location ?? "",
            "calendar": ev.calendar.title,
        ])
    }
}

var remindersOut: [[String: Any]] = []
if remStatus.granted {
    let pred = store.predicateForIncompleteReminders(
        withDueDateStarting: nil,
        ending: nil,
        calendars: nil
    )
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime]
    store.fetchReminders(matching: pred) { items in
        if let list = items {
            for r in list.prefix(15) {
                var dueStr = ""
                if let comps = r.dueDateComponents, let dt = Calendar.current.date(from: comps) {
                    dueStr = iso.string(from: dt)
                }
                remindersOut.append([
                    "title": r.title ?? "",
                    "due": dueStr,
                    "priority": r.priority,
                    "list": r.calendar?.title ?? "",
                ])
            }
        }
        sema.signal()
    }
    _ = sema.wait(timeout: .now() + 3.0)
}

jsonOut([
    "ok": true,
    "calendar_status": calStatus.statusName,
    "reminders_status": remStatus.statusName,
    "events": eventsOut,
    "reminders": remindersOut,
])
