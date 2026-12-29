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
        type("Plan this", into: "Add a message", in: safari)
        capture("ready")
        tap("Send", in: safari)
        XCTAssertTrue(element("Send to Agent", in: safari).waitForNonExistence(timeout: 30))

        openShareSheet(for: page)
        capture("suggestions")
        let suggestion = safari.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Scout'")).firstMatch
        print("PROBE suggestion", suggestion.waitForExistence(timeout: 5))

        for round in 1...6 {
            homeward.activate()
            find("Message", in: homeward)
            Thread.sleep(forTimeInterval: 5)
            openShareSheet(for: page)
            tap("Homeward", in: safari)
            tap("Send", in: safari)
            _ = element("Send to Agent", in: safari).waitForNonExistence(timeout: 30)
            Thread.sleep(forTimeInterval: 10)
            print("PROBE round", round, homeward.state.rawValue)
        }
    }

    @MainActor
    private func connect(_ homeward: XCUIApplication, to address: String) {
        type(address, into: "Server address", in: homeward)
        type("fixture", into: "Access token", in: homeward)
        tap("Connect", in: homeward)
        find("Ready when you are.", in: homeward)
        let refusal = homeward.buttons["Not Now"]
        if refusal.waitForExistence(timeout: 60) {
            refusal.tap()
            _ = refusal.waitForNonExistence(timeout: 30)
        }
    }

    @MainActor
    private func chat(_ homeward: XCUIApplication) {
        type("Hello", into: "Message", in: homeward)
        tap("Send", in: homeward)

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let refusal = springboard.alerts.buttons.firstMatch
        if refusal.waitForExistence(timeout: 10) { refusal.tap() }
        capture("chat")
    }

    @MainActor
    private func openShareSheet(for page: URL) {
        safari.open(page)
        find("Harbour walks", in: safari)
        _ = safari.buttons["StopButton"].waitForNonExistence(timeout: 60)
        tap("Page Menu", in: safari)
        tap("Share", in: safari)
    }

    @MainActor
    private func element(_ label: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@ OR placeholderValue == %@", label, label, label)).firstMatch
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
    private func type(_ text: String, into label: String, in app: XCUIApplication) {
        tap(label, in: app)
        if !app.keyboards.firstMatch.waitForExistence(timeout: 10) { tap(label, in: app) }
        app.typeText(text)
    }

    @MainActor
    private func capture(_ name: String) {
        guard let folder = settings["SCREENSHOTS"] else { return }
        let picture = XCUIScreen.main.screenshot().pngRepresentation
        try? picture.write(to: URL(filePath: folder).appending(component: "\(name).png"))
    }
}
