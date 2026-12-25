import SwiftUI
import UserNotifications

@MainActor @Observable
final class ReplyNotifications {
    static let shared = ReplyNotifications()
    private let center = UNUserNotificationCenter.current()
    private var asking = false
    private var connection: Connection?
    private var token: Data?
    private var update: Task<Void, Never>?
    private var readyUntil: TimeInterval = 0
    private var pendingRemoval = false
    private(set) var permission: UNAuthorizationStatus?
    private(set) var failed = false
    var target: String?
    var visibleChat: String?

    private let id: String = {
        let key = "pushInstallation"
        if let value = UserDefaults.standard.string(forKey: key) { return value }

        let value = UUID().uuidString
        UserDefaults.standard.set(value, forKey: key)
        return value
    }()

    var installation: String? {
        permission == .denied ? nil : id
    }

    var status: String {
        switch permission {
        case .authorized: failed ? "Setup incomplete" : "On"
        case .denied: "Off"
        case .notDetermined: "Not requested"
        case .provisional: "Quiet delivery"
        case .ephemeral: "Temporary"
        default: "Checking…"
        }
    }

    func sent() {
        guard !asking, permission == nil || permission == .notDetermined else { return }

        asking = true
        Task {
            defer { asking = false }
            if await center.notificationSettings().authorizationStatus == .notDetermined {
                _ = try? await center.requestAuthorization(options: [.alert, .sound])
            }

            if let connection { await refresh(connection) }
        }
    }

    func refresh(_ current: Connection) async {
        if current != connection {
            update?.cancel()
            update = nil
            readyUntil = 0
            failed = false
            pendingRemoval = false
            connection = current
        }

        let status = await center.notificationSettings().authorizationStatus
        guard current == connection else { return }

        let previous = permission
        permission = status
        if status == .denied {
            readyUntil = 0
            update?.cancel()
            update = nil
            failed = false
            if previous != .denied { pendingRemoval = true }
            if pendingRemoval {
                do {
                    try await ChatAPI.subscribe(current, installation: id, handle: nil)
                    if connection == current { pendingRemoval = false }
                } catch {
                    return
                }
            }
        } else if status != .notDetermined {
            UIApplication.shared.registerForRemoteNotifications()
            subscribe()
        }
    }

    func registered(_ value: Data) {
        if value != token {
            update?.cancel()
            update = nil
            readyUntil = 0
            token = value
        }
        subscribe()
    }

    func registrationFailed() {
        if permission != .denied { failed = true }
    }

    private func subscribe() {
        guard let connection, let token, update == nil, let permission, permission != .denied,
              permission != .notDetermined, readyUntil < Date.now.timeIntervalSince1970 + 86400 else { return }

        update = Task {
            defer { if !Task.isCancelled { update = nil } }
            do {
                let handle = try await PushRelay.shared.register(token)
                try Task.checkCancellation()
                let key = try? PreviewKey.register(connection, installation: id)
                try await ChatAPI.subscribe(connection, installation: id, handle: handle.handle, previewKey: key)
                try Task.checkCancellation()
                readyUntil = key == nil ? 0 : handle.expiresAt
                failed = false
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}

final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        ReplyNotifications.shared.registered(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        ReplyNotifications.shared.registrationFailed()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler complete: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let id = notification.request.content.userInfo["conversationId"] as? String
        Task { @MainActor in
            complete(ReplyNotifications.shared.visibleChat == id ? [] : [.banner, .list])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler complete: @escaping @Sendable () -> Void
    ) {
        let opened = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let id = response.notification.request.content.userInfo["conversationId"] as? String
        Task { @MainActor in
            if opened, let id { ReplyNotifications.shared.target = id }
            complete()
        }
    }
}

struct NotificationSettings: View {
    let connection: Connection
    private let notifications = ReplyNotifications.shared

    var body: some View {
        Section {
            LabeledContent("Reply notifications", value: notifications.status)
            if notifications.permission == .notDetermined {
                Button("Enable Notifications") { notifications.sent() }
            } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                Button("Open Notification Settings") { UIApplication.shared.open(url) }
            }
        } footer: {
            if notifications.failed {
                Text("iOS allows notifications, but Clef couldn’t finish setup. Open Clef again to retry.")
            } else {
                Text("Alerts can show the chat title and part of the reply. Choose when to show previews in Settings → Notifications → Clef → Show Previews.")
            }
        }
        .task { await notifications.refresh(connection) }
    }
}
