// GPU 抢卡助手 - 第三代后台服务、定时调度与可选推送引擎 (Manifest V3) v3.2.0
// 职责：
// 1) 抢到卡时可将目标窗口拉到屏幕最前端激活 + 发送常驻桌面通知；
// 2) 双向精准定时唤醒（chrome.alarms）：支持「定时预约开抢」与「定时/空闲自动关卡停费（含 60s 预警）」；
// 3) 任一标签抢到卡时自动停止同窗口其它抢卡标签；
// 4) 仅在用户主动点击「🔄 检查更新」按钮时查询 GitHub Releases 最新版本（平时零后台联网）；
// 5) [可选 · 默认关闭] 仅允许向本机回环地址 (127.0.0.1 / localhost) 热推送捕获的 trycloudflare.com 隧道地址；
// 6) [v3.2.0 可选 · 默认关闭] 手机 Webhook 推送（Bark / Telegram / 飞书 / 钉钉 / 企业微信 / Server酱 / Discord / ntfy / 自定义 HTTPS）。

const GITHUB_LATEST_API = "https://api.github.com/repos/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";
const ALARM_PREFIX = "cgg_v3_";
const LOCAL_GATEWAY_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?(?:\/[^\s]*)?$/i;
const TUNNEL_URL_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i;
const WEBHOOK_URL_RE = /^(?:https:\/\/[^\s]+|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/[^\s]*)$/i;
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

async function clearTabAlarms(tabId) {
  if (typeof tabId !== "number" || !chrome.alarms) return;
  try {
    const all = await chrome.alarms.getAll();
    const suffix = `_${tabId}`;
    for (const a of all) {
      if (a.name.startsWith(ALARM_PREFIX) && a.name.endsWith(suffix)) {
        await chrome.alarms.clear(a.name);
      }
    }
  } catch {}
}

function resolveWebhookChannel(url, explicitType) {
  const t = String(explicitType || "auto").toLowerCase();
  if (t && t !== "auto") return t;
  const u = String(url || "").toLowerCase();
  if (u.includes("api.day.app")) return "bark";
  if (u.includes("api.telegram.org")) return "telegram";
  if (u.includes("open.feishu.cn") || u.includes("open.larksuite.com")) return "feishu";
  if (u.includes("oapi.dingtalk.com")) return "dingtalk";
  if (u.includes("qyapi.weixin.qq.com")) return "wecom";
  if (u.includes("sctapi.ftqq.com")) return "serverchan";
  if (u.includes("discord.com/api/webhooks") || u.includes("discordapp.com/api/webhooks")) return "discord";
  if (u.includes("ntfy.sh")) return "ntfy";
  return "custom";
}

function buildWebhookRequest(webhookUrl, channel, payload) {
  const title = String(payload.title || "GPU 抢卡助手").slice(0, 140);
  const message = String(payload.message || "").slice(0, 1000);
  const eventKind = String(payload.eventKind || "info");
  const fullText = message ? `${title}\n${message}` : title;
  const cleanUrl = String(webhookUrl || "").trim();

  if (channel === "bark") {
    return {
      url: cleanUrl.replace(/\/+$/, ""),
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          title,
          body: message || title,
          group: "ColabGPU",
          sound: eventKind === "grabbed" ? "minuet" : "bell",
        }),
      },
    };
  }

  if (channel === "telegram") {
    let targetUrl = cleanUrl;
    let chatId = "";
    try {
      const parsed = new URL(cleanUrl);
      chatId = parsed.searchParams.get("chat_id") || "";
      if (chatId) {
        parsed.searchParams.delete("chat_id");
        parsed.searchParams.delete("text");
        targetUrl = parsed.toString();
      }
    } catch {}
    const bodyObj = chatId ? { chat_id: chatId, text: fullText } : { text: fullText };
    return {
      url: targetUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(bodyObj),
      },
    };
  }

  if (channel === "feishu") {
    return {
      url: cleanUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ msg_type: "text", content: { text: fullText } }),
      },
    };
  }

  if (channel === "dingtalk" || channel === "wecom") {
    return {
      url: cleanUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ msgtype: "text", text: { content: fullText } }),
      },
    };
  }

  if (channel === "serverchan") {
    const form = new URLSearchParams();
    form.set("title", title);
    form.set("desp", message || title);
    return {
      url: cleanUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
        body: form.toString(),
      },
    };
  }

  if (channel === "discord") {
    return {
      url: cleanUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ content: `**${title}**\n${message}` }),
      },
    };
  }

  if (channel === "ntfy") {
    return {
      url: cleanUrl,
      init: {
        method: "POST",
        headers: { "Content-Type": "text/plain; charset=utf-8" },
        body: fullText,
      },
    };
  }

  return {
    url: cleanUrl,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        event: eventKind,
        title,
        message,
        gpu: String(payload.gpu || ""),
        cu: payload.cu ?? null,
        source: "colab-gpu-grabber-v3.2.0",
        timestamp: new Date().toISOString(),
      }),
    },
  };
}

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabAlarms(tabId);
});

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || !alarm.name.startsWith(ALARM_PREFIX)) return;
    // name format: cgg_v3_<kind>_<tabId>
    const rest = alarm.name.slice(ALARM_PREFIX.length);
    const idx = rest.lastIndexOf("_");
    if (idx <= 0) return;
    const kind = rest.slice(0, idx);
    const tabId = Number(rest.slice(idx + 1));
    if (!Number.isFinite(tabId)) return;
    chrome.tabs.sendMessage(tabId, { type: "alarmFired", kind, firedAt: Date.now() }).catch(() => {});
  });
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

