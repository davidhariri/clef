import XCTest

final class ShareTest: XCTestCase {
    private let settings = ProcessInfo.processInfo.environment

    @MainActor
    func testLook() throws {
        continueAfterFailure = true
        let app = XCUIApplication(bundleIdentifier: "app.clef.chat")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let name = settings["LOOK"]!
        app.launchArguments = ["-address", settings["ADDRESS"]!]
        app.launch()
        let quote = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Harbour: Do you mean'")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 90))
        sleep(2)
        capture("1-chat-\(name)")
        app.buttons["Back"].firstMatch.tap()
        let gear = app.buttons["Settings"].firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 15))
        gear.tap()
        sleep(3)
        capture("4-settings-\(name)")
        if app.buttons["Turn On"].exists {
            app.buttons["Turn On"].tap()
            let allow = springboard.buttons["Allow"].firstMatch
            print("ASKED \(allow.waitForExistence(timeout: 20))")
            if allow.exists { allow.tap() }
            usleep(800_000)
        }
        capture("5-setting-up-\(name)")
        let retry = app.buttons["Try Again"]
        print("FAILED SHOWN \(retry.waitForExistence(timeout: 40))")
        capture("6-failed-\(name)")
        if retry.exists {
            retry.tap()
            usleep(700_000)
            capture("7-retrying-\(name)")
            print("RETRY HIDDEN \(!retry.exists)")
            print("FAILED AGAIN \(retry.waitForExistence(timeout: 40))")
        } else { print("TREE \(app.debugDescription)") }
    }

    @MainActor
    private func capture(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: settings["SCREENSHOTS"]!).appending(component: "\(name).png"))
    }
}
