#if os(iOS)
import HealthKit

struct HealthReader: Sendable {
    struct Summary: Encodable, Sendable {
        struct Row: Encodable, Sendable {
            let from: String
            let to: String?
            var steps: Int?
            var activeEnergyKcal: Int?
            var sleepHours: Double?
            var restingHeartRate: Int?
            var heartRateVariabilityMs: Int?
            var weightKg: Double?
        }

        struct Workout: Encodable, Sendable {
            let start: String
            let type: String
            let minutes: Int
            let activeEnergyKcal: Int?
        }

        let asOf: String
        let note: String
        let rows: [Row]
        let workouts: [Workout]
    }

    private struct Period {
        let start: Date
        let end: Date
        let days: Double
    }

    private static let quantities: [HKQuantityTypeIdentifier] = [
        .stepCount, .activeEnergyBurned, .restingHeartRate, .heartRateVariabilitySDNN, .bodyMass
    ]
    private static let longestDaily = 31
    private static let maximumWorkouts = 100
    private static let eveningOffset: TimeInterval = 6 * 3600
    private let store = HKHealthStore()

    func requestPermission() async -> Bool {
        var types: Set<HKObjectType> = [HKCategoryType(.sleepAnalysis), HKWorkoutType.workoutType()]
        for quantity in Self.quantities { types.insert(HKQuantityType(quantity)) }

        do {
            try await store.requestAuthorization(toShare: [], read: types)
            return true
        } catch {
            return false
        }
    }

    func read(_ days: DateInterval) async throws -> Summary {
        do {
            return try await summary(days)
        } catch let error as HKError {
            switch error.code {
            case .errorDatabaseInaccessible: throw AppleDataError.locked
            case .errorAuthorizationDenied, .errorAuthorizationNotDetermined: throw AppleDataError.denied
            default: throw AppleDataError.unavailable
            }
        }
    }

    private func summary(_ days: DateInterval) async throws -> Summary {
        let calendar = Calendar.current
        let count = calendar.dateComponents([.day], from: days.start, to: days.end).day ?? 1
        let weekly = count > Self.longestDaily
        let periods = periods(in: days, length: weekly ? 7 : 1, calendar: calendar)
        async let steps = values(.stepCount, .count(), sum: true, periods)
        async let energy = values(.activeEnergyBurned, .kilocalorie(), sum: true, periods)
        async let heart = values(.restingHeartRate, .count().unitDivided(by: .minute()), sum: false, periods)
        async let variability = values(.heartRateVariabilitySDNN, .secondUnit(with: .milli), sum: false, periods)
        async let weight = values(.bodyMass, .gramUnit(with: .kilo), sum: false, periods)
        async let sleep = sleep(periods, calendar: calendar)
        async let workouts = workouts(in: days)

        let found = try await (steps, energy, heart, variability, weight, sleep)
        let rows = periods.enumerated().map { index, period in
            Summary.Row(
                from: period.start.dayText,
                to: weekly ? period.end.addingTimeInterval(-1).dayText : nil,
                steps: found.0[index].map { Int($0.rounded()) },
                activeEnergyKcal: found.1[index].map { Int($0.rounded()) },
                sleepHours: found.5[index].map(Self.tenths),
                restingHeartRate: found.2[index].map { Int($0.rounded()) },
                heartRateVariabilityMs: found.3[index].map { Int($0.rounded()) },
                weightKg: found.4[index].map(Self.tenths)
            )
        }
        return Summary(
            asOf: Date.now.timeText,
            note: weekly
                ? "Each row is a week, and its numbers are averages per day. Sleep is per night with data."
                : "Each row is a day. Sleep counts for the day of waking up. Today is not over yet.",
            rows: rows,
            workouts: try await workouts
        )
    }

    private func periods(in days: DateInterval, length: Int, calendar: Calendar) -> [Period] {
        var periods: [Period] = []
        var start = days.start
        while start < days.end, let next = calendar.date(byAdding: .day, value: length, to: start) {
            let end = min(next, days.end)
            let elapsed = calendar.dateComponents([.day], from: start, to: min(end, .now)).day ?? 0
            periods.append(Period(start: start, end: end, days: Double(max(elapsed, 1))))
            start = next
        }
        return periods
    }

