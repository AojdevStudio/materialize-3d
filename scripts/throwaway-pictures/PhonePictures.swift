import XCTest

/// The simulator pictures of three phone app changes, driven by `scripts/throwaway-pictures/run.sh`, which picks the tests of one of
/// them. The tests run in the order of their names. Only the pairing carries over from one to the next, so a test that
/// fails does not take the others with it. The Mac is `scripts/throwaway-pictures/mac.ts`, with made-up designs.
final class PhonePictures: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }

    override func setUp() {
        continueAfterFailure = false
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        XCUIDevice.shared.orientation = .portrait
    }

    override func tearDown() {
        XCUIDevice.shared.orientation = .portrait
        guard (testRun?.failureCount ?? 0) > 0 else { return }
        shot("98 the screen when it failed")
        let seen = XCTAttachment(string: app.debugDescription)
        seen.name = "99 what was on the screen"
        seen.lifetime = .keepAlways
        add(seen)
    }

    // MARK: The Mac

    private func link(_ command: String) {
        let done = expectation(description: command)
        var request = URLRequest(url: URL(string: "http://127.0.0.1:47392/\(command)")!)
        request.timeoutInterval = 120
        URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error, "the Mac answers \(command)")
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, command)
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 130)
    }

    // MARK: The screen

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// iOS lists a button that opens a menu as something else than a button, so this looks by label alone.
    private func thing(_ label: String) -> XCUIElement {
        web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func starting(_ words: String) -> XCUIElement {
        web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
    }

    private func comesTrue(within timeout: TimeInterval, _ holds: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !holds() {
            if Date() > deadline { return false }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        return true
    }

    /// Taps, and taps again when nothing came of it. A slow Mac can move a button between finding it and tapping it.
    private func tap(_ button: XCUIElement, until what: String, within wait: TimeInterval = 20, _ holds: () -> Bool) {
        XCTAssertTrue(button.waitForExistence(timeout: 90), "\(button) is there to tap")
        for _ in 1...3 {
            if button.exists && button.isEnabled && button.isHittable { button.tap() }
            if comesTrue(within: wait, holds) { return }
        }
        XCTFail("\(what), after three taps")
    }

    /// How light the whole screen is, from 0 for black to 1 for white.
    private func lightness() -> Double {
        var gray: UInt8 = 0
        guard let screen = XCUIScreen.main.screenshot().image.cgImage,
              let dot = CGContext(data: &gray, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 1, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return .nan }
        dot.interpolationQuality = .high
        dot.draw(screen, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Double(gray) / 255
    }

    /// Chooses Light or Dark and looks at the screen itself. The choice is an invisible radio button over its row, which
    /// iOS may call "not hittable", so this taps the place of its words.
    private func pick(_ look: String) {
        XCTAssertTrue(thing(look).waitForExistence(timeout: 30), "\(look) is there to tap")
        for _ in 1...3 {
            thing(look).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if comesTrue(within: 10, { look == "Dark" ? lightness() < 0.35 : lightness() > 0.65 }) { return }
        }
        XCTFail("the screen is \(look), after three taps, and not \(lightness()) light")
    }

    private func modelIsDrawn() {
        let model = web.images.matching(NSPredicate(format: "label BEGINSWITH '3D model '")).firstMatch
        XCTAssertTrue(model.waitForExistence(timeout: 60), "the model is drawn")
        sleep(1)
    }

    private func pickNewest(_ button: String) {
        let photos = app.images.matching(identifier: "PXGGridLayout-Info")
        tap(web.buttons[button], until: "the app offers Photos") { app.buttons["Photo Library"].exists }
        tap(app.buttons["Photo Library"], until: "Photos shows the pictures") { photos.firstMatch.exists }
        // The picture added last can show a moment after the others.
        sleep(3)
        for _ in 1...3 where photos.firstMatch.exists {
            // The simulator's own pictures are from before 2020. When one of them comes first, the newest is last.
            let shown = photos.allElementsBoundByIndex
            let oldestFirst = shown.first?.label.range(of: "20[01][0-9]", options: .regularExpression) != nil
            // iOS 26 calls a picture in its own picker "not hittable", so this taps the picture's place on the screen.
            (oldestFirst ? shown.last : shown.first)?.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            // The iOS 27 picker marks the choice and waits for Done.
            if app.buttons["Done"].waitForExistence(timeout: 2) { app.buttons["Done"].tap() }
            if photos.firstMatch.waitForNonExistence(timeout: 5) { break }
        }
        XCTAssertFalse(photos.firstMatch.exists, "the picker took the picture and closed")
    }

    /// Photos can show an older picture first for a moment, so this gets a new code and tries again.
    private func pair() {
        app.launch()
        for _ in 1...3 {
            link("new-code")
            tap(web.buttons["Pair your Mac"], until: "the pairing screen opens") { web.buttons["Choose code from Photos"].exists }
            pickNewest("Choose code from Photos")
            if web.buttons["Settings"].waitForExistence(timeout: 40) { return }
            app.terminate()
            app.launch()
        }
        XCTFail("paired")
    }

    private func open(_ tab: String) {
        app.launch()
        tap(web.buttons[tab], until: "\(tab) opens") { web.staticTexts[tab].exists }
    }

    private func openPage(_ row: String, _ picture: String) {
        tap(web.buttons[row], until: "\(row) opens") { web.buttons["Back"].exists }
        sleep(1)
        shot(picture)
    }

    private func back(to row: String) {
        tap(web.buttons["Back"], until: "back on \(row)") { web.buttons[row].exists }
    }

    // MARK: Settings

    func testSettings1BeforePairing() {
        app.launch()
        let start = web.buttons["Pair your Mac"]
        XCTAssertTrue(start.waitForExistence(timeout: 120))
        sleep(3)
        shot("01 the first screen")
        let upright = start.frame.height
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(comesTrue(within: 20) { app.frame.width > app.frame.height }, "the device turned")
        sleep(2)
        shot("02 the first screen, turned")
        XCTAssertLessThan(start.frame.height, upright * 1.5, "the buttons keep their height when the device turns")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(comesTrue(within: 20) { app.frame.height > app.frame.width }, "the device turned back")
        openPage("Help and privacy", "03 help before pairing")
    }

    func testSettings2Pair() { pair() }

    private func choose(_ look: String) {
        open("Settings")
        tap(web.buttons["Appearance"], until: "Appearance opens") { web.buttons["Back"].exists }
        pick(look)
        shot("11 appearance, \(look)")
        back(to: "Appearance")
        shot("12 settings, \(look)")
    }

    private func pages(_ look: String) {
        openPage("Paired Mac", "13 paired Mac, \(look)")
        tap(web.buttons["Forget this Mac"], until: "the question shows") { web.buttons["Keep pairing"].exists }
        sleep(1)
        shot("14 forget asks first, \(look)")
        tap(web.buttons["Keep pairing"], until: "nothing was forgotten") { starting("Leave Materialize 3D open").exists }
        back(to: "Privacy")
        openPage("Privacy", "15 privacy, \(look)")
        back(to: "Help")
        openPage("Help", "16 help, \(look)")
        back(to: "About Materialize 3D")
        openPage("About Materialize 3D", "17 about, \(look)")
    }

    func testSettings3Light() {
        choose("Light")
        pages("Light")
    }

    func testSettings4Dark() {
        choose("Dark")
        pages("Dark")
    }

    func testSettings5MacAway() {
        open("Settings")
        tap(web.buttons["Paired Mac"], until: "Paired Mac opens") { web.buttons["Back"].exists }
        XCTAssertTrue(web.staticTexts["Connected"].waitForExistence(timeout: 60), "the Mac answers")
        shot("20 the Mac answers")
        link("down")
        tap(web.buttons["Check connection"], until: "the check ends") { starting("Your Mac did not answer").exists }
        shot("21 the Mac is away, and the check says so")
        link("up")
        XCTAssertTrue(comesTrue(within: 90) { web.staticTexts["Connected"].exists }, "connected again")
        XCTAssertFalse(web.buttons["Check connection"].exists, "nothing to check with the link up")
    }

    func testSettings6Forget() {
        open("Settings")
        openPage("Paired Mac", "30 before Forget")
        tap(web.buttons["Forget this Mac"], until: "the question shows") { web.buttons["Keep pairing"].exists }
        tap(web.buttons["Forget this Mac"], until: "the Mac is forgotten") { web.buttons["Pair your Mac"].exists }
        shot("31 after Forget")
    }

    // MARK: The small gaps

    /// The message box is not there while the app asks whether a reply arrived.
    private func openDesign(_ title: String) {
        open("Designs")
        tap(web.buttons[title], until: "\(title) opens") { web.textViews.firstMatch.exists || web.staticTexts["Did your reply arrive?"].exists }
        XCTAssertTrue(comesTrue(within: 60) { !starting("Connecting").exists && !starting("Computer not reachable").exists })
    }

    func testGaps1Pair() { pair() }

    func testGaps2FilesInTheMenuBeforeThereAreAny() {
        openDesign("Desk cable clip")
        tap(thing("Design menu"), until: "the menu opens") { thing("View files").exists }
        sleep(1)
        shot("40 the menu before there is a file")
        tap(thing("View files"), until: "the list opens") { web.buttons["Back"].exists }
        sleep(1)
        shot("41 the empty list")
    }

    func testGaps3AFileThatIsGone() {
        openDesign("Pencil cup")
        tap(thing("View files"), until: "the files show") { web.buttons["lid.stl"].exists }
        tap(web.buttons["lid.stl"], until: "the lid shows") { web.images["3D model lid.stl"].exists }
        sleep(2)
        shot("42 the picked file")
        link("down")
        link("remove-lid")
        sleep(3)
        link("up")
        XCTAssertTrue(starting("lid.stl is no longer on your Mac").waitForExistence(timeout: 90), "the app says that the file is gone")
        shot("43 the file is gone, and the app says so")
    }

    func testGaps4OneCopyOfAReplyAfterARestart() {
        let words = "Make the clip 2 mm thicker"
        openDesign("Desk cable clip")
        // The chat is read, so the app knows after which entry the reply comes.
        XCTAssertTrue(web.staticTexts["answered by faux-a"].waitForExistence(timeout: 60), "the chat shows")
        web.textViews.firstMatch.tap()
        web.textViews.firstMatch.typeText(words)
        link("drop-next-send")
        tap(web.buttons["Send reply"], until: "the answer is lost") { web.staticTexts["Did your reply arrive?"].exists }
        app.terminate()
        link("hold-next-settle")
        link("up")
        openDesign("Desk cable clip")
        let copies = { self.web.staticTexts.matching(NSPredicate(format: "label == %@", words)).count }
        XCTAssertTrue(comesTrue(within: 20) { copies() > 0 && web.staticTexts["answered by faux-a"].exists }, "the chat shows")
        sleep(1)
        shot("44 one copy while the app still checks")
        XCTAssertTrue(web.staticTexts["Did your reply arrive?"].exists, "the check has not ended")
        XCTAssertEqual(copies(), 1, "the reply shows once")
    }

    // MARK: The demo

    private func startDemo() {
        app.launch()
        tap(web.buttons["Try a demo"], until: "the demo opens") { web.buttons["Twist planter"].exists }
    }

    private func openSample(_ title: String) {
        tap(web.buttons[title], until: "\(title) opens") { web.textViews.firstMatch.exists }
        sleep(3)
    }

    private func leaveSample() {
        tap(web.buttons["Designs"].firstMatch, until: "back on the list") { web.buttons["Ripple bowl"].exists }
    }

    func testDemo1Lists() {
        startDemo()
        sleep(2)
        shot("50 the sample designs")
        tap(web.buttons["Library"], until: "the Library opens") { web.staticTexts["Library"].exists }
        sleep(2)
        shot("51 the sample models")
    }

    func testDemo2AModel() {
        startDemo()
        openSample("Twist planter")
        modelIsDrawn()
        shot("52 a sample design")
        tap(thing("View model"), until: "the model opens") { web.buttons["Close"].exists }
        modelIsDrawn()
        shot("53 the model on the whole screen")
    }

    func testDemo3AReply() {
        startDemo()
        openSample("Bud vase")
        shot("54 a design that is working")
        leaveSample()
        openSample("Ripple bowl")
        web.textViews.firstMatch.tap()
        web.textViews.firstMatch.typeText("Make the bowl deeper")
        tap(web.buttons["Send reply"], until: "the demo answers") { starting("This is a demo, so no agent ran").exists }
        sleep(2)
        shot("55 a reply in the demo")
    }

    func testDemo4Settings() {
        startDemo()
        tap(web.buttons["Settings"], until: "Settings opens") { web.buttons["Demo guide"].exists }
        shot("56 settings in the demo")
        openPage("Demo guide", "57 the demo guide")
        back(to: "Privacy")
        openPage("Privacy", "58 privacy in the demo")
        back(to: "Appearance")
        openPage("Appearance", "59 appearance in the demo")
        pick("Dark")
        back(to: "Demo guide")
        shot("60 settings in the demo, Dark")
        tap(web.buttons["Designs"].firstMatch, until: "the list shows") { web.buttons["Twist planter"].exists }
        sleep(1)
        shot("61 the sample designs, Dark")
        openSample("Twist planter")
        modelIsDrawn()
        shot("62 a sample design, Dark")
        tap(web.buttons["Leave demo"], until: "the first screen is back") { web.buttons["Pair your Mac"].exists }
        shot("63 after the demo")
    }
}
