import AuthenticationServices
import SwiftUI

@MainActor
struct ConnectionSignIn {
    let server: Server
    let connection: Connection
    let browser: WebAuthenticationSession
    var agent: String? = nil

    func connect(_ offer: ConnectionOffer) async throws {
        let wantsAccount = offer.signIn == true
        let known = server.connections?.first { $0.url == offer.url }
        let added = if let known { known } else {
            try await send(.add(name: offer.name, url: offer.url.absoluteString, agent: agent, signIn: wantsAccount))
        }

        guard let added, added.canSignIn, !added.signedIn || added.status == .signIn,
              added.status == .signIn || wantsAccount else { return }
        try await signIn(added)
    }

    func signIn(_ service: AgentConnection) async throws {
        guard let started = try await send(.startSignIn(service.id, agent: agent)), let page = started.signInUrl else { return }
        guard page.scheme == "https" || ["127.0.0.1", "localhost"].contains(page.host()) else {
            throw ConnectionError.signInFailed
        }

        if started.signInReturns == false {
            try await approve(service.id, on: page)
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
        try await send(.finishSignIn(service.id, callback: callback, agent: agent))
    }

    private func approve(_ id: UUID, on page: URL) async throws {
        let showing = Task {
            _ = try? await browser.authenticate(using: page, callback: .customScheme("homeward"), additionalHeaderFields: [:])
        }
        let approval = Task {
            while !Task.isCancelled, await !isSignedIn(id) { try? await Task.sleep(for: .seconds(2)) }
            showing.cancel()
        }

        await withTaskCancellationHandler {
            await showing.value
        } onCancel: {
            showing.cancel()
            approval.cancel()
        }

        for _ in 0..<4 where !Task.isCancelled {
            if await isSignedIn(id) { break }
            try? await Task.sleep(for: .seconds(2))
        }
        approval.cancel()
        guard await isSignedIn(id) else { throw CancellationError() }
    }

    private func isSignedIn(_ id: UUID) async -> Bool {
        await server.refreshConnections()
        return server.connections?.first { $0.id == id }.map { $0.signedIn && $0.status == .ready } ?? false
    }

    @discardableResult
    private func send(_ change: ConnectionChange) async throws -> AgentConnection? {
        let result = try await ChatAPI.changeConnection(connection, change)
        await server.refreshConnections()
        return result
    }
}
