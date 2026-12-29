import Foundation
import Network

struct ReplyServer {
    let model: LocalModel
    let token: String

    func run() async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        let (states, state) = AsyncStream<NWListener.State>.makeStream()
        listener.stateUpdateHandler = { state.yield($0) }
        listener.newConnectionHandler = { connection in
            Task { await ReplyConnection(connection).serve(model: model, token: token) }
        }
        listener.start(queue: .global())

        for await state in states {
            switch state {
            case .ready:
                if let port = listener.port { print("{\"port\":\(port.rawValue)}") }
            case .failed(let error):
                throw error
            default:
                break
            }
        }
    }
}

private struct ReplyConnection {
    private static let largestRequest = 64 * 1024 * 1024
    private static let separator = Data("\r\n\r\n".utf8)

    private let connection: NWConnection

    init(_ connection: NWConnection) {
        self.connection = connection
        connection.start(queue: .global())
    }

    func serve(model: LocalModel, token: String) async {
        defer { connection.cancel() }
        do {
            guard let (head, body) = try await read() else { return }
            let lines = head.components(separatedBy: "\r\n")
            guard lines.contains(where: { isAuthorization($0, token: token) }) else {
                try await send(status: "401 Unauthorized")
                return
            }
            guard lines[0].hasPrefix("POST /v1/chat/completions ") else {
                try await send(status: "404 Not Found")
                return
            }
            guard let request = try? JSONDecoder().decode(ReplyRequest.self, from: body) else {
                try await send(status: "400 Bad Request")
                return
            }
            try await stream(model.reply(to: request))
        } catch {
            report("A connection ended early")
        }
    }

    private func stream(_ events: AsyncThrowingStream<ReplyEvent, any Error>) async throws {
        try await send("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
        let writing = Task {
            var writer = ReplyWriter()
            do {
                for try await event in events { try await send(writer.lines(for: event)) }
                try await send("data: [DONE]\n\n", last: true)
            } catch let error as NWError {
                throw error
            } catch {
                try await send(writer.failure(error), last: true)
            }
        }
        let watching = Task {
            while try await receive(atMost: 1024) != nil {}
            writing.cancel()
        }
        let waiting = Task {
            while !Task.isCancelled {
                try await Task.sleep(for: .seconds(15))
                try await send(": waiting\n\n")
            }
        }
        defer {
            watching.cancel()
            waiting.cancel()
        }
        try await writing.value
    }

    private func isAuthorization(_ line: String, token: String) -> Bool {
        let parts = line.split(separator: ":", maxSplits: 1)
        return parts.count == 2 && parts[0].lowercased() == "authorization"
            && parts[1].trimmingCharacters(in: .whitespaces) == "Bearer \(token)"
    }

    private func read() async throws -> (head: String, body: Data)? {
        var data = Data()
        while data.count <= Self.largestRequest {
            if let end = data.range(of: Self.separator) {
                let head = String(decoding: data[..<end.lowerBound], as: UTF8.self)
                let body = data[end.upperBound...]
                if body.count >= length(head) { return (head, Data(body)) }
            }
            guard let next = try await receive(atMost: 1024 * 1024) else { return nil }
            data.append(next)
        }
        return nil
    }

    private func length(_ head: String) -> Int {
        let line = head.components(separatedBy: "\r\n").first { $0.lowercased().hasPrefix("content-length:") }
        return line.flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
    }

    private func receive(atMost count: Int) async throws -> Data? {
        try await withCheckedThrowingContinuation { continuation in
            connection.receive(minimumIncompleteLength: 1, maximumLength: count) { data, _, _, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: data) }
            }
        }
    }

    private func send(status: String) async throws {
        try await send("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", last: true)
    }

    private func send(_ text: String, last: Bool = false) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            connection.send(
                content: Data(text.utf8),
                contentContext: last ? .finalMessage : .defaultMessage,
                isComplete: last,
                completion: .contentProcessed { error in
                    if let error { continuation.resume(throwing: error) } else { continuation.resume() }
                })
        }
    }
}
