// Colab GPU 抢卡助手 - 后台服务脚本 (Manifest V3)
// 职责：1) 发送系统桌面通知；2) 点击工具栏图标时显示面板或打开 Colab；3) 任一标签抢到卡时停止其它抢卡标签。

chrome.action.onClicked.addListener(async (tab) => {
  if (tab && tab.id && /^https:\/\/colab\.research\.google\.com\//.test(tab.url || "")) {
    chrome.tabs.sendMessage(tab.id, { type: "togglePanel" }).catch(() => {});
  } else {
    chrome.tabs.create({ url: "https://colab.research.google.com/" });
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "protectTab" && sender.tab && sender.tab.id) {
    // 自动禁止 Chrome 内存节省程序 (Memory Saver) 冻结/丢弃正在抢卡或看护的 Colab 标签页
    chrome.tabs.update(sender.tab.id, { autoDiscardable: msg.discardable === true }).catch(() => {});
  }

  if (msg.type === "notify") {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: msg.title || "Colab GPU 抢卡助手",
      message: msg.message || "",
      priority: 2,
      requireInteraction: Boolean(msg.sticky),
    });
  }

  if (msg.type === "grabbed") {
    chrome.tabs.query({ url: "https://colab.research.google.com/*" }, (tabs) => {
      for (const t of tabs) {
        if (sender.tab && t.id === sender.tab.id) continue;
        chrome.tabs.sendMessage(t.id, {
          type: "remoteStop",
          reason: `另一标签页已抢到 ${msg.gpu || "目标 GPU"}，本页自动停止`,
        }).catch(() => {});
      }
    });
  }
});
