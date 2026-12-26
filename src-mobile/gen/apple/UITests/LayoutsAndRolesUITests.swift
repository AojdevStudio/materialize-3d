import XCTest

/// The simulator proof of the phone and tablet layouts: the model and its chat together, the
/// Lead and Helper choices in the design menu, and the model viewer. `scripts/mobile/layout-proof.sh` runs it on a fresh
/// simulator against `sidecar/test/fixtures/scripted-computer.ts`, whose one chat holds a saved handoff from lead
/// Astra to helper gpt-6.3-sol, with the chat's pairing code as the newest picture in Photos.
final class LayoutsAndRolesUITests: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }
    private var iPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// The answers before and after the lead and the helper change places. The chat shows them as they were written.
    private let saved = "gpt-6.3-sol drew it"
    private let next = "gpt-6.3-astra drew it"

    override func setUp() {
        continueAfterFailure = false
        // Tauri copies stderr into the system log, and this mode copies the log back to stderr: a loop that stalls the app.
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        XCUIDevice.shared.orientation = .portrait
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "\(iPad ? "iPad" : "iPhone") \(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// The first control on screen with this label, whichever role the web view gives it. The web view gives a picker,
    /// a button that opens a menu, no button role, so `other` counts too. Text never does.
    private func control(_ label: String, at index: Int = 0) -> XCUIElement {
        web.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", label, [
            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.tab.rawValue, XCUIElement.ElementType.menuItem.rawValue,
            XCUIElement.ElementType.disclosureTriangle.rawValue, XCUIElement.ElementType.radioButton.rawValue, XCUIElement.ElementType.popUpButton.rawValue, XCUIElement.ElementType.other.rawValue,
        ])).element(boundBy: index)
    }

    private func tap(_ label: String, at index: Int = 0) {
        let found = control(label, at: index)
        if !found.waitForExistence(timeout: 20) {
            // What the web view shows instead, to tell a renamed control from a missing one.
            let tree = XCTAttachment(string: web.debugDescription)
            tree.name = "web view when \(label) was missing"
            tree.lifetime = .keepAlways
            add(tree)
            XCTFail("no control \(label)")
        }
        found.tap()
    }

    /// Every line of text the chat shows, in order, read from one snapshot of the web view, so a redraw while it reads
    /// cannot pull an element out from under it. Empty when the snapshot could not be taken.
    private func lines() -> [String] {
        func texts(_ node: XCUIElementSnapshot) -> [String] {
            (node.elementType == .staticText ? [node.label] : []) + node.children.flatMap(texts)
        }
        return (try? web.snapshot()).map(texts) ?? []
    }

    private func checkHandoff(at index: Int, result: String, shot name: String) {
        tap("See the steps", at: index)
        XCTAssertTrue(web.staticTexts["Got help with a smaller job"].waitForExistence(timeout: 10))
        tap("Details")
        XCTAssertTrue(web.staticTexts[result].waitForExistence(timeout: 10))
        shot(name)
        tap("Return to chat")
    }

    private func pickNewestPicture() {
        // Unit 5 makes this a button over a hidden file input. Its label finds it whatever role the web view gives it.
        pickNewestPicture(from: web.buttons["Choose a picture of the code"])
    }

    /// Opens the photo picker from `opener` and picks the newest picture.
    private func pickNewestPicture(from opener: XCUIElement) {
        opener.tap()
        app.buttons["Photo Library"].tap()
        let photos = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(photos.firstMatch.waitForExistence(timeout: 20), "the photo picker shows the pictures")
        photos.firstMatch.tap()
        if app.buttons["Done"].waitForExistence(timeout: 3) { app.buttons["Done"].tap() }
    }

    private func openChat() {
        let chat = control("make the project")
        XCTAssertTrue(chat.waitForExistence(timeout: 30), "the paired computer lists its chat")
        chat.tap()
        XCTAssertTrue(web.staticTexts["parent saw: \(saved)"].waitForExistence(timeout: 30), "the chat opens")
    }

    /// Drags across the viewer, and fails unless the web view looks different after it, so a viewer that never drew or
    /// never turns cannot pass.
    private func orbit(from start: CGVector, to end: CGVector) {
        let before = web.screenshot().pngRepresentation
        web.coordinate(withNormalizedOffset: start).press(forDuration: 0.1, thenDragTo: web.coordinate(withNormalizedOffset: end))
        sleep(1)
        XCTAssertNotEqual(web.screenshot().pngRepresentation, before, "the drag turns the model")
    }

    private var viewer: XCUIElement { web.images["3D model cube-p2s-petg.3mf"] }

    /// Waits until the viewer drew the model, which only then shows as an image named for its file.
    private func modelDrawn() {
        XCTAssertTrue(viewer.waitForExistence(timeout: 30), "the viewer draws the model: \(lines())")
    }

    /// The mean difference per color channel between two screenshots of the same element, from 0 to 255.
    private func difference(_ one: XCUIScreenshot, _ other: XCUIScreenshot) throws -> Double {
        func pixels(_ shot: XCUIScreenshot) throws -> [UInt8] {
            let image = try XCTUnwrap(shot.image.cgImage)
            var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
            // The context draws into the bytes only while their pointer is valid, inside this closure.
            let drawn = bytes.withUnsafeMutableBytes { buffer in
                guard let context = CGContext(data: buffer.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                    bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
                else { return false }
                context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
                return true
            }
            XCTAssertTrue(drawn, "the screenshot draws into a bitmap")
            return bytes
        }
        let (a, b) = (try pixels(one), try pixels(other))
        XCTAssertEqual(a.count, b.count, "both screenshots have the viewer's size")
        let total = zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
        return Double(total) / Double(a.count)
    }

    /// Orbits, taps Reset view, and fails unless the viewer then looks far closer to its first angle than the orbit left
    /// it, so a Reset that does nothing cannot pass. Redrawing the same angle is not pixel for pixel, so this compares
    /// how far each view is from the first.
    private func orbitThenReset(from start: CGVector, to end: CGVector, orbited: String, reset: String) throws {
        let first = viewer.screenshot()
        orbit(from: start, to: end)
        let turned = try difference(first, viewer.screenshot())
        shot(orbited)
        tap("Reset view")
        sleep(3)
        let back = try difference(first, viewer.screenshot())
        let note = XCTAttachment(string: "\(reset): the orbit moved \(turned), and after Reset the view is \(back) from the first angle")
        note.lifetime = .keepAlways
        add(note)
        XCTAssertLessThan(back, turned / 4, "Reset view turns the model back to its first angle: the orbit moved \(turned), Reset left \(back)")
        shot(reset)
    }

    func testLayoutsRolesAndViewer() throws {
        app.launch()
        XCTAssertTrue(web.staticTexts["Pair with your computer"].waitForExistence(timeout: 60))
        pickNewestPicture()
        openChat()
        sleep(4)
        checkHandoff(at: 0, result: saved, shot: "01 saved steps")

        modelDrawn()
        shot("01 portrait, model above the chat")
        tap("View files")
        XCTAssertTrue(control("cube-p2s-petg.3mf").waitForExistence(timeout: 10))
        XCTAssertFalse(control("Mark as printed").exists)
        shot("01 files")
        tap("cube-p2s-petg.3mf")
        modelDrawn()
        tap("Share the model")
        XCTAssertTrue(control("Share a copy").waitForExistence(timeout: 30))
        XCTAssertTrue(control("Choose another file").exists)
        shot("02 share a copy")
        tap("Close")
        modelDrawn()
        XCTAssertFalse(control("See the steps").exists)
        shot("02 full screen")
        try orbitThenReset(from: CGVector(dx: 0.5, dy: 0.4), to: CGVector(dx: 0.15, dy: 0.35), orbited: "03 orbited", reset: "04 view reset")
        tap("Close")
        XCTAssertTrue(control("See the steps").waitForExistence(timeout: 10))
        if iPad {
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(3)
            shot("05 landscape, chat beside the model")
            tap("View model")
            try orbitThenReset(from: CGVector(dx: 0.75, dy: 0.5), to: CGVector(dx: 0.55, dy: 0.45), orbited: "05b landscape, orbited", reset: "05c landscape, view reset")
            tap("Close")
        }

        // The lead first, then the helper, for the next message.
        tap("Design menu")
        XCTAssertTrue(control("View files").waitForExistence(timeout: 10))
        XCTAssertTrue(control("Share the model").exists)
        tap("Who does the work")
        tap("Lead: Astra")
        tap("GPT 6.3 Sol")
        tap("Done")
        sleep(2)
        shot("06 lead changed")
        tap("Helper: GPT 6.3 Sol")
        XCTAssertTrue(control("GPT 6.3 Astra").waitForExistence(timeout: 10))
        shot("07 helper menu")
        tap("GPT 6.3 Astra")
        tap("Done")
        shot("08 helper changed")
        tap("Save")

        if !iPad {
            // The choice sheet must still open at the top with a photo in the draft on a sideways phone.
            pickNewestPicture(from: web.buttons["Add photo"])
            let removePicture = web.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Remove ")).firstMatch
            XCTAssertTrue(removePicture.waitForExistence(timeout: 20), "the draft holds the picture")
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(3)
            // On its left side the phone's camera cutout is on the left edge. The chat keeps clear of it. Only a phone
            // with a cutout has one: their screens are over twice as long as wide, and a home-button phone's are not.
            let reply = web.staticTexts["made"]
            XCTAssertTrue(reply.waitForExistence(timeout: 10), "the chat shows its first reply on a phone on its side")
            let screen = app.windows.firstMatch.frame.size
            if max(screen.width, screen.height) / min(screen.width, screen.height) > 2 {
                XCTAssertGreaterThan(reply.frame.minX, 44, "the reply starts clear of the camera cutout")
                XCTAssertGreaterThan(web.images.matching(NSPredicate(format: "label != %@", "3D model cube-p2s-petg.3mf")).firstMatch.frame.minX, 44, "the draft picture starts clear of the camera cutout")
            }
            tap("Design menu")
            tap("Who does the work")
            tap("Helper: GPT 6.3 Astra")
            let first = control("Opus 5.6")
            XCTAssertTrue(first.waitForExistence(timeout: 10), "the helper menu opens on a phone on its side")
            XCTAssertTrue(first.isHittable, "the menu's first choice can be reached on a phone on its side")
            shot("08b phone on its side with a draft picture, helper menu")
            tap("Back")
            tap("Close")
            XCUIDevice.shared.orientation = .portrait
            sleep(3)
            removePicture.tap()
            XCTAssertTrue(removePicture.waitForNonExistence(timeout: 10), "the picture leaves the draft")
        }

        let message = web.textViews.firstMatch
        message.tap()
        message.typeText("ask: Draw it as an HTML page.")
        tap("Send reply")
        sleep(8)
        // Opening the chat again reads it as the computer saved it.
        tap("Designs")
        openChat()
        XCTAssertTrue(control("See the steps", at: 1).waitForExistence(timeout: 30))
        XCTAssertEqual(lines().filter { $0.hasPrefix("parent saw: ") }, ["parent saw: \(saved)", "parent saw: \(next)"])
        checkHandoff(at: 1, result: next, shot: "09 new steps after changing roles")
        checkHandoff(at: 0, result: saved, shot: "10 saved steps after changing roles")
    }
}
