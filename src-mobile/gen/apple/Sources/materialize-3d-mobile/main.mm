#include "bindings/bindings.h"
#import <UIKit/UIKit.h>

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
