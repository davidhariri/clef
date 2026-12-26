import Foundation

@main
@MainActor
struct OpenAISignInProbe {
    static func main() async throws {
        try await rejectInvalidAuthorization()
        try await complete()
        try await deny()
        try await cancel(dismissBrowser: true)
        try await cancel(dismissBrowser: false)
        print("OpenAI loopback checks passed")
    }

    static func authorization(_ port: UInt16) -> String {
        "https://auth.openai.com/api/accounts/authorize?state=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A\(port)%2Fauth%2Fcallback"
    }

    static func rejectInvalidAuthorization() async throws {
        for change in [
            ("auth.openai.com", "auth.openai.com.example"), ("authorize?", "authorize/other?"),
            ("127.0.0.1", "localhost"), ("%2Fauth", "0%2Fauth"), ("fixture", ""), ("fixture", "fixture&state=other"),
            ("callback", "callback#fragment")
        ] {
            do {
                _ = try await OpenAISignIn().authorize { port in
                    authorization(port).replacingOccurrences(of: change.0, with: change.1)
                } open: { _ in preconditionFailure("Opened an invalid authorization URL") }
                preconditionFailure("Accepted an invalid authorization URL")
            } catch OpenAIError.invalidSignIn {}
        }
    }

    static func request(_ port: UInt16, _ target: String, method: String = "GET") async throws -> Int? {
        let url = URL(string: "http://127.0.0.1:\(port)\(target)")!
        var request = URLRequest(url: url, timeoutInterval: 2)
        request.httpMethod = method
        let (body, response) = try await URLSession.shared.data(for: request)
        precondition(body.isEmpty)
        return (response as? HTTPURLResponse)?.statusCode
    }

    static func complete() async throws {
        var port: UInt16 = 0
        let attempt = OpenAISignIn()
        let valid = "/auth/callback?state=fixture&code=sample&client_id=client&scope=ignored"
        var requests: Task<Void, Error>?
        let callback = try await attempt.authorize { selected in
            port = selected
            return authorization(selected)
        } open: { _ in
            requests = Task {
                let post = try await request(port, valid, method: "POST")
                precondition(post == 400)
                for target in [
                    "/other?state=fixture&code=sample&client_id=client", valid + "&state=fixture",
                    valid + "&%63ode=other", valid + "&client_id=other", valid.replacing("fixture", with: "wrong")
                ] {
                    let status = try await request(port, target)
                    precondition(status == 400)
                }
                do {
                    _ = try await request(port, valid + "&padding=" + String(repeating: "a", count: 8192))
                    preconditionFailure("Accepted an oversized request")
                } catch is URLError {}

                let status = try await request(port, valid)
                precondition(status == 204)
            }
        }
        try await requests?.value
        let fields = try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(callback))
        precondition(fields == ["state": "fixture", "code": "sample", "clientId": "client"])
        try await verifyClosed(port)
    }

    static func deny() async throws {
        var port: UInt16 = 0
        var response: Task<Int?, Error>?
        do {
            _ = try await OpenAISignIn().authorize { selected in
                port = selected
                return authorization(selected)
            } open: { _ in
                response = Task {
                    try await request(port, "/auth/callback?state=fixture&error=access_denied&code=sample&client_id=client")
                }
            }
            preconditionFailure("Returned a code after access was denied")
        } catch OpenAIError.denied {}
        let status = try await response?.value
        precondition(status == 204)
        try await verifyClosed(port)
    }

    static func cancel(dismissBrowser: Bool) async throws {
        var port: UInt16 = 0
        let attempt = OpenAISignIn()
        let opened = AsyncStream<Void>.makeStream()
        let task = Task {
            defer { opened.continuation.finish() }
            return try await attempt.authorize { selected in
                port = selected
                return authorization(selected)
            } open: { _ in opened.continuation.finish() }
        }

        for await _ in opened.stream {}
        if dismissBrowser { attempt.cancel() } else { task.cancel() }

        do {
            _ = try await task.value
            preconditionFailure("Completed a cancelled sign-in")
        } catch is CancellationError {}
        try await verifyClosed(port)
    }

    static func verifyClosed(_ port: UInt16) async throws {
        try await Task.sleep(for: .milliseconds(50))
        do {
            _ = try await request(port, "/auth/callback")
            preconditionFailure("Listener remained active")
        } catch let error as URLError where error.code == .cannotConnectToHost {}
    }
}
