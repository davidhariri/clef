import SwiftUI
import UserNotifications

#if os(macOS)
typealias PlatformApplicationDelegate = NSApplicationDelegate
#else
typealias PlatformApplicationDelegate = UIApplicationDelegate
#endif

@MainActor @Observable
final class ReplyNotifications {
    static let shared = ReplyNotifications()
    #if os(iOS)
    private static let retries: [Duration] = [.seconds(2), .seconds(10)]
    #endif
    private static let options: UNAuthorizationOptions = [.alert, .sound, .badge]
    private let center = UNUserNotificationCenter.current()
    private var asking = false
    private var connection: Connection?
    #if os(iOS)
    private var token: Data?
    private var update: Task<Void, Never>?
    private var subscription: Task<Void, Error>?
    private var readyUntil: TimeInterval = 0
    private var pendingRemoval = false
    #endif
    private(set) var permission: UNAuthorizationStatus?
    private(set) var failure: String?
    private(set) var received = 0
    var target: String?
    var visibleChat: String?

    let installation: String = {
        let key = "pushInstallation"
        if let value = UserDefaults.standard.string(forKey: key) { return value }

        let value = UUID().uuidString
        UserDefaults.standard.set(value, forKey: key)
        return value
    }()

    var status: String {
        switch permission {
        case .authorized: failure != nil ? "Couldn’t finish setup" : settingUp ? "Setting up…" : "On"
        case .denied: "Off"
        case .notDetermined: "Not requested"
        case .provisional: "Quiet delivery"
        case .ephemeral: "Temporary"
        default: "Checking…"
        }
    }

    private var settingUp: Bool {
        #if os(iOS)
        update != nil && readyUntil == 0
        #else
        false
        #endif
    }

    func sent() {
        guard let current = connection, !asking, permission == nil || permission == .notDetermined else { return }

        asking = true
        Task {
            defer { asking = false }
            if await center.notificationSettings().authorizationStatus == .notDetermined, connection == current {
                _ = try? await center.requestAuthorization(options: Self.options)
            }

            await refresh()
        }
    }

    func showBadge(_ count: Int) {
        center.setBadgeCount(count, withCompletionHandler: nil)
    }

    func arrived() {
        received += 1
    }

    func disconnect(_ current: Connection) {
        connection = nil
        visibleChat = nil
        target = nil
        failure = nil
        #if os(iOS)
        update?.cancel()
        update = nil
        readyUntil = 0
        pendingRemoval = false
        setSubscription(current, handle: nil)
        #endif
    }

    func connect(_ current: Connection) async {
        guard !Task.isCancelled, !Connection.paused else { return }
        connection = current
        await refresh()
    }

    func refresh() async {
        guard let current = connection else { return }

        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .authorized, settings.badgeSetting == .notSupported {
            _ = try? await center.requestAuthorization(options: Self.options)
            settings = await center.notificationSettings()
        }
        let status = settings.authorizationStatus
        guard !Task.isCancelled, current == connection else { return }

        let previous = permission
        permission = status
        #if os(iOS)
        await updateSubscription(for: current, previous: previous)
        #endif
    }

    #if os(iOS)
    private func updateSubscription(for current: Connection, previous: UNAuthorizationStatus?) async {
        if permission == .denied {
            readyUntil = 0
            update?.cancel()
            update = nil
            failure = nil
            if previous != .denied { pendingRemoval = true }
            if pendingRemoval {
                do {
                    try await setSubscription(current, handle: nil).value
                    if connection == current { pendingRemoval = false }
                } catch {
                    return
                }
            }
        } else if permission != .notDetermined {
            UIApplication.shared.registerForRemoteNotifications()
            subscribe()
        }
    }

    func registered(_ value: Data) {
        guard connection != nil else { return }
        if value != token {
            update?.cancel()
            update = nil
            readyUntil = 0
            token = value
        }
        subscribe()
    }

    func retry() async {
        update?.cancel()
        update = nil
        readyUntil = 0
        failure = nil
        await refresh()
    }

