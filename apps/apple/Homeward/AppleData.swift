import CoreLocation
import EventKit
import SwiftUI
#if os(iOS)
import HealthKit
#endif

enum AppleData: String, CaseIterable, Codable, Identifiable, Sendable {
    case location, calendar, reminders, health

    static var available: [AppleData] {
        #if os(iOS)
        HKHealthStore.isHealthDataAvailable() ? allCases : allCases.filter { $0 != .health }
        #else
        allCases.filter { $0 != .health }
        #endif
    }

    static var summary: String {
        available.map(\.title).formatted(.list(type: .and))
    }

    var id: Self { self }

    var title: String {
        switch self {
        case .location: "Location"
        case .calendar: "Calendar"
        case .reminders: "Reminders"
        case .health: "Health"
        }
    }

    var subject: String {
        self == .health ? "Health data" : rawValue
    }

    var icon: String {
        switch self {
        case .location: "location"
        case .calendar: "calendar"
        case .reminders: "checklist"
        case .health: "heart"
        }
    }

    var contents: String {
        switch self {
        case .location: "where you are now"
        case .calendar: "your events, with their places and notes"
        case .reminders: "your open reminders, with their notes"
        case .health: "your steps, active energy, sleep, workouts, resting heart rate, heart rate variability and weight"
        }
    }
}

struct DeviceQuestion: Decodable, Sendable {
    let id: UUID
    let read: AppleData
    let from: String?
    let to: String?

    func days(default first: Int, _ last: Int) throws -> DateInterval {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: .now)
        let start = try from.map(Self.day) ?? calendar.date(byAdding: .day, value: first, to: today)
        let lastDay = try to.map(Self.day) ?? calendar.date(byAdding: .day, value: last, to: today)
        guard let start, let lastDay, let end = calendar.date(byAdding: .day, value: 1, to: lastDay), start < end else {
            throw AppleDataError.unavailable
        }
        return DateInterval(start: start, end: end)
    }

    private static func day(_ text: String) throws -> Date {
        try Date(text, strategy: Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }
}

enum AppleDataError: String, Error, Encodable {
    case denied, locked, unavailable, tooLarge
}

@MainActor
final class AppleDataReader {
    static let shared = AppleDataReader()
    private static let maximumItems = 200
    private static let maximumBytes = 60_000
    private let location = LocationReader()
    private let events = EKEventStore()
    #if os(iOS)
    private let health = HealthReader()
    #endif

    func requestPermission(for data: AppleData) async throws -> Bool {
        switch data {
        case .location: return await location.requestPermission()
        case .calendar: return (try? await events.requestFullAccessToEvents()) ?? false
        case .reminders: return (try? await events.requestFullAccessToReminders()) ?? false
        case .health:
            #if os(iOS)
            try await health.requestPermission()
            return true
            #else
            return false
            #endif
        }
    }

    func answer(_ question: DeviceQuestion) async -> Data {
        do {
            let answer = try await read(question)
            guard answer.count <= Self.maximumBytes else { throw AppleDataError.tooLarge }
            return answer
        } catch {
            let reason = error as? AppleDataError ?? .unavailable
            return (try? JSONEncoder().encode(["error": reason])) ?? Data()
        }
    }

    private func read(_ question: DeviceQuestion) async throws -> Data {
        switch question.read {
        case .location: try encoded(await location.read())
        case .calendar: try encoded(calendar(in: question.days(default: 0, 6)))
        case .reminders: try encoded(await reminders())
        case .health:
            #if os(iOS)
            try encoded(await health.read(question.days(default: -6, 0)))
            #else
            throw AppleDataError.unavailable
            #endif
        }
    }

    private func encoded(_ value: some Encodable) throws -> Data {
        try JSONEncoder().encode(["data": value])
    }

    private struct Events: Encodable {
        struct Event: Encodable {
            let title: String
            let start: String
            let end: String
            let allDay: Bool?
            let location: String?
            let notes: String?
            let calendar: String?
        }

        let from: String
        let to: String
        let events: [Event]
        let notShown: Int?
    }

    private func calendar(in days: DateInterval) throws -> Events {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else { throw AppleDataError.denied }

        let predicate = events.predicateForEvents(withStart: days.start, end: days.end, calendars: nil)
        let found = events.events(matching: predicate).sorted { $0.startDate < $1.startDate }
        let shown = found.prefix(Self.maximumItems).map { event in
            Events.Event(
                title: event.title ?? "",
                start: event.isAllDay ? event.startDate.dayText : event.startDate.timeText,
                end: event.isAllDay ? event.endDate.dayText : event.endDate.timeText,
                allDay: event.isAllDay ? true : nil,
                location: event.location?.excerpt,
                notes: event.notes?.excerpt,
                calendar: event.calendar?.title
            )
        }
        return Events(from: days.start.dayText, to: days.end.addingTimeInterval(-1).dayText, events: shown,
                      notShown: found.count > shown.count ? found.count - shown.count : nil)
    }

    private struct Reminders: Encodable {
        struct Reminder: Encodable {
            let title: String
            let due: String?
            let list: String?
            let notes: String?
        }

        let reminders: [Reminder]
        let notShown: Int?
    }

    private func reminders() async throws -> Reminders {
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else { throw AppleDataError.denied }

        let predicate = events.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)
        let maximum = Self.maximumItems
        return try await withCheckedThrowingContinuation { continuation in
            events.fetchReminders(matching: predicate) { @Sendable found in
                guard let found else { return continuation.resume(throwing: AppleDataError.unavailable) }

                let dated = found.map { (reminder: $0, due: $0.dueDateComponents.flatMap(Calendar.current.date)) }
                    .sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
                let shown = dated.prefix(maximum).map { item in
                    let timed = item.reminder.dueDateComponents?.hour != nil
                    return Reminders.Reminder(
                        title: item.reminder.title ?? "",
                        due: timed ? item.due?.timeText : item.due?.dayText,
                        list: item.reminder.calendar?.title,
                        notes: item.reminder.notes?.excerpt
                    )
                }
                continuation.resume(returning: Reminders(
                    reminders: shown, notShown: found.count > shown.count ? found.count - shown.count : nil
                ))
            }
        }
    }
}

extension Date {
    var dayText: String {
        formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }

    var timeText: String {
        formatted(Date.ISO8601FormatStyle(timeZone: .current)
            .year().month().day().time(includingFractionalSeconds: false).timeZone(separator: .colon))
    }
}

private extension String {
    var excerpt: String? {
        let text = trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        return text.count > 300 ? text.prefix(300) + "…" : text
    }
}
