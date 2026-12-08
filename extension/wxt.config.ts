import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: "Bookmarkio",
    // Pins the id to dihoimbggeggklbfncdidllenhhdlkhj, the one extension origin the local server accepts (src/server/index.ts).
    key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnvuZj2ZdZ/DfPEn0Ig2lHrHRvwTCPvLe8PJP1dM0O/c8l/9aUHzxa/KLuw8vtPBPGmTnEam1KlJQ9RTt1pxgFQuoPNkwLvZ0KqzSi9nLQt8RueCHy2flju7zLOnJMdGNu/i+vj7HHEI9IsRztXe2idNUk3oYnS1wyUkx8tU+wUz1zAvIxvDI7nDyi8oUv4iep/YEkHpMxaoOCAgtR82xD5l2ftEwxa5FytDaGK5z5ex/SNLv/kiEMXtb5ITZJSh+Mlhast+5ISzpF8xwx1asnkRpGIUgXEuBERqjWqF8W8MAo8Hf4Re7tX7Tt8OAKrbuqUMrrNRZs8W9Fp+NLvHK9wIDAQAB",
    permissions: ["activeTab", "storage", "contextMenus", "scripting"],
    // The PNGs in public/ are also picked up as the extension's icons.
    action: { default_icon: { 16: "icon-16.png", 32: "icon-32.png", 48: "icon-48.png", 128: "icon-128.png" } },
    host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
    commands: { _execute_action: { suggested_key: { default: "Alt+Shift+B" } } },
  },
});