chrome.notifications.onButtonClicked.addListener((notifId, btnIdx) => {
  if (notifId.startsWith("cgg_stopwarn_") && btnIdx === 0 && lastAlertTab?.tabId) {
    chrome.tabs.sendMessage(lastAlertTab.tabId, { type: "cancelAutoStop" }).catch(() => {});
  }
  bringTabToFront(lastAlertTab);
  chrome.notifications.clear(notifId).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "protectTab" && sender.tab && sender.tab.id) {
    chrome.tabs.update(sender.tab.id, { autoDiscardable: msg.discardable === true }).catch(() => {});
    return false;
  }

  if (msg.type === "setAlarm" && sender.tab && sender.tab.id && chrome.alarms) {
    const tabId = sender.tab.id;
    const kind = String(msg.kind || "start");
    const when = Number(msg.when || 0);
    if (when > Date.now()) {
      chrome.alarms.create(`${ALARM_PREFIX}${kind}_${tabId}`, { when });
      chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "clearAlarms" && sender.tab && sender.tab.id) {
    const tabId = sender.tab.id;
    const kind = msg.kind ? String(msg.kind) : "";
    if (kind && chrome.alarms) {
      chrome.alarms.clear(`${ALARM_PREFIX}${kind}_${tabId}`).catch(() => {});
    } else {
      clearTabAlarms(tabId);
    }
    sendResponse({ ok: true });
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
      title: msg.title || "GPU 抢卡助手 (Gen 3.2)",
      message: msg.message || "",
      priority: 2,
      requireInteraction: Boolean(msg.sticky),
    };
    if (msg.cancelStopBtn) {
      opts.buttons = [{ title: "🛑 取消本次定时关卡（继续使用）" }];
    } else if (msg.showFocusBtn) {
      opts.buttons = [{ title: "立即切换到该 Colab 页面" }];
    }
    const prefix = msg.cancelStopBtn ? "cgg_stopwarn_" : "cgg_";
    chrome.notifications.create(prefix + Date.now(), opts);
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

  if (msg.type === "pushEndpoint") {
    (async () => {
      const gatewayUrl = String(msg.gatewayUrl || "").trim();
      const upstreamBase = String(msg.upstreamBase || "").trim().replace(/\/+$/, "");
      if (!LOCAL_GATEWAY_RE.test(gatewayUrl)) {
        sendResponse({ ok: false, error: "安全限制：仅允许推送到本机 127.0.0.1 / localhost 地址" });
        return;
      }
      if (!TUNNEL_URL_RE.test(upstreamBase)) {
        sendResponse({ ok: false, error: "隧道地址格式无效（仅支持 https://*.trycloudflare.com）" });
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const headers = { "Content-Type": "application/json" };
        const tok = String(msg.token || "").trim();
        if (tok) headers.Authorization = `Bearer ${tok}`;
        const res = await fetch(gatewayUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            upstream_base: upstreamBase,
            gpu: String(msg.gpu || ""),
            source: "colab-gpu-grabber-v3.2.0",
            updated_at: new Date().toISOString(),
          }),
          signal: ctrl.signal,
        });
        const text = await res.text().catch(() => "");
        if (!res.ok) {
          sendResponse({ ok: false, status: res.status, error: `本地网关返回 HTTP ${res.status}${text ? ": " + text.slice(0, 120) : ""}` });
          return;
        }
        sendResponse({ ok: true, status: res.status, body: text.slice(0, 200) });
      } catch (e) {
        sendResponse({
          ok: false,
          error: e?.name === "AbortError" ? "连接本地网关超时 (5s)" : e?.message || String(e),
        });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
  }

  if (msg.type === "sendWebhook") {
    (async () => {
      const webhookUrl = String(msg.webhookUrl || "").trim();
      if (!WEBHOOK_URL_RE.test(webhookUrl)) {
        sendResponse({ ok: false, error: "Webhook 地址无效（仅支持 https:// 或本机 127.0.0.1/localhost）" });
        return;
      }
      const channel = resolveWebhookChannel(webhookUrl, msg.webhookType);
      const reqSpec = buildWebhookRequest(webhookUrl, channel, msg);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(reqSpec.url, { ...reqSpec.init, signal: ctrl.signal });
        const text = await res.text().catch(() => "");
        if (!res.ok) {
          sendResponse({
            ok: false,
            channel,
            status: res.status,
            error: `推送返回 HTTP ${res.status}${text ? ": " + text.slice(0, 100) : ""}`,
          });
          return;
        }
        sendResponse({ ok: true, channel, status: res.status });
      } catch (e) {
        sendResponse({
          ok: false,
          channel,
          error: e?.name === "AbortError" ? "Webhook 推送超时 (8s)" : e?.message || String(e),
        });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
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
