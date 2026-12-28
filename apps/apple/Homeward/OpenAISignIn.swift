import Foundation
import Network

enum OpenAIError: LocalizedError {
    case invalidSignIn, denied, unsupported, conflict, noModels, providerFailed, listenerFailed, timedOut

    var errorDescription: String? {
        switch self {
        case .invalidSignIn: "This sign-in is invalid or expired. Try again."
        case .denied: "ChatGPT plan access wasn’t granted. Sign in again and allow Homeward to use your plan."
        case .unsupported: "Update your Homeward server to manage OpenAI."
        case .conflict: "OpenAI settings changed on the server. Reload to check the connection."
        case .noModels: "This ChatGPT plan has no models that work with Homeward."
        case .providerFailed: "OpenAI couldn’t complete the request. Try again later."
        case .listenerFailed: "Homeward couldn’t start sign-in on this device. Try again."
        case .timedOut: "Sign-in timed out. Try again."
        }
    }
}

struct OpenAICallback: Encodable, Sendable {
    let code: String
    let state: String
    let clientId: String
}

@MainActor
final class OpenAISignIn {
    private enum Event {
        case ready(UInt16)
        case callback(Result<OpenAICallback, OpenAIError>)
    }

    private let events = AsyncThrowingStream<Event, Error>.makeStream()
    private var connections: [NWConnection] = []
    private var state: String?

    func authorize(start: (UInt16) async throws -> String, open: (URL) -> Void) async throws -> OpenAICallback {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        parameters.requiredInterfaceType = .loopback
        guard let listener = try? NWListener(using: parameters) else { throw OpenAIError.listenerFailed }

        let timeout = Task {
            try await Task.sleep(for: .seconds(300))
            events.continuation.finish(throwing: OpenAIError.timedOut)
        }
        defer {
            timeout.cancel()
            state = nil
            listener.cancel()
            for connection in connections { connection.cancel() }
            connections.removeAll()
            events.continuation.finish()
        }

        listener.stateUpdateHandler = { [weak listener, continuation = events.continuation] status in
            switch status {
            case .ready:
                if let port = listener?.port { continuation.yield(.ready(port.rawValue)) }
            case .failed, .waiting: continuation.finish(throwing: OpenAIError.listenerFailed)
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self, weak listener] connection in
            Task { @MainActor in
                guard let self, let port = listener?.port, self.state != nil, self.connections.count < 4 else {
                    connection.cancel()
                    return
                }
                self.accept(connection, port: port.rawValue)
            }
        }
        listener.start(queue: .main)

        for try await event in events.stream {
            try Task.checkCancellation()
            switch event {
            case .ready(let port):
                let address = try await start(port)
                try Task.checkCancellation()
                open(try authorizationURL(address, port: port))
            case .callback(let result): return try result.get()
            }
        }
        throw CancellationError()
    }

    func cancel() {
        events.continuation.finish(throwing: CancellationError())
    }

    private func authorizationURL(_ address: String, port: UInt16) throws -> URL {
        guard address.hasPrefix("https://auth.openai.com/api/accounts/authorize?"),
              let url = URL(string: address, encodingInvalidCharacters: false),
              let query = query(address), query["redirect_uri"] == "http://127.0.0.1:\(port)/auth/callback",
              let state = query["state"], state.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw OpenAIError.invalidSignIn
        }

        self.state = state
        return url
    }

    private func query(_ address: String) -> [String: String]? {
        guard let url = URLComponents(string: address, encodingInvalidCharacters: false),
              url.fragment == nil, let items = url.queryItems else { return nil }

        var values: [String: String] = [:]
        for item in items {
            guard let value = item.value, !value.isEmpty, !item.name.isEmpty,
                  !value.contains(where: \.isNewline), values[item.name] == nil else { return nil }
            values[item.name] = value
        }
        return values
    }

    private func accept(_ connection: NWConnection, port: UInt16) {
        connections.append(connection)
        connection.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak connection] in
            if let connection { self?.close(connection) }
        }
        receive(connection, port: port, buffer: Data())
    }

    private func close(_ connection: NWConnection) {
        connections.removeAll { $0 === connection }
        connection.cancel()
    }

    private func receive(_ connection: NWConnection, port: UInt16, buffer: Data) {
        let limit = 8192
        connection.receive(minimumIncompleteLength: 1, maximumLength: limit - buffer.count) { data, _, done, error in
            Task { @MainActor in
                guard let data, error == nil, self.connections.contains(where: { $0 === connection }) else {
                    return self.close(connection)
                }

                let request = buffer + data
                if let end = request.range(of: Data("\r\n\r\n".utf8)) {
                    let result = end.upperBound == request.endIndex ? self.callback(request, port: port) : nil
                    self.reply(connection, result: result)
                } else if done || request.count >= limit {
                    self.close(connection)
                } else {
                    self.receive(connection, port: port, buffer: request)
                }
            }
        }
    }

    private func callback(_ request: Data, port: UInt16) -> Result<OpenAICallback, OpenAIError>? {
        guard let state, let text = String(data: request, encoding: .ascii) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        let fields = lines[0].components(separatedBy: " ")
        guard fields.count == 3, fields[0] == "GET", fields[2] == "HTTP/1.1",
              validHeaders(lines.dropFirst().dropLast(2), port: port),
              fields[1].hasPrefix("/auth/callback?"), let query = query(fields[1]),
              query["state"] == state else { return nil }

        if let error = query["error"] { return .failure(error == "access_denied" ? .denied : .invalidSignIn) }
        guard let code = query["code"], let clientId = query["client_id"],
              clientId != "dynamic_agent_client" else { return .failure(.invalidSignIn) }

        return .success(OpenAICallback(code: code, state: state, clientId: clientId))
    }

    private func validHeaders(_ lines: ArraySlice<String>, port: UInt16) -> Bool {
        var host: String?
        for line in lines {
            guard let colon = line.firstIndex(of: ":"), !line.contains(where: \.isNewline) else { return false }
            let name = line[..<colon].lowercased()
            guard !name.isEmpty, !name.contains(where: \.isWhitespace), name != "transfer-encoding" else { return false }
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if name == "content-length", value != "0" { return false }
            if name == "host" {
                guard host == nil else { return false }
                host = value
            }
        }
        return host == "127.0.0.1:\(port)"
    }

    private func reply(_ connection: NWConnection, result: Result<OpenAICallback, OpenAIError>?) {
        if result != nil { state = nil }
        let status = result == nil ? "400 Bad Request" : "204 No Content"
        let response = "HTTP/1.1 \(status)\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in
            Task { @MainActor in
                self.close(connection)
                if let result { self.events.continuation.yield(.callback(result)) }
            }
        })
    }
}
