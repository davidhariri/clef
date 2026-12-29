import CoreImage.CIFilterBuiltins
import SwiftUI

struct CodePicture: View {
    let code: ServerCode
    let label: String

    var body: some View {
        if let image {
            Image(decorative: image, scale: 1)
                .interpolation(.none)
                .resizable()
                .aspectRatio(1, contentMode: .fit)
                .padding(12)
                .background(.white, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.line) }
                .accessibilityElement()
                .accessibilityLabel(label)
                .privacySensitive()
        }
    }

    private var image: CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(code.link.absoluteString.utf8)
        return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
    }
}

@MainActor @Observable
final class CodeSource {
    private(set) var code: ServerCode?
    private(set) var expires: Date?
    private(set) var failure: String?

    func follow(_ server: Server?, connection: Connection, address: URL, invited: Person?) async {
        while !Task.isCancelled {
            do {
                let next = if let invited {
                    try await ChatAPI.invite(connection, id: invited.id)
                } else {
                    try await ChatAPI.deviceCode(connection, for: ChatAPI.people(connection).you)
                }
                code = ServerCode(server: address, code: next.code)
                expires = next.expires
                failure = nil
                try? await server?.refreshPeople()
                try await Task.sleep(for: .seconds(max(5, next.expires.timeIntervalSinceNow)))
            } catch {
                if !Task.isCancelled { failure = PeopleError.message(for: error) }
                return
            }
        }
    }

    var lastDay: String { expires?.formatted(.dateTime.month(.wide).day()) ?? "" }
}
