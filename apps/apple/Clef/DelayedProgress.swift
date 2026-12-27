import SwiftUI

struct DelayedProgress: View {
    let size: ControlSize
    let delay: Duration
    @State private var visible = false

    var body: some View {
        ProgressView()
            .controlSize(size)
            .padding(3)
            .background(Color(.systemBackground), in: Circle())
            .opacity(visible ? 1 : 0)
            .task {
                do { try await Task.sleep(for: delay) } catch { return }
                visible = true
            }
    }
}
