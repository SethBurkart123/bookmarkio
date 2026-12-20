import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // Firefox gets MV3 too: its userScripts API (Firefox 136+) is MV3-only.
  manifestVersion: 3,
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: ({ browser }) => ({
    name: "Bookmarkio",
    description: "Save any page or link to Bookmarkio, and keep what you save on X and other sites backed up as you browse.",
    // Pins the id to dihoimbggeggklbfncdidllenhhdlkhj, the one extension origin the local server pairs with automatically (src/capture/index.ts).
    ...(browser !== "firefox" && {
      key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnvuZj2ZdZ/DfPEn0Ig2lHrHRvwTCPvLe8PJP1dM0O/c8l/9aUHzxa/KLuw8vtPBPGmTnEam1KlJQ9RTt1pxgFQuoPNkwLvZ0KqzSi9nLQt8RueCHy2flju7zLOnJMdGNu/i+vj7HHEI9IsRztXe2idNUk3oYnS1wyUkx8tU+wUz1zAvIxvDI7nDyi8oUv4iep/YEkHpMxaoOCAgtR82xD5l2ftEwxa5FytDaGK5z5ex/SNLv/kiEMXtb5ITZJSh+Mlhast+5ISzpF8xwx1asnkRpGIUgXEuBERqjWqF8W8MAo8Hf4Re7tX7Tt8OAKrbuqUMrrNRZs8W9Fp+NLvHK9wIDAQAB",
    }),
    // userScripts runs plugin capture code: Chrome grants it at install and the user allows it once on the extension's page,
    // Firefox grants it only on request. unlimitedStorage holds the record queue and plugin bundles.
    permissions: ["activeTab", "storage", "unlimitedStorage", "contextMenus", "scripting", "alarms", ...(browser === "firefox" ? [] : ["userScripts"])],
    ...(browser === "firefox" && { optional_permissions: ["userScripts"] }),
    host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
    // Each platform's sites are asked for when it is turned on, and a backend on another computer when its address is set.
    optional_host_permissions: ["*://*/*"],
    // The PNGs in public/ are also picked up as the extension's icons.
    action: { default_icon: { 16: "icon-16.png", 32: "icon-32.png", 48: "icon-48.png", 128: "icon-128.png" } },
    commands: { _execute_action: { suggested_key: { default: "Alt+Shift+B" } } },
    ...(browser === "firefox" && { browser_specific_settings: { gecko: { id: "extension@bookmarkio.app", strict_min_version: "136.0" } } }),
  }),
});
