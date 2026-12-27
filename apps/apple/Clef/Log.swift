import Foundation
import OSLog

enum Log {
    static let subsystem = Bundle.main.bundleIdentifier ?? "Clef"
    static let connection = Logger(subsystem: subsystem, category: "connection")
    static let server = Logger(subsystem: subsystem, category: "server")
}
