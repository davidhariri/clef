import CoreLocation
import MapKit

@MainActor
final class LocationReader: NSObject, CLLocationManagerDelegate {
    struct Place: Encodable, Sendable {
        let latitude: Double
        let longitude: Double
        let accuracyMeters: Int
        let measuredAt: String
        let place: String?
    }

    private static let recentSeconds: TimeInterval = 60
    private static let usefulAccuracy: CLLocationAccuracy = 200
    private let manager = CLLocationManager()
    private var permissionWaiters: [CheckedContinuation<Void, Never>] = []
    private var locationWaiters: [CheckedContinuation<CLLocation, Error>] = []

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func requestPermission() async -> Bool {
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation { waiter in
                permissionWaiters.append(waiter)
                manager.requestWhenInUseAuthorization()
            }
        }
        return allowed
    }

    func read() async throws -> Place {
        guard allowed else { throw AppleDataError.denied }

        let location = if let recent { recent } else { try await current() }
        return Place(
            latitude: location.coordinate.latitude,
            longitude: location.coordinate.longitude,
            accuracyMeters: Int(location.horizontalAccuracy.rounded()),
            measuredAt: location.timestamp.timeText,
            place: await Self.address(of: location)
        )
    }

    private var recent: CLLocation? {
        guard let location = manager.location, (0...Self.usefulAccuracy).contains(location.horizontalAccuracy),
              location.timestamp.timeIntervalSinceNow > -Self.recentSeconds else { return nil }
        return location
    }

    private func current() async throws -> CLLocation {
        try await withCheckedThrowingContinuation { waiter in
            locationWaiters.append(waiter)
            if locationWaiters.count == 1 { manager.requestLocation() }
        }
    }

    private var allowed: Bool {
        #if os(macOS)
        manager.authorizationStatus == .authorizedAlways
        #else
        [.authorizedAlways, .authorizedWhenInUse].contains(manager.authorizationStatus)
        #endif
    }

    private static func address(of location: CLLocation) async -> String? {
        if #available(iOS 26, *) {
            return try? await MKReverseGeocodingRequest(location: location)?.mapItems.first?.address?.fullAddress
        }
        #if os(iOS)
        let place = try? await CLGeocoder().reverseGeocodeLocation(location).first
        let parts = [place?.name, place?.locality, place?.administrativeArea, place?.country].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
        #else
        return nil
        #endif
    }

    private func finish(_ result: Result<CLLocation, Error>) {
        let waiters = locationWaiters
        locationWaiters = []
        for waiter in waiters { waiter.resume(with: result) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            guard self.manager.authorizationStatus != .notDetermined else { return }

            let waiters = permissionWaiters
            permissionWaiters = []
            for waiter in waiters { waiter.resume() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        MainActor.assumeIsolated { finish(.success(location)) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let denied = (error as? CLError)?.code == .denied
        MainActor.assumeIsolated { finish(.failure(denied ? AppleDataError.denied : AppleDataError.unavailable)) }
    }
}
