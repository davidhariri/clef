import Foundation

@main
struct MessageLinksProbe {
    static func links(_ source: String) -> MessageLinks? {
        MessageLinks(entry: "1", text: .reply(source))
    }

    static func main() {
        precondition(links("No links here.") == nil)
        precondition(links("[Unsafe](javascript:alert) and [file](file:///tmp/example)") == nil)

        let one = links("The [first boat is at 9:30](https://harbour.example/times/).")
        precondition(one?.count == "1 link")
        precondition(one?.pages.first?.title == "First boat is at 9:30")
        precondition(one?.pages.first?.address == "harbour.example/times")

        let many = links("""
        1. The [**last** boat](https://harbour.example/times?day=sunday)
        2. A [café](https://WWW.Lighthouse.example/) and [the café again](https://WWW.Lighthouse.example/)
        3. More on the [harbour](https://www.harbour.example/) or <https://walks.example/loop>
        """)
        precondition(many?.count == "4 links")
        precondition(many?.pages.map(\.title) == ["Last boat", "Café", "Harbour", "walks.example"])
        precondition(many?.pages[1].host == "www.lighthouse.example")
        precondition(many?.pages[1].address == "Lighthouse.example")
        precondition(many?.sites.map(\.site) == ["harbour.example", "lighthouse.example", "walks.example"])

        print("Message link checks passed")
    }
}
