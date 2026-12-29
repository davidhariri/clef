import XCTest

final class ShareTest: XCTestCase {
    private let settings = ProcessInfo.processInfo.environment
    private let titles = ["Location", "Calendar", "Reminders", "Health"]

    @MainActor
    func testAppleData() throws {
        continueAfterFailure = true
        let app = XCUIApplication(bundleIdentifier: "app.clef.chat")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        app.launchArguments = ["-address", settings["ADDRESS"]!, "-seed", "YES"]
        app.launch()
        health(app, "0-seed-health")
        let seeded = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Seed '")).firstMatch
        _ = app.staticTexts["Seed done"].waitForExistence(timeout: 30)
        print("SEEDED \(seeded.exists ? seeded.label : "none")")
        app.terminate()
        app.launchArguments = ["-address", settings["ADDRESS"]!]
        app.launch()
        let link = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Apple data'")).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 90))
        capture("1-agent-settings")
        link.tap()
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 30))
        capture("2-off")
        for toggle in app.switches.allElementsBoundByIndex { print("SYSTEM switch \(toggle.label)|\(toggle.identifier)") }
        for (index, title) in titles.enumerated() {
            row(title, app).switches.firstMatch.tap()
            let allow = app.alerts.buttons["Allow"]
            XCTAssertTrue(allow.waitForExistence(timeout: 15), title)
            capture("3-ask-\(index)")
            allow.tap()
            if title == "Health" { health(app, "4-system-health") } else {
                let system = springboard.alerts.firstMatch
                XCTAssertTrue(system.waitForExistence(timeout: 20), title)
                capture("4-system-\(index)")
                let accept = system.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Allow Full' OR label == 'Allow While Using App' OR label == 'Allow'")).firstMatch
                if accept.exists { accept.tap() } else { print("SYSTEM \(system.debugDescription)") }
            }
            sleep(3)
        }
        capture("5-on")
        sleep(75)
        app.terminate()
        app.launchArguments = ["-address", settings["ADDRESS"]!, "-direct", "YES", "-AppleInterfaceStyle", "Dark"]
        XCUIDevice.shared.appearance = .dark
        app.launch()
        _ = row("Calendar", app).waitForExistence(timeout: 60)
        sleep(2)
        capture("8-dark")
        row("Calendar", app).switches.firstMatch.tap()
        sleep(8)
        capture("9-calendar-off")
    }

    @MainActor
    private func row(_ title: String, _ app: XCUIApplication) -> XCUIElement {
        app.cells.containing(.staticText, identifier: title).firstMatch
    }

    @MainActor
    private func health(_ app: XCUIApplication, _ name: String) {
        let remote = XCUIApplication(bundleIdentifier: "com.apple.HealthPrivacyService")
        for holder in (0..<12).flatMap({ _ in [app, remote] }) {
            let all = holder.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Select All' OR label BEGINSWITH 'Turn On All'")).firstMatch
            guard all.waitForExistence(timeout: 8) else { continue }
            all.tap(); sleep(1); capture(name)
            for _ in 0..<4 {
                let button = holder.buttons.matching(NSPredicate(format: "label IN {'Allow', 'Share', 'Continue', 'Done', 'Next'}")).firstMatch
                if button.exists, button.isHittable { button.tap(); break }
                holder.swipeUp()
            }
            let everything = holder.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'All Recorded Data'")).firstMatch
            if everything.waitForExistence(timeout: 5) { everything.tap(); sleep(1); holder.buttons["Allow"].firstMatch.tap() }
            let ok = holder.buttons["OK"].firstMatch
            if ok.waitForExistence(timeout: 5) { ok.tap() }
            sleep(3); capture(name + "-after")
            if all.exists || holder.navigationBars["Health Access"].exists { print("HEALTH \(holder.debugDescription)") }
            return
        }
        capture(name)
        print("HEALTH \(app.debugDescription)")
    }

    @MainActor
    private func capture(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: settings["SCREENSHOTS"]!).appending(component: "\(name).png"))
    }
}
