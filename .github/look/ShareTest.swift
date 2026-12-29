import XCTest

final class ShareTest: XCTestCase {
    private let settings = ProcessInfo.processInfo.environment

    @MainActor
    func testLook() throws {
        continueAfterFailure = true
        let app = XCUIApplication(bundleIdentifier: "app.clef.chat")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for (name, appearance) in [("light", XCUIDevice.Appearance.light), ("dark", .dark)] {
            XCUIDevice.shared.appearance = appearance
            app.launchArguments = ["-address", settings["ADDRESS"]!]
            app.launch()
            let quote = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Harbour: Do you mean'")).firstMatch
            XCTAssertTrue(quote.waitForExistence(timeout: 90))
            sleep(3)
            capture("1-chat-\(name)")
            print("QUOTE \(quote.frame)")
            let own = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'You: '")).firstMatch
            print("OWN \(own.exists ? own.frame : .zero)")
            let bubble = app.staticTexts.matching(NSPredicate(format: "value CONTAINS 'mixed up'")).firstMatch
            let start = bubble.exists ? bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)) : app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.62))
            quote.tap()
            usleep(500_000)
            capture("2-jump-\(name)")
            sleep(3)
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 160, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0)
            sleep(1)
            capture("3-reply-\(name)")
            app.terminate()
            app.launchArguments += ["-settings", "YES"]
            app.launch()
            let title = app.staticTexts["Reply notifications"]
            XCTAssertTrue(title.waitForExistence(timeout: 30))
            sleep(2)
            capture("4-settings-\(name)")
            if app.buttons["Turn On"].exists {
                app.buttons["Turn On"].tap()
                let allow = springboard.buttons["Allow"].firstMatch
                XCTAssertTrue(allow.waitForExistence(timeout: 20))
                allow.tap()
            }
            sleep(1)
            capture("5-setting-up-\(name)")
            let retry = app.buttons["Try Again"]
            print("FAILED SHOWN \(retry.waitForExistence(timeout: 60))")
            capture("6-failed-\(name)")
            if retry.exists {
                retry.tap()
                usleep(700_000)
                capture("7-retrying-\(name)")
                print("RETRY HIDDEN \(!retry.exists)")
                print("FAILED AGAIN \(retry.waitForExistence(timeout: 60))")
            }
            app.terminate()
        }
    }

    @MainActor
    private func capture(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: settings["SCREENSHOTS"]!).appending(component: "\(name).png"))
    }
}
