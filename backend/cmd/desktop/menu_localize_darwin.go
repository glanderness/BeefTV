//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework Cocoa
#include <stdlib.h>

extern void beeftvLocalizeDarwinMainMenu(void);
*/
import "C"

import "unsafe"

//export beeftvTranslateMenuTitle
func beeftvTranslateMenuTitle(raw *C.char) *C.char {
	if raw == nil {
		return nil
	}
	orig := C.GoString(raw)
	translated := translateDarwinMenuTitle(orig)
	if translated == orig {
		return nil
	}
	return C.CString(translated)
}

func localizeDarwinMainMenu() {
	C.beeftvLocalizeDarwinMainMenu()
}

var _ = unsafe.Pointer(nil)
