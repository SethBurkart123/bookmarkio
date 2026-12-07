import { save } from "../api";

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({ id: "save", title: "Save to bookmarkest", contexts: ["page", "link"] });
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    const ok = await save(info.linkUrl ?? info.pageUrl!).then(() => true, () => false);
    await browser.action.setBadgeBackgroundColor({ tabId: tab?.id, color: ok ? "#10b981" : "#ef4444" });
    await browser.action.setBadgeText({ tabId: tab?.id, text: ok ? "✓" : "!" });
    await browser.action.setTitle({ tabId: tab?.id, title: ok ? "Saved" : "bookmarkest is not running" });
  });
});
