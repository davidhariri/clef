import Foundation

@main
struct ChatAPIProbe {
    static func snapshot(_ status: String, remaining: Int? = nil) throws -> Snapshot {
        var fields: [String: Any] = ["id": "1", "messages": [], "status": status]
        if let remaining { fields["helpers"] = ["remaining": remaining, "total": remaining] }

        let data = try JSONSerialization.data(withJSONObject: fields)
        return try JSONDecoder().decode(Snapshot.self, from: data)
    }

    static func main() throws {
        let idle = try snapshot("idle")
        let one = try snapshot("idle", remaining: 1)
        let four = try snapshot("idle", remaining: 4)
        let replying = try snapshot("responding", remaining: 1)

        precondition(idle.helpers == nil && idle != one)
        precondition(one.status == "idle" && one.helpers?.status == "1 helper working")
        precondition(four != one && four.helpers?.status == "4 helpers working")
        precondition(replying.status == "responding" && replying.helpers == one.helpers)

        for remaining in [-1, 0] {
            let invalid = try snapshot("idle", remaining: remaining)
            precondition(invalid.helpers?.status == nil)
        }

        print("Chat snapshot checks passed")
    }
}
