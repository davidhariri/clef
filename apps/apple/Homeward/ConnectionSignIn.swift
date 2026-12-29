import AuthenticationServices
import SwiftUI

@MainActor
struct ConnectionSignIn {
    let server: Server
    let connection: Connection
    let browser: WebAuthenticationSession
    let agent: String?
    var continues = false

    func connect(_ offer: ConnectionOffer) async throws {
        let wantsAccount = offer.signIn == true
        let known = server.connection(at: offer.url, for: agent)
        let added = if let known { known } else {
            try await send(.add(name: offer.name, url: offer.url.absoluteString, owner: agent, agent: continuing, signIn: wantsAccount),
                           to: offer.url)
        }

        guard let added, added.canSignIn, !added.signedIn || added.status == .signIn,
              added.status == .signIn || wantsAccount else { return }
        try await signIn(added)
    }

    func signIn(_ service: AgentConnection) async throws {
        guard let started = try await send(.startSignIn(service.id, agent: continuing), to: service.url), let page = started.signInUrl else { return }
        guard page.scheme == "https" || ["127.0.0.1", "localhost"].contains(page.host()) else {
            throw ConnectionError.signInFailed
        }

        if started.signInReturns == false {
            try await approve(service, on: page)
            return
        }

        let callback: URL
        do {
            callback = try await browser.authenticate(using: page, callback: .customScheme("homeward"), additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            throw CancellationError()
        } catch {
            throw ConnectionError.signInFailed
        }
        try await send(.finishSignIn(service.id, callback: callback, agent: continuing), to: service.url)
    }

    private func approve(_ service: AgentConnection, on page: URL) async throws {
        let showing = Task {
            _ = try? await browser.authenticate(using: page, callback: .customScheme("homeward"), additionalHeaderFields: [:])
        }
        let approval = Task {
            while !Task.isCancelled, await !isSignedIn(service) { try? await Task.sleep(for: .seconds(2)) }
            showing.cancel()
        }

        await withTaskCancellationHandler {
            await showing.value
        } onCancel: {
            showing.cancel()
            approval.cancel()
        }

        for _ in 0..<4 where !Task.isCancelled {
            if await isSignedIn(service) { break }
            try? await Task.sleep(for: .seconds(2))
        }
        approval.cancel()
        guard await isSignedIn(service) else { throw CancellationError() }
    }

    private var continuing: String? { continues ? agent : nil }

    private func isSignedIn(_ service: AgentConnection) async -> Bool {
        await server.refreshConnection(at: service.url, for: agent)
        return server.connection(at: service.url, for: agent).map { $0.signedIn && $0.status == .ready } ?? false
    }

    @discardableResult
    private func send(_ change: ConnectionChange, to url: URL) async throws -> AgentConnection? {
        let result = try await ChatAPI.changeConnection(connection, change)
        await server.refreshConnection(at: url, for: agent)
        return result
    }
}