    func registrationFailed(_ error: Error) {
        fail(PushRelay.Failure(step: "device token", cause: error))
    }

    @discardableResult
    private func setSubscription(_ current: Connection, handle: String?, previewKey: Data? = nil) -> Task<Void, Error> {
        let task = Task { [subscription, installation] in
            _ = await subscription?.result
            try await ChatAPI.subscribe(current, installation: installation, handle: handle, previewKey: previewKey)
        }
        subscription = task
        return task
    }

    private func subscribe() {
        guard let connection, let token, update == nil, let permission, permission != .denied,
              permission != .notDetermined, readyUntil < Date.now.timeIntervalSince1970 + 86400 else { return }

        update = Task {
            defer { if !Task.isCancelled { update = nil } }
            for delay in Self.retries.map(Optional.some) + [nil] {
                do {
                    try await register(token, with: connection)
                    return
                } catch {
                    guard !Task.isCancelled else { return }

                    guard let delay else { return fail(error) }
                    do { try await Task.sleep(for: delay) } catch { return }
                }
            }
        }
    }

    private func fail(_ error: any Error) {
        let reason = error as? PushRelay.Failure ?? PushRelay.Failure(step: "server", cause: error)
        Log.notifications.error("Reply notification setup failed: \(reason.description, privacy: .public)")
        if connection != nil, permission != .denied { failure = reason.description }
    }

    private func register(_ token: Data, with connection: Connection) async throws {
        let handle = try await PushRelay.shared.register(token)
        try Task.checkCancellation()
        let key = try? PreviewKey.register(connection, installation: installation)
        try await setSubscription(connection, handle: handle.handle, previewKey: key).value
        try Task.checkCancellation()
        readyUntil = key == nil ? 0 : handle.expiresAt
        failure = nil
    }
    #endif
}

final class NotificationDelegate: NSObject, PlatformApplicationDelegate, UNUserNotificationCenterDelegate {
    #if os(macOS)
    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
    }
    #else
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        ReplyNotifications.shared.registered(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        ReplyNotifications.shared.registrationFailed(error)
    }
    #endif

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler complete: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let id = notification.request.content.userInfo["conversationId"] as? String
        Task { @MainActor in
            ReplyNotifications.shared.arrived()
            complete(Connection.paused || ReplyNotifications.shared.visibleChat == id ? [] : [.banner, .list])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler complete: @escaping @Sendable () -> Void
    ) {
        let opened = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let id = response.notification.request.content.userInfo["conversationId"] as? String
        Task { @MainActor in
            if opened, !Connection.paused, let id { ReplyNotifications.shared.target = id }
            complete()
        }
    }
}

struct NotificationSettings: View {
    private let notifications = ReplyNotifications.shared
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section {
            #if os(macOS)
            LabeledContent { action } label: { summary }
            #else
            summary
            action.rowAction()
            #endif
        } footer: {
            #if os(macOS)
            Text("Alerts arrive while Homeward is open on this Mac. They can show the agent’s name and part of the reply.")
            #else
            if let failure = notifications.failure {
                Text("iOS allows notifications, but Homeward couldn’t finish setting them up. Check your connection, then try again. (\(failure))")
            } else {
                Text("Alerts can show the agent’s name and part of the reply. You can hide previews in iOS Settings.")
            }
            #endif
        }
        .task { await notifications.refresh() }
    }

    private var summary: some View {
        SettingsRow(symbol: "bell.badge", title: Text("Reply notifications"), detail: Text(notifications.status))
    }

    @ViewBuilder private var action: some View {
        if notifications.permission == .notDetermined {
            Button("Turn On") { notifications.sent() }
        } else if notifications.failure != nil {
            #if os(iOS)
            Button("Try Again") { Task { await notifications.retry() } }
            #endif
        } else if let url = systemSettings {
            Button("Open Settings") { openURL(url) }
        }
    }

    private var systemSettings: URL? {
        #if os(macOS)
        URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "")")
        #else
        URL(string: UIApplication.openNotificationSettingsURLString)
        #endif
    }
}
