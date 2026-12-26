//go:build darwin && cgo

#import <Cocoa/Cocoa.h>
#include <stdlib.h>

extern char *beeftvTranslateMenuTitle(const char *raw);

static void beeftvApplyMenuLocalization(NSMenu *menu) {
    if (menu == nil) {
        return;
    }
    NSString *menuTitle = [menu title];
    if (menuTitle != nil && [menuTitle length] > 0) {
        char *translated = beeftvTranslateMenuTitle([menuTitle UTF8String]);
        if (translated != NULL) {
            [menu setTitle:[NSString stringWithUTF8String:translated]];
            free(translated);
        }
    }
    for (NSMenuItem *item in [menu itemArray]) {
        if ([item isSeparatorItem]) {
            continue;
        }
        NSString *itemTitle = [item title];
        if (itemTitle != nil && [itemTitle length] > 0) {
            char *translated = beeftvTranslateMenuTitle([itemTitle UTF8String]);
            if (translated != NULL) {
                [item setTitle:[NSString stringWithUTF8String:translated]];
                free(translated);
            }
        }
        if ([item hasSubmenu]) {
            beeftvApplyMenuLocalization([item submenu]);
        }
    }
}

void beeftvLocalizeDarwinMainMenu(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            if (NSApp == nil) {
                return;
            }
            beeftvApplyMenuLocalization([NSApp mainMenu]);
        }
    });
}
