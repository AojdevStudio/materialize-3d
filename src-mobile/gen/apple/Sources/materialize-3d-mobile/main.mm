#include "bindings/bindings.h"
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// CSS colors the page. The keyboard, status bar and sheets inherit their style from its window.
@interface M3DAppearanceHandler : NSObject <WKScriptMessageHandler>
@end

@implementation M3DAppearanceHandler
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
	if (!message.frameInfo.mainFrame || ![message.body isKindOfClass:NSString.class]) return;
	UIWindow *window = message.webView.window;
	if ([message.body isEqual:@"dark"]) window.overrideUserInterfaceStyle = UIUserInterfaceStyleDark;
	else if ([message.body isEqual:@"light"]) window.overrideUserInterfaceStyle = UIUserInterfaceStyleLight;
	else if ([message.body isEqual:@"system"]) window.overrideUserInterfaceStyle = UIUserInterfaceStyleUnspecified;
	[window.rootViewController setNeedsStatusBarAppearanceUpdate];
}
@end

static void connectAppearance(UIView *view) {
	if ([view isKindOfClass:WKWebView.class]) {
		WKWebView *web = (WKWebView *)view;
		WKUserContentController *controller = web.configuration.userContentController;
		[controller removeScriptMessageHandlerForName:@"appearance"];
		[controller addScriptMessageHandler:[M3DAppearanceHandler new] name:@"appearance"];
		// The page can already be running when iOS reconnects a scene.
		[web evaluateJavaScript:@"window.dispatchEvent(new Event('appearance-ready'))" completionHandler:nil];
		return;
	}
	for (UIView *child in view.subviews) connectAppearance(child);
}

// Tao makes the app's window before iOS connects the scene the window goes in. Such a window keeps the portrait safe area
// after a turn, so on its side an iPhone's page runs under the cutout, and an iPhone Duo's under the clock. Setting the
// root view controller again as the scene connects makes the window follow the scene. Once the scene is active is too
// late: a launch on the side then keeps the wrong insets until the next turn. iOS posts this after Tao's scene delegate
// has put the window in the scene. Seen with tao 0.37.3 on iOS 27.2.
static void followTheScenesSafeArea(void) {
	[NSNotificationCenter.defaultCenter addObserverForName:UISceneWillConnectNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
		if (![note.object isKindOfClass:UIWindowScene.class]) return;
		for (UIWindow *window in ((UIWindowScene *)note.object).windows) {
			UIViewController *root = window.rootViewController;
			// Not a window of the system's, should the scene hold one already.
			if (root == nil || window.windowLevel != UIWindowLevelNormal) continue;
			window.rootViewController = nil;
			window.rootViewController = root;
			connectAppearance(root.view);
		}
	}];
}

int main(int argc, char * argv[]) {
	@autoreleasepool {
		followTheScenesSafeArea();
	}
	ffi::start_app();
	return 0;
}
