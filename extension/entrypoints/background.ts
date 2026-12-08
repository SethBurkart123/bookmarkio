import { appendHighlight, save } from "../api";

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({ id: "save", title: "Save to Bookmarkio", contexts: ["page", "link"] });
    browser.contextMenus.create({ id: "highlight", title: "Save highlight to Bookmarkio", contexts: ["selection"] });
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    const saving = info.menuItemId === "highlight" ? save(info.pageUrl!).then((b) => appendHighlight(b.id, info.selectionText!)) : save(info.linkUrl ?? info.pageUrl!);
    const ok = await saving.then(() => true, () => false);
    await browser.action.setBadgeBackgroundColor({ tabId: tab?.id, color: ok ? "#10b981" : "#ef4444" });
    await browser.action.setBadgeText({ tabId: tab?.id, text: ok ? "✓" : "!" });
    await browser.action.setTitle({ tabId: tab?.id, title: ok ? "Saved" : "Bookmarkio is not running" });
  });
});
