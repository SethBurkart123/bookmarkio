import { expect, test } from "bun:test";

// The module and what it imports read the address and listen for keys on import; bare stand-ins are enough here, put back
// once it has loaded so no other test file sees them.
const stand = {
  location: { search: "", pathname: "/" },
  history: { state: null, replaceState() {} },
  addEventListener() {},
  window: globalThis,
  document: { addEventListener() {}, visibilityState: "visible", documentElement: { classList: { toggle() {}, add() {}, remove() {} }, style: {} } },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
};
const before = Object.fromEntries(Object.keys(stand).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
Object.assign(globalThis, stand);
const { toChips, toFilters } = await import("../ui/filterbar.tsx");
for (const [k, d] of Object.entries(before)) {
  if (d) Object.defineProperty(globalThis, k, d);
  else delete (globalThis as Record<string, unknown>)[k];
}

test("taking a tag chip off a creator's filter keeps the creator and drops the tag", () => {
  const old = [{ author: "Ada", plugin: "x", tag: "reading" }];
  const chips = toChips(old).filter((c) => c.id !== "tags");
  expect(toFilters(chips, old)).toEqual([{ author: "Ada", plugin: "x" }]);
  expect(toFilters(toChips(old), old)).toEqual([{ tag: "reading" }, { author: "Ada", plugin: "x" }]);
});
