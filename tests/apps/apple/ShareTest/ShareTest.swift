import XCTest

final class ShareTest: XCTestCase {
    private let settings = ProcessInfo.processInfo.environment
    @MainActor private lazy var safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")

    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    func testSharingFromSafari() throws {
        let address = try XCTUnwrap(settings["ADDRESS"])
        let page = try XCTUnwrap(URL(string: address + "/walks"))
        let homeward = XCUIApplication(bundleIdentifier: "app.clef.chat")
        homeward.launch()
        connect(homeward, to: address)
        chat(homeward)

        openShareSheet(for: page)
        tap("Homeward", in: safari)
        find("Send to Agent", in: safari)
        capture("homeward")
        tap("Chief", in: safari)
        tap("Add a message", in: safari)
        safari.typeText("Plan this")
        capture("ready")
        tap("Send", in: safari)
        XCTAssertTrue(element("Send to Agent", in: safari).waitForNonExistence(timeout: 30))

        openShareSheet(for: page)
        capture("suggestions")
        let suggestion = safari.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Scout'")).firstMatch
        print("PROBE suggestion", suggestion.waitForExistence(timeout: 5))
    }

    @MainActor
    private func connect(_ homeward: XCUIApplication, to address: String) {
        tap("Server address", in: homeward)
        homeward.typeText(address)
        tap("Access token", in: homeward)
        homeward.typeText("fixture")
        tap("Connect", in: homeward)
        declinePasswordSaving(homeward)
        find("Ready when you are.", in: homeward)
    }

    @MainActor
    private func declinePasswordSaving(_ homeward: XCUIApplication) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let refusals = [homeward, springboard].map { $0.buttons["Not Now"] }
        for _ in 0..<15 {
            if let refusal = refusals.first(where: \.exists) { return refusal.tap() }
            Thread.sleep(forTimeInterval: 1)
        }
        print("PROBE password prompt not visible to the test")
        homeward.coordinate(withNormalizedOffset: CGVector(dx: 0.32, dy: 0.626)).tap()
    }

    @MainActor
    private func chat(_ homeward: XCUIApplication) {
        tap("Message", in: homeward)
        homeward.typeText("Hello")
        tap("Send", in: homeward)

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let refusal = springboard.alerts.buttons.firstMatch
        if refusal.waitForExistence(timeout: 10) { refusal.tap() }
        capture("chat")
    }

    @MainActor
    private func openShareSheet(for page: URL) {
        safari.open(page)
        tap("Page Menu", in: safari)
        tap("Share", in: safari)
    }

    @MainActor
    private func element(_ label: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    @MainActor @discardableResult
    private func find(_ label: String, in app: XCUIApplication) -> XCUIElement {
        let match = element(label, in: app)
        if !match.waitForExistence(timeout: 60) {
            capture("missing")
            XCTFail("\(label) did not appear in \(app.debugDescription)")
        }
        return match
    }

    @MainActor
    private func tap(_ label: String, in app: XCUIApplication) {
        find(label, in: app).tap()
    }

    @MainActor
    private func capture(_ name: String) {
        guard let folder = settings["SCREENSHOTS"] else { return }
        let picture = XCUIScreen.main.screenshot().pngRepresentation
        try? picture.write(to: URL(filePath: folder).appending(component: "\(name).png"))
    }
}
