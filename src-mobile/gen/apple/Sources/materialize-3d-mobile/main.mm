#include "bindings/bindings.h"
#import <UIKit/UIKit.h>

// Tao makes the app's window before iOS connects the scene the window goes in. Such a window keeps the portrait safe area
// after a turn, so on its side an iPhone's page runs under the cutout, and an iPhone Duo's under the clock. Setting the
// root view controller again once the scene is active makes the window follow the scene. Seen with tao 0.37.3 on iOS 27.2.
static void keepSafeAreaRight(void) {
	NSHashTable<UIScene *> *done = [NSHashTable weakObjectsHashTable];
	[NSNotificationCenter.defaultCenter addObserverForName:UISceneDidActivateNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
		UIScene *scene = note.object;
		if (![scene isKindOfClass:UIWindowScene.class] || [done containsObject:scene]) return;
		// The key window is the app's own. The scene also holds windows of the system's.
		UIWindow *window = ((UIWindowScene *)scene).keyWindow;
		UIViewController *root = window.rootViewController;
		if (root == nil) return;
		[done addObject:scene];
		window.rootViewController = nil;
		window.rootViewController = root;
	}];
}

int main(int argc, char * argv[]) {
	@autoreleasepool {
		keepSafeAreaRight();
	}
	ffi::start_app();
	return 0;
}
