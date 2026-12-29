import Foundation
import OSLog

enum Log {
    static let subsystem = Bundle.main.bundleIdentifier ?? "Homeward"
    static let connection = Logger(subsystem: subsystem, category: "connection")
    static let notifications = Logger(subsystem: subsystem, category: "notifications")
    static let server = Logger(subsystem: subsystem, category: "server")
}
