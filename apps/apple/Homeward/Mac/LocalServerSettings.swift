#if os(macOS)
import Foundation

enum LocalServerSettings {
    static let directory = {
        let base = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config")
        let current = base.appending(path: "homeward")
        let earlier = base.appending(path: "clef")
        return !hasAgents(in: current) && hasAgents(in: earlier) ? earlier : current
    }()
    private static let file = directory.appending(path: "config.env")
    private static let portKey = "PORT"
    private static let modelKey = "MODEL"
    private static let usualPort = 8787

    static func port() throws -> Int {
        let lines = read()
        if let port = lines.lazy.compactMap({ value(portKey, in: $0) }).last { return Int(port) ?? usualPort }
        if !lines.isEmpty { return usualPort }

        let port = (usualPort..<usualPort + 20).first(where: isFree) ?? usualPort
        try write(["HOMEWARD_\(portKey)=\(port)"])
        return port
    }

    static func choose(_ model: String?) throws -> Bool {
        _ = try port()
        let lines = read()
        let next = lines.filter { value(modelKey, in: $0) == nil } + (model.map { ["HOMEWARD_\(modelKey)=\($0)"] } ?? [])
        guard next != lines else { return false }

        try write(next)
        return true
    }

    private static func hasAgents(in directory: URL) -> Bool {
        FileManager.default.fileExists(atPath: directory.appending(path: "conversations.sqlite").path)
    }

    private static func read() -> [String] {
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return [] }
        return text.split(whereSeparator: \.isNewline).map(String.init)
    }

    private static func write(_ lines: [String]) throws {
        let manager = FileManager.default
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        try Data((lines.joined(separator: "\n") + "\n").utf8).write(to: file, options: .atomic)
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    private static func value(_ key: String, in line: String) -> String? {
        let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        return parts.count == 2 && ["HOMEWARD_\(key)", "CLEF_\(key)"].contains(parts[0]) ? parts[1] : nil
    }

    private static func isFree(_ port: Int) -> Bool {
        let handle = socket(AF_INET, SOCK_STREAM, 0)
        guard handle >= 0 else { return false }
        defer { close(handle) }

        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(port).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(handle, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
    }
}
#endif
