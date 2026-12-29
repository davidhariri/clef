#if os(iOS)
import CryptoKit
import DeviceCheck
import Foundation

actor PushRelay {
    static let shared = PushRelay()
    private let base = URL(string: "https://push-relay-production-23060c6a.up.railway.app/v1")!
    private let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
    private let service = DCAppAttestService.shared

    struct Handle: Codable {
        let handle: String
        let expiresAt: TimeInterval
    }

    private struct Cache: Codable {
        let digest: Data
        let value: Handle
    }

    private struct Identity: Codable {
        let keyId: String
        let attestation: Data
        let original: String
    }

    private struct Challenge: Decodable {
        let challenge: String
    }

    struct Failure: Error, CustomStringConvertible {
        let step: String
        let cause: any Error

        var description: String {
            let error = cause as NSError
            return "\(step), \(error.domain) \(error.code)"
        }
    }

    private struct IdentityRejected: Error {
        let failure: Failure
    }

    private struct Registration: Encodable {
        let deviceToken: String
        let challenge: String
        let keyId: String
        let original: String
        let attestation: Data
        let assertion: Data
    }

    func register(_ token: Data) async throws -> Handle {
        let digest = Data(SHA256.hash(data: token))
        if let cache = read(Cache.self, from: .pushHandle),
           cache.digest == digest, cache.value.expiresAt > Date.now.timeIntervalSince1970 + 86400 {
            return cache.value
        }

        guard service.isSupported else { throw ChatError.unavailable }
        let value: Handle
        do {
            value = try await handle(for: token)
        } catch let rejection as IdentityRejected {
            Log.notifications.notice("Replacing the push identity: \(rejection.failure.description, privacy: .public)")
            try KeychainItem.pushIdentity.write(Data())
            do {
                value = try await handle(for: token)
            } catch let rejection as IdentityRejected {
                throw rejection.failure
            }
        }

        try KeychainItem.pushHandle.write(JSONEncoder().encode(Cache(digest: digest, value: value)))
        return value
    }

    private func handle(for token: Data) async throws -> Handle {
        let challenge = try await attempt("challenge") {
            try await fetch(Challenge.self, URLRequest(url: base.appending(path: "challenge"))).challenge
        }
        let identity = try await identity(challenge)
        let deviceToken = token.map { String(format: "%02x", $0) }.joined()
        let hash = SHA256.hash(data: Data("\(challenge):\(deviceToken)".utf8))
        let assertion: Data
        do {
            assertion = try await service.generateAssertion(identity.keyId, clientDataHash: Data(hash))
        } catch {
            let failure = Failure(step: "assertion", cause: error)
            if (error as? DCError)?.code == .serverUnavailable { throw failure }
            throw IdentityRejected(failure: failure)
        }

        let input = Registration(deviceToken: deviceToken, challenge: challenge, keyId: identity.keyId,
                                 original: identity.original, attestation: identity.attestation, assertion: assertion)
        var request = URLRequest(url: base.appending(path: "handles"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(input)
        do {
            return try await fetch(Handle.self, request)
        } catch ChatError.unauthorized {
            throw IdentityRejected(failure: Failure(step: "registration", cause: ChatError.unauthorized))
        } catch {
            throw Failure(step: "registration", cause: error)
        }
    }

    private func attempt<Value: Sendable>(_ step: String, _ action: () async throws -> Value) async throws -> Value {
        do { return try await action() } catch { throw Failure(step: step, cause: error) }
    }

    private func identity(_ challenge: String) async throws -> Identity {
        if let saved = read(Identity.self, from: .pushIdentity) { return saved }

        let key = try await attempt("key") { try await service.generateKey() }
        let hash = SHA256.hash(data: Data(challenge.utf8))
        let attestation = try await attempt("attestation") { try await service.attestKey(key, clientDataHash: Data(hash)) }
        let value = Identity(keyId: key, attestation: attestation, original: challenge)
        try KeychainItem.pushIdentity.write(JSONEncoder().encode(value))
        return value
    }

    private func read<Value: Decodable>(_ type: Value.Type, from key: KeychainItem) -> Value? {
        guard let data = try? key.read()?.data else { return nil }

        return try? JSONDecoder().decode(type, from: data)
    }

    private func fetch<Value: Decodable>(_ type: Value.Type, _ request: URLRequest) async throws -> Value {
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 401 { throw ChatError.unauthorized }
        guard status == 200 else { throw ChatError.unavailable }

        return try JSONDecoder().decode(type, from: data)
    }
}
#endif
