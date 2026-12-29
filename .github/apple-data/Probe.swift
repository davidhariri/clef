import EventKit
import SwiftUI
#if os(iOS)
import HealthKit
#endif

let probeConnection = try! JSONDecoder().decode(Connection.self, from: Data(#"{"server":"\#(UserDefaults.standard.string(forKey: "address") ?? "http://127.0.0.1:1")","token":"fixture"}"#.utf8))

struct ProbeView: View {
    let server: Server
    @State private var seeded = ""

    var body: some View {
        if UserDefaults.standard.bool(forKey: "seed") {
            Text("Seed \(seeded)").task { await seed() }
        } else {
            AgentSettingsView(server: server, api: ChatAPI(connection: probeConnection, id: "1"), agentName: "Harbour",
                              path: UserDefaults.standard.bool(forKey: "direct") ? [.appleData] : [],
                              lookChanged: { _ in }, finished: {})
        }
    }

    private func seed() async {
        #if os(iOS)
        do {
            let events = EKEventStore()
            let event = EKEvent(eventStore: events)
            event.title = "Ferry"; event.location = "Dock 2"; event.calendar = events.defaultCalendarForNewEvents
            event.startDate = .now.addingTimeInterval(7200); event.endDate = .now.addingTimeInterval(10800)
            try events.save(event, span: .thisEvent)
            let reminder = EKReminder(eventStore: events)
            reminder.title = "Buy tickets"; reminder.calendar = events.defaultCalendarForNewReminders()
            reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day], from: .now)
            try events.save(reminder, commit: true)
            let store = HKHealthStore()
            let types: Set<HKSampleType> = [HKQuantityType(.stepCount), HKQuantityType(.activeEnergyBurned), HKQuantityType(.restingHeartRate), HKQuantityType(.heartRateVariabilitySDNN), HKQuantityType(.bodyMass), HKCategoryType(.sleepAnalysis), HKWorkoutType.workoutType()]
            try await store.requestAuthorization(toShare: types, read: [])
            let today = Calendar.current.startOfDay(for: .now)
            func quantity(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit, _ value: Double, day: Int) -> HKQuantitySample {
                let at = Calendar.current.date(byAdding: .day, value: day, to: today)!.addingTimeInterval(43200)
                return HKQuantitySample(type: HKQuantityType(id), quantity: .init(unit: unit, doubleValue: value), start: at, end: at.addingTimeInterval(60))
            }
            let slept = Calendar.current.date(byAdding: .day, value: -2, to: today)!.addingTimeInterval(23 * 3600)
            var samples: [HKSample] = [
                quantity(.stepCount, .count(), 4000, day: -1), quantity(.stepCount, .count(), 2500, day: -2),
                quantity(.activeEnergyBurned, .kilocalorie(), 321, day: -1),
                quantity(.restingHeartRate, .count().unitDivided(by: .minute()), 58, day: -1),
                quantity(.heartRateVariabilitySDNN, .secondUnit(with: .milli), 44, day: -1),
                quantity(.bodyMass, .gramUnit(with: .kilo), 70.25, day: -1)
            ]
            samples.append(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, start: slept, end: slept.addingTimeInterval(7.5 * 3600)))
            samples.append(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue, start: slept.addingTimeInterval(3600), end: slept.addingTimeInterval(8 * 3600)))
            samples.append(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: HKCategoryValueSleepAnalysis.inBed.rawValue, start: slept.addingTimeInterval(-3600), end: slept.addingTimeInterval(9 * 3600)))
            try await store.save(samples)
            let configuration = HKWorkoutConfiguration(); configuration.activityType = .running
            let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: nil)
            let start = Calendar.current.date(byAdding: .day, value: -1, to: today)!.addingTimeInterval(36000)
            try await builder.beginCollection(at: start); try await builder.endCollection(at: start.addingTimeInterval(1800)); _ = try await builder.finishWorkout()
            seeded = "done"
        } catch { seeded = "failed \(error)" }
        #endif
    }
}
