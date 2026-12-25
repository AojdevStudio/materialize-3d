import XCTest

/// The simulator proof of the mobile shell: pair from a picture of the computer's code, open a chat's model files, and
/// relaunch without pairing again. `scripts/mobile/sim-proof.sh` runs it on a fresh simulator against a computer whose
/// service is reachable, with a picture of that computer's pairing code as the newest picture in Photos.
final class PairAndViewUITests: XCTestCase {
    private let app = XCUIApplication()
    private let environment = ProcessInfo.processInfo.environment
    private var web: XCUIElement { app.webViews.firstMatch }

    override func setUp() {
        continueAfterFailure = false
        // Tauri copies stderr into the system log, and this mode copies the log back to stderr: a loop that stalls the app.
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func note(_ name: String, _ text: String) {
        let attachment = XCTAttachment(string: text)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// A setting from the proof script, which passes an unset one as empty.
    private func setting(_ name: String) -> String? {
        environment[name].flatMap { $0.isEmpty ? nil : $0 }
    }

    private func text(_ label: String) -> XCUIElement { web.staticTexts[label] }

    /// The last line of text on screen, where the window shows an error.
    private func lastLine() -> String {
        web.staticTexts.allElementsBoundByIndex.last?.label ?? ""
    }

    /// Opens the photo picker from the pairing screen and picks the newest picture.
    private func pickNewestPicture() {
        web.buttons["Choose code from Photos"].tap()
        app.buttons["Photo Library"].tap()
        let photos = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(photos.firstMatch.waitForExistence(timeout: 20), "the photo picker shows the pictures")
        photos.firstMatch.tap()
        // The iOS 27 picker marks the choice and waits for Done.
        if app.buttons["Done"].waitForExistence(timeout: 3) { app.buttons["Done"].tap() }
    }

    func testPairFromAPictureOpenTheModelsAndRelaunch() throws {
        // The computer, one of its chats with model files, and a line of that chat, as the proof script passes them.
        let computer = try XCTUnwrap(setting("M3D_COMPUTER"), "set M3D_COMPUTER")
        let chat = try XCTUnwrap(setting("M3D_CHAT"), "set M3D_CHAT")
        let line = try XCTUnwrap(setting("M3D_LINE"), "set M3D_LINE")
        let expected = try XCTUnwrap(setting("M3D_MODELS"), "set M3D_MODELS").split(separator: ";").map(String.init)
        XCTAssertFalse(expected.isEmpty, "M3D_MODELS names no model file")

        app.launch()
        XCTAssertTrue(web.buttons["Pair your Mac"].waitForExistence(timeout: 60))
        XCTAssertTrue(web.images["3D model bracket.stl"].waitForExistence(timeout: 20))
        shot("01 welcome")
        web.buttons["Try a demo"].tap()
        XCTAssertTrue(web.buttons["Twist planter"].firstMatch.waitForExistence(timeout: 10))
        shot("01 sample designs")
        web.buttons["Twist planter"].firstMatch.tap()
        XCTAssertTrue(web.images["3D model planter.3mf"].waitForExistence(timeout: 20))
        web.buttons["View model"].tap()
        XCTAssertTrue(web.buttons["Both parts"].waitForExistence(timeout: 10))
        web.buttons["Saucer"].tap()
        XCTAssertTrue(text("Saucer: 120 wide × 120 deep × 14 high, in mm").waitForExistence(timeout: 10))
        XCTAssertFalse(web.buttons["Share the model"].exists)
        shot("01 sample saucer")
        web.buttons["Ask for a change"].tap()
        let reply = web.textViews.firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 10))
        reply.typeText("Make it thicker")
        web.buttons["Send reply"].tap()
        XCTAssertTrue(text("This is a demo, so no agent ran. The sample model and files are unchanged.").waitForExistence(timeout: 10))
        shot("01 sample reply")
        web.buttons["Leave demo"].tap()
        XCTAssertTrue(web.buttons["Pair your Mac"].waitForExistence(timeout: 10))
        web.buttons["Help and privacy"].tap()
        web.buttons["Privacy"].tap()
        XCTAssertTrue(web.buttons["Read privacy policy"].waitForExistence(timeout: 10))
        shot("01 before pairing, privacy")
        web.buttons["Back"].tap()
        XCTAssertTrue(web.buttons["Get pairing help"].waitForExistence(timeout: 10))
        web.buttons["Back"].tap()
        web.buttons["Pair your Mac"].tap()
        web.buttons["Get help finding the code"].tap()
        XCTAssertTrue(web.buttons["Return to pairing"].waitForExistence(timeout: 10))
        shot("01 pairing help")
        web.buttons["Return to pairing"].tap()
        shot("01 pairing screen")

        // The simulator has no camera, so the native scanner can only say so.
        web.buttons["Scan pairing code"].tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if springboard.alerts.firstMatch.waitForExistence(timeout: 5) {
            note("camera alert", springboard.alerts.firstMatch.label)
            springboard.alerts.buttons.element(boundBy: 1).tap()
        }
        XCTAssertTrue(text("No camera available").waitForExistence(timeout: 10), lastLine())
        shot("02 camera scan on a simulator")
        note("camera scan result", lastLine())

        pickNewestPicture()
        XCTAssertTrue(web.buttons[chat].waitForExistence(timeout: 30), "paired with \(computer): \(lastLine())")
        XCTAssertTrue(text("Designs").exists)
        shot("03 paired, Designs")

        web.buttons["Settings"].tap()
        XCTAssertTrue(web.buttons["Paired Mac"].waitForExistence(timeout: 10))
        web.buttons["Paired Mac"].tap()
        XCTAssertTrue(text(computer).waitForExistence(timeout: 10))
        shot("03 paired Mac")
        web.buttons["Forget this Mac"].tap()
        XCTAssertTrue(web.buttons["Keep pairing"].waitForExistence(timeout: 10))
        shot("03 confirm Forget")
        web.buttons["Keep pairing"].tap()
        XCTAssertTrue(text(computer).waitForExistence(timeout: 10))
        web.buttons["Designs"].tap()
        XCTAssertTrue(web.buttons[chat].waitForExistence(timeout: 10))
        web.buttons[chat].tap()
        XCTAssertTrue(text(line).waitForExistence(timeout: 30), "the chat shows its transcript")
        for (index, name) in expected.enumerated() {
            if index > 0 { web.buttons["Close"].tap() }
            XCTAssertTrue(web.buttons["View files"].waitForExistence(timeout: 30))
            web.buttons["View files"].tap()
            XCTAssertTrue(web.buttons["Back"].waitForExistence(timeout: 10))
            let file = name.split(separator: "/").last.map(String.init) ?? name
            // Only names shared by two files include their folders.
            let model = web.buttons[name].exists ? web.buttons[name] : web.buttons[file]
            XCTAssertTrue(model.waitForExistence(timeout: 10), "the chat lists \(name)")
            model.tap()
            let load = web.buttons["Load the model"]
            if load.waitForExistence(timeout: 2) { load.tap() }
            XCTAssertTrue(web.images["3D model \(file)"].waitForExistence(timeout: 90), "\(name) draws: \(lastLine())")
            shot("04 model \(name)")
        }
        let view = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        view.press(forDuration: 0.1, thenDragTo: web.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.25)))
        sleep(1)
        shot("05 orbited")

        app.terminate()
        app.launch()
        XCTAssertTrue(web.buttons[chat].waitForExistence(timeout: 60), "a relaunch opens on the paired computer's chats")
        XCTAssertFalse(web.buttons["Pair your Mac"].exists)
        shot("06 relaunched, still paired")
    }

    /// Runs after the proof script resets the simulator's Keychain: the pairing lived there, so it is gone.
    func testAKeychainResetForgetsThePairing() throws {
        app.launch()
        XCTAssertTrue(web.buttons["Pair your Mac"].waitForExistence(timeout: 60))
        shot("07 after a Keychain reset, pair again")
    }
}