    private func values(
        _ identifier: HKQuantityTypeIdentifier, _ unit: HKUnit, sum: Bool, _ periods: [Period]
    ) async throws -> [Double?] {
        var values: [Double?] = []
        for period in periods {
            let range = HKQuery.predicateForSamples(withStart: period.start, end: period.end, options: .strictStartDate)
            let query = HKStatisticsQueryDescriptor(
                predicate: .quantitySample(type: HKQuantityType(identifier), predicate: range),
                options: sum ? .cumulativeSum : .discreteAverage
            )
            do {
                let result = try await query.result(for: store)
                let quantity = sum ? result?.sumQuantity() : result?.averageQuantity()
                values.append(quantity.map { $0.doubleValue(for: unit) / (sum ? period.days : 1) })
            } catch let error as HKError where error.code == .errorNoData {
                values.append(nil)
            }
        }
        return values
    }

    private func sleep(_ periods: [Period], calendar: Calendar) async throws -> [Double?] {
        guard let first = periods.first?.start, let last = periods.last?.end else { return [] }

        let asleep = HKCategoryValueSleepAnalysis.predicateForSamples(
            equalTo: HKCategoryValueSleepAnalysis.allAsleepValues
        )
        let range = HKQuery.predicateForSamples(
            withStart: first.addingTimeInterval(-Self.eveningOffset),
            end: last.addingTimeInterval(-Self.eveningOffset), options: .strictStartDate
        )
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(
                type: HKCategoryType(.sleepAnalysis),
                predicate: NSCompoundPredicate(andPredicateWithSubpredicates: [range, asleep])
            )],
            sortDescriptors: [SortDescriptor(\.startDate)]
        )
        var nights: [Date: TimeInterval] = [:]
        var covered = Date.distantPast
        for sample in try await query.result(for: store) {
            let start = max(sample.startDate, covered)
            guard sample.endDate > start else { continue }

            covered = sample.endDate
            let night = calendar.startOfDay(for: sample.startDate.addingTimeInterval(Self.eveningOffset))
            nights[night, default: 0] += sample.endDate.timeIntervalSince(start)
        }
        return periods.map { period in
            let slept = nights.filter { $0.key >= period.start && $0.key < period.end }.values
            return slept.isEmpty ? nil : slept.reduce(0, +) / Double(slept.count) / 3600
        }
    }

    private func workouts(in days: DateInterval) async throws -> [Summary.Workout] {
        let range = HKQuery.predicateForSamples(withStart: days.start, end: days.end, options: .strictStartDate)
        let query = HKSampleQueryDescriptor(
            predicates: [.workout(range)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)],
            limit: Self.maximumWorkouts
        )
        return try await query.result(for: store).map { workout in
            let energy = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()
            return Summary.Workout(
                start: workout.startDate.timeText,
                type: workout.workoutActivityType.name,
                minutes: Int((workout.duration / 60).rounded()),
                activeEnergyKcal: energy.map { Int($0.doubleValue(for: .kilocalorie()).rounded()) }
            )
        }
    }

    private static func tenths(_ value: Double) -> Double {
        (value * 10).rounded() / 10
    }
}

private extension HKWorkoutActivityType {
    var name: String {
        switch self {
        case .running: "Running"
        case .walking: "Walking"
        case .hiking: "Hiking"
        case .cycling: "Cycling"
        case .swimming: "Swimming"
        case .rowing: "Rowing"
        case .elliptical: "Elliptical"
        case .stairClimbing, .stairs: "Stairs"
        case .yoga: "Yoga"
        case .pilates: "Pilates"
        case .traditionalStrengthTraining, .functionalStrengthTraining: "Strength training"
        case .coreTraining: "Core training"
        case .highIntensityIntervalTraining: "Interval training"
        case .cardioDance, .socialDance: "Dance"
        case .tennis: "Tennis"
        case .soccer: "Soccer"
        case .basketball: "Basketball"
        case .golf: "Golf"
        case .climbing: "Climbing"
        case .downhillSkiing, .crossCountrySkiing: "Skiing"
        case .snowboarding: "Snowboarding"
        case .cooldown: "Cooldown"
        default: "Other"
        }
    }
}
#endif
