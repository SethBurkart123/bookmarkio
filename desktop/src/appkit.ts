// AppKit settings Electrobun has no API for, sent through the Objective-C runtime.
// Bun runs off the main thread, so each setter goes through performSelectorOnMainThread.
import { CFunction, dlopen, type FFITypeOrString, type Pointer } from "bun:ffi";

const { symbols: objc } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: ["cstring"], returns: "ptr" },
  sel_registerName: { args: ["cstring"], returns: "ptr" },
  objc_msgSend: { args: [], returns: "void" },
});

const c = (s: string) => Buffer.from(`${s}\0`);
const sel = (name: string) => objc.sel_registerName(c(name));
const cls = (name: string) => objc.objc_getClass(c(name));
// objc_msgSend takes each method's own signature, so it is re-typed per call shape (Bun's symbol .ptr is untyped).
const msgSend = (objc.objc_msgSend as unknown as { ptr: Pointer }).ptr;
const send = (...args: FFITypeOrString[]) => CFunction({ ptr: msgSend, args: ["ptr", "ptr", ...args], returns: "ptr" });

const nsString = (s: string) => send("ptr")(cls("NSString"), sel("stringWithUTF8String:"), c(s));
const onMainThread = (target: Pointer, selector: string, arg: Pointer | null) =>
  send("ptr", "ptr", "bool")(target, sel("performSelectorOnMainThread:withObject:waitUntilDone:"), sel(selector), arg, true);

/** Minimum content size, plus macOS's own frame autosave (restores size and position, kept on screen). */
export function setupWindow(window: Pointer, name: string, minWidth: number, minHeight: number) {
  const minSize = send("f64", "f64")(cls("NSValue"), sel("valueWithSize:"), minWidth, minHeight);
  const values = send("ptr", "ptr")(cls("NSDictionary"), sel("dictionaryWithObject:forKey:"), minSize, nsString("contentMinSize"));
  onMainThread(window, "setValuesForKeysWithDictionary:", values);
  onMainThread(window, "setFrameAutosaveName:", nsString(name));
}
