import { expect, test } from "bun:test";
import { qr } from "../ui/qr.ts";

// Each of these symbols was rendered and read back with Apple's Vision barcode detector before its hash was written down.
const VERIFIED: [string, number, string][] = [
  ["hello", 1, "21f94b189ae6df13"],
  ["bookmarkio://connect?server=http%3A%2F%2F192.168.1.23%3A4786", 4, "caab4b3dd8a0868"],
  ["h".repeat(121), 7, "69d5a1cf8098c589"],
  ["h".repeat(213), 10, "da89a21ed8a1469a"],
];

test("QR codes match the ones a decoder has read", () => {
  for (const [text, version, hash] of VERIFIED) {
    const modules = qr(text);
    expect((modules.length - 17) / 4).toBe(version);
    expect(Bun.hash(modules.map((row) => row.map(Number).join("")).join("\n")).toString(16)).toBe(hash);
  }
  expect(() => qr("h".repeat(214))).toThrow();
});
