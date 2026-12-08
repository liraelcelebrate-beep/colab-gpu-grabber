// Colab GPU 抢卡助手 - 后台服务脚本 (Manifest V3) v2.2.0
// 职责：
// 1) 抢到卡时立即将 Colab 所在浏览器窗口拉到电脑屏幕最前端激活 + 发送常驻桌面通知；
// 2) 点击工具栏图标或系统通知时切换回目标 Colab 标签页；
// 3) 任一标签抢到卡时自动停止同浏览器其它抢卡标签；
// 4) 仅在用户主动点击「🔄 检查更新」按钮时查询 GitHub Releases 最新版本（平时绝不后台自动联网）。

const GITHUB_LATEST_API = "https://api.github.com/repos/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";
let lastAlertTab = null; // { tabId, windowId }

function bringTabToFront(target) {
  if (!target) return;
  if (typeof target.windowId === "number") {
    chrome.windows.update(target.windowId, { focused: true, drawAttention: true }).catch(() => {});
  }
  if (typeof target.tabId === "number") {
    chrome.tabs.update(target.tabId, { active: true }).catch(() => {});
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab && tab.id && /^https:\/\/colab\.research\.google\.com\//.test(tab.url || "")) {
    chrome.tabs.sendMessage(tab.id, { type: "togglePanel" }).catch(() => {});
  } else {
    chrome.tabs.create({ url: "https://colab.research.google.com/" });
  }
});

chrome.notifications.onClicked.addListener((notifId) => {
  bringTabToFront(lastAlertTab);
  chrome.notifications.clear(notifId).catch(() => {});
});

chrome.notifications.onButtonClicked.addListener((notifId) => {
  bringTabToFront(lastAlertTab);
  chrome.notifications.clear(notifId).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "protectTab" && sender.tab && sender.tab.id) {
    chrome.tabs.update(sender.tab.id, { autoDiscardable: msg.discardable === true }).catch(() => {});
    return false;
  }

  if (msg.type === "focusSelf" && sender.tab && sender.tab.id) {
    lastAlertTab = { tabId: sender.tab.id, windowId: sender.tab.windowId };
    bringTabToFront(lastAlertTab);
    return false;
  }

  if (msg.type === "notify") {
    if (sender.tab && sender.tab.id) {
      lastAlertTab = { tabId: sender.tab.id, windowId: sender.tab.windowId };
    }
    const opts = {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: msg.title || "Colab GPU 抢卡助手",
      message: msg.message || "",
      priority: 2,
      requireInteraction: Boolean(msg.sticky),
    };
    if (msg.showFocusBtn) {
      opts.buttons = [{ title: "立即切换到该 Colab 页面" }];
    }
    chrome.notifications.create("cgg_" + Date.now(), opts);
    return false;
  }

  if (msg.type === "grabbed") {
    if (sender.tab && sender.tab.id) {
      lastAlertTab = { tabId: sender.tab.id, windowId: sender.tab.windowId };
      if (msg.focusWindow !== false) {
        bringTabToFront(lastAlertTab);
      }
    }
    chrome.tabs.query({ url: "https://colab.research.google.com/*" }, (tabs) => {
      for (const t of tabs) {
        if (sender.tab && t.id === sender.tab.id) continue;
        chrome.tabs
          .sendMessage(t.id, {
            type: "remoteStop",
            reason: `另一标签页已抢到 ${msg.gpu || "目标 GPU"}，本页自动停止`,
          })
          .catch(() => {});
      }
    });
    return false;
  }

  if (msg.type === "checkUpdate") {
    (async () => {
      try {
        const res = await fetch(GITHUB_LATEST_API, {
          headers: { Accept: "application/vnd.github+json" },
          cache: "no-store",
        });
        if (!res.ok) {
          sendResponse({ ok: false, error: `GitHub API HTTP ${res.status}` });
          return;
        }
        const data = await res.json();
        const tag = String(data?.tag_name || "").trim();
        const assets = Array.isArray(data?.assets) ? data.assets : [];
        const zipAsset = assets.find((a) => /\.zip$/i.test(String(a?.name || "")));
        const zipUrl =
          zipAsset?.browser_download_url ||
          (tag
            ? `https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/${tag}/colab-gpu-grabber-${tag}.zip`
            : "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest");
        sendResponse({
          ok: true,
          tag,
          title: String(data?.name || tag),
          htmlUrl: String(data?.html_url || "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest"),
          zipUrl: String(zipUrl),
        });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  return false;
});
