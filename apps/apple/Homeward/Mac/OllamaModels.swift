#if os(macOS)
import Foundation

enum OllamaModels {
    static func installed() async -> [String]? {
        struct List: Decodable {
            struct Model: Decodable {
                let name: String
                let capabilities: [String]?
            }

            let models: [Model]
        }

        guard let url = URL(string: "http://127.0.0.1:11434/api/tags"),
              let (data, _) = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 2)),
              let list = try? JSONDecoder().decode(List.self, from: data) else { return nil }

        return list.models.filter { $0.capabilities?.contains("tools") != false }.map(\.name)
    }
}
#endif
