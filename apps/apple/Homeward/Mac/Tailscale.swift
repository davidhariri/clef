#if os(macOS)
import Foundation

enum TailscaleError: LocalizedError {
    case failed

    var errorDescription: String? {
        "Tailscale couldn’t share Homeward. Check that Tailscale is connected, then try again."
    }
}

@MainActor
enum Tailscale {
    enum State {
        case missing, signedOut, connected
    }

    private struct Status: Decodable {
        let BackendState: String
    }

    private struct Shares: Decodable {
        struct Site: Decodable {
            let Handlers: [String: Handler]?
        }

        struct Handler: Decodable {
            let Proxy: String?
        }

        struct Port: Decodable {}

        let TCP: [String: Port]?
        let Web: [String: Site]?
    }

    static let download = URL(string: "https://tailscale.com/download")!
    private static let ports = 8443...8460
    private static var tool: URL? {
        [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale"
        ]
        .first(where: FileManager.default.isExecutableFile)
        .map { URL(filePath: $0) }
    }

    static func state() async -> State {
        guard tool != nil else { return .missing }
        guard let output = try? await run(["status", "--json", "--peers=false"]),
              let status = try? JSONDecoder().decode(Status.self, from: output),
              status.BackendState == "Running" else { return .signedOut }

        return .connected
    }

    static func address(for server: URL) async -> URL? {
        guard let site = await shares()?.Web?.first(where: { proxies($0.value, to: server) }) else { return nil }
        return URL(string: "https://\(site.key)")
    }

    static func share(_ server: URL, approve: (URL) -> Void) async throws -> URL {
        if let address = await address(for: server) { return address }

        guard let shares = await shares() else { throw TailscaleError.failed }

        let used = shares.TCP ?? [:]
        guard let port = ports.first(where: { used[String($0)] == nil }) else { throw TailscaleError.failed }

        _ = try await run(["serve", "--bg", "--https=\(port)", target(server)], messages: true) { text in
            if let url = text.firstMatch(of: /https:\/\/login\.tailscale\.com\/\S+/).flatMap({ URL(string: String($0.output)) }) {
                approve(url)
            }
        }
        guard let address = await address(for: server) else { throw TailscaleError.failed }
        return address
    }

    static func stopSharing(_ address: URL) async throws {
        guard let port = address.port else { throw TailscaleError.failed }
        _ = try await run(["serve", "--https=\(port)", "off"], messages: true)
    }

    private static func shares() async -> Shares? {
        guard let output = try? await run(["serve", "status", "--json"]) else { return nil }
        return try? JSONDecoder().decode(Shares.self, from: output)
    }

    private static func proxies(_ site: Shares.Site, to server: URL) -> Bool {
        site.Handlers?["/"]?.Proxy == target(server)
    }

    private static func target(_ server: URL) -> String {
        "http://127.0.0.1:\(server.port ?? 80)"
    }

    private static func run(
        _ arguments: [String], messages: Bool = false, read: (String) -> Void = { _ in }
    ) async throws -> Data {
        guard let tool else { throw TailscaleError.failed }

        let process = Process()
        let pipe = Pipe()
        process.executableURL = tool
        process.arguments = arguments
        process.environment = ["TAILSCALE_BE_CLI": "1", "HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = pipe
        process.standardError = messages ? pipe : FileHandle.nullDevice

        let (chunks, continuation) = AsyncStream.makeStream(of: Data.self)
        pipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard data.isEmpty else {
                continuation.yield(data)
                return
            }

            handle.readabilityHandler = nil
            continuation.finish()
        }
        try process.run()
        let id = process.processIdentifier
        return try await withTaskCancellationHandler {
            var output = Data()
            for await chunk in chunks {
                output.append(chunk)
                read(String(decoding: output, as: UTF8.self))
            }
            try Task.checkCancellation()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw TailscaleError.failed }
            return output
        } onCancel: {
            kill(id, SIGTERM)
        }
    }
}
#endif
