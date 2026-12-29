import XCTest

final class ShareTest: XCTestCase {
    @MainActor
    func testPins() throws {
        let app = XCUIApplication(bundleIdentifier: "app.homeward.LookProbe")
        app.launch()
        let row = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Shopper'")).firstMatch.exists
            ? app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Shopper'")).firstMatch
            : app.buttons.containing(NSPredicate(format: "label CONTAINS 'Shopper'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        shot("phone-list", app)
        let start = row.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 100, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let pin = app.buttons["Pin"].firstMatch
        print("PINLOG swipe shows Pin", pin.waitForExistence(timeout: 5))
        shot("phone-swipe", app)
        if pin.exists { pin.tap() }
        print("PINLOG pin tried and refused", app.alerts.firstMatch.waitForExistence(timeout: 20))
        shot("phone-refused", app)
        app.alerts.buttons["OK"].firstMatch.tap()
        let labels = app.descendants(matching: .any)
        let chief = labels.matching(NSPredicate(format: "label BEGINSWITH 'Chief'")).firstMatch
        let research = labels.matching(NSPredicate(format: "label BEGINSWITH 'Research'")).firstMatch
        research.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).press(forDuration: 0.9, thenDragTo: chief.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.05)), withVelocity: .slow, thenHoldForDuration: 0.5)
        shot("phone-dragged", app)
        print("PINLOG drag tried a new order", app.alerts.firstMatch.waitForExistence(timeout: 20))
    }

    @MainActor
    func shot(_ name: String, _ app: XCUIApplication) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: ProcessInfo.processInfo.environment["SHOTS"]! + "/\(name).png"))
    }
}
