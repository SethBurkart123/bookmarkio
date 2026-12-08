import { copyFile, cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { $ } from "bun";

if (process.platform !== "darwin") throw Error("The Rune app bundle targets macOS");
const artifacts = resolve("desktop/artifacts");
await mkdir(artifacts, { recursive: true });
const stage = await mkdtemp(join(artifacts, "rune-build-"));
const bundle = join(stage, "Bookmarkio Rune.app");
const contents = join(bundle, "Contents");
const resources = join(contents, "Resources");
await mkdir(join(contents, "MacOS"), { recursive: true });
await mkdir(resources);
await $`cargo build --release --locked --manifest-path desktop/rune/Cargo.toml`;
await $`bun run --cwd desktop stage`;
await cp("desktop/server", join(resources, "server"), { recursive: true, verbatimSymlinks: true });
await copyFile(process.execPath, join(resources, "bun"));
await copyFile("desktop/rune/target/release/bookmarkio-native", join(contents, "MacOS/Bookmarkio"));
const iconset = join(stage, "Bookmarkio.iconset");
await mkdir(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const px = size * scale;
    await $`sips -z ${px} ${px} brand/final/icon/icon-512.png --out ${join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`)}`.quiet();
  }
}
await $`iconutil -c icns ${iconset} -o ${join(resources, "Bookmarkio.icns")}`;
await writeFile(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Bookmarkio</string><key>CFBundleIdentifier</key><string>dev.bookmarkio.rune</string>
<key>CFBundleName</key><string>Bookmarkio Rune</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string><key>CFBundleVersion</key><string>1</string><key>CFBundleIconFile</key><string>Bookmarkio</string>
<key>NSHighResolutionCapable</key><true/></dict></plist>`);
await $`codesign --force --sign - ${bundle}`;
const destination = join(artifacts, "Bookmarkio Rune.app");
if (await Bun.file(join(destination, "Contents/Info.plist")).exists()) await rename(destination, join(stage, "previous.app"));
await rename(bundle, destination);
await rm(stage, { recursive: true, force: true });
console.log(destination);
