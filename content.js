// GPU 抢卡助手 (for Google Colab) v3.2.1 [GEN 3.2 · 第三代全自动工作站]
// v3.2.1 核心升级：
// 1) 🎯 弹窗强隔离 + 切卡闭环校验（彻底根治笔记本正文含 L4/T4/A100 导致切卡误点卡在 T4 的问题，Issue #2）；
// 2) 🌐 语言无关 DOM 菜单定位 + 折叠顶栏自恢复 + 连接下拉回退 + 短窗口/机翻拆分节点容错（根治 30s 未就绪，Issue #1）；
// 3) 🟡 后台标签页 WebSocket 假断连智能识别（后端 GPU 仍在计费时不误判关机或误触发 24h 续抢）；
// 4) 🔥 按轮动态热池智能加权（多卡连抢时按整轮计数，连空 12 轮的稀缺冷卡降频为每 3 轮探 1 次，锚定主力热池卡不掉速）；
// 5) 📊 本地 7 天「卡型 × 小时段」放货热力统计 + 24h 迷你柱状图，指导预约开抢精准卡点；
// 6) 🔔 可选手机 Webhook 实时推送（默认关闭；支持 Bark / Telegram / 飞书 / 钉钉 / 企业微信 / Server酱 / Discord / ntfy）；
// 7) 🩺 一键「复制脱敏诊断包」（自动剔除邮箱/文件 ID/密钥），方便快速排障与社区反馈。
(() => {
  "use strict";
  const CURRENT_VER = "3.2.1";
  if (window.top !== window) return;
  if (window.__colabGpuGrabberVer === CURRENT_VER) return;
  if (window.__cggTimerId) {
    clearInterval(window.__cggTimerId);
    window.__cggTimerId = null;
  }
  if (window.__cggWorker) {
    try { window.__cggWorker.terminate(); } catch {}
    window.__cggWorker = null;
  }
  if (window.__cggReleaseWakeLock) {
    try { window.__cggReleaseWakeLock(); } catch {}
    window.__cggReleaseWakeLock = null;
  }
  if (window.__cggActivityCleanup) {
    try { window.__cggActivityCleanup(); } catch {}
    window.__cggActivityCleanup = null;
  }
  const oldRoot = document.getElementById("cgg-root");
  if (oldRoot) oldRoot.remove();
  window.__colabGpuGrabberV1 = true;
  window.__colabGpuGrabberVer = CURRENT_VER;

  const IS_EXT = typeof chrome !== "undefined" && Boolean(chrome?.runtime?.id);
  const SESSION_KEY = "cgg_tab_state_v1";
  const LOCAL_PREF_KEY = "cgg_prefs_v1";
  const HISTORY_KEY = "cgg_history_v1";
  const VM_BIRTH_KEY = "cgg_vm_birth_v1";
  const GITHUB_LATEST_API = "https://api.github.com/repos/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";

  // 由 manifest.json 在 document_start (world: MAIN) 唯一注入 page-bridge.js，避免双份桥接副本维护漂移

  const PREF_DEFAULTS = {
    rotation: ["H100", "G4", "A100"], // 默认只勾 H100/G4/A100；L4/T4 可按需手动勾选
    a100Shape: "both", // "both" | "s" | "hm"
    a100Min80GB: false, // 可选：A100 仅接受 80GB，拒收 40GB 残血卡
    hotPoolFocus: true, // v3.2.0：多卡连抢时，连续空窗 12+ 轮的冷卡自动降频为每 3 轮顺带探 1 次
    intervalMin: 0.5,
    maxAttempts: 0,
    waitSec: 55,
    autoRunMode: "none", // "none" | "all" | "first" | "keepalive"
    schedStartEnabled: false,
    schedStartTime: "07:30",
    autoStopEnabled: false,
    autoStopMode: "duration", // "duration" | "clock" | "idle"
    autoStopHours: 3,
    autoStopClock: "01:00",
    autoStopIdleMin: 15,
    idleWatch: false,
    preCheckAccount: true,
    focusOnGrab: true,
    autoRegrab24h: false,
    tunnelSyncEnabled: false, // 可选功能（默认关闭）：自动捕获 trycloudflare.com 并同步本机 127.0.0.1 网关
    tunnelSyncEndpoint: "http://127.0.0.1:18088/_admin/endpoint",
    tunnelSyncToken: "",
    webhookEnabled: false, // v3.2.0 可选功能（默认关闭）：手机端 Webhook 推送
    webhookType: "auto", // "auto" | "bark" | "telegram" | "feishu" | "dingtalk" | "wecom" | "serverchan" | "discord" | "ntfy" | "custom"
    webhookUrl: "",
    panelMode: "full", // "full" | "bar" | "pill" (迷你悬浮球/胶囊模式)
    compactMode: false, // 紧凑缩放模式，适配小屏/高缩放笔记本视口
  };

  const STATE_DEFAULTS = {
    running: false,
    watching: false,
    wsDetached: false,
    wsDetachedLogged: false,
    scheduledStartAt: 0,
    autoStopAt: 0,
    autoStopWarned: false,
    idleSince: 0,
    autoRunTriggeredFor: "",
    grabbedGpu: "",
    grabbedManagedId: "",
    grabbedAt: 0,
    idleReminded: false,
    round: 0,
    attempt: 0,
    consecEmptyRounds: 0,
    consecRateLimit: 0,
    lastErrorKind: "none", // "none" | "no_stock" | "rate_limit" | "server_err" | "bad_shape"
    cardMissStreak: {},
    nextAt: 0,
    weConnected: false,
    preChecked: false,
    lockedTypes: [],
    stats: {},
    lastSyncedTunnelUrl: "",
    tunnelSyncStatus: "",
    webhookStatus: "",
    statusText: "空闲",
    log: [],
  };

  const KEEPALIVE_SNIPPET = `# [CGG-AUTO-KEEPALIVE] 前台状态心跳监控（每 60 秒打印一次显卡状态，防止后台服务被判闲置回收）
import subprocess, time
while True:
    gpu = subprocess.run(
        ["nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader"],
        capture_output=True, text=True
    ).stdout.strip()
    print(f"[{time.strftime('%H:%M:%S')}] GPU 在线 | {gpu}", flush=True)
    time.sleep(60)
`;

  let prefs = { ...PREF_DEFAULTS };
  let S = loadSession();
  let internalDialogOpen = false;
  let lastBlockedReportedAt = 0;

  // 后台防节流计时器（Web Worker 独立线程，防后台标签 60s 节流；若遇 CSP 限制自动无感回退至标准定时器）
  const workerSleepCallbacks = new Map();
  let workerSeq = 1;
  let timerMode = "window";
  let tickHandler = null;
  try {
    const wCode = [
      "setInterval(() => postMessage({ t: 'tick' }), 1000);",
      "onmessage = (e) => { const d = e.data || {}; if (d.t === 'sleep') setTimeout(() => postMessage({ t: 'wake', id: d.id }), d.ms); };",
    ].join("\n");
    const wUrl = URL.createObjectURL(new Blob([wCode], { type: "application/javascript" }));
    const w = new Worker(wUrl);
    URL.revokeObjectURL(wUrl);
    w.onmessage = (e) => {
      const d = e.data || {};
      if (d.t === "tick" && tickHandler) tickHandler();
      else if (d.t === "wake") {
        const fn = workerSleepCallbacks.get(d.id);
        if (fn) {
          workerSleepCallbacks.delete(d.id);
          fn();
        }
      }
    };
    w.onerror = () => {
      try { w.terminate(); } catch {}
      if (window.__cggWorker === w) window.__cggWorker = null;
      timerMode = "window";
      if (!window.__cggTimerId) window.__cggTimerId = setInterval(() => tickHandler && tickHandler(), 1000);
    };
    window.__cggWorker = w;
    timerMode = "worker";
  } catch {
    timerMode = "window";
  }

  const sleep = (ms) =>
    new Promise((resolve) => {
      if (window.__cggWorker && timerMode === "worker") {
        const id = workerSeq++;
        const fallback = setTimeout(() => {
          if (workerSleepCallbacks.delete(id)) resolve();
        }, Math.max(ms + 2500, ms * 2));
        workerSleepCallbacks.set(id, () => {
          clearTimeout(fallback);
          resolve();
        });
        try {
          window.__cggWorker.postMessage({ t: "sleep", id, ms });
          return;
        } catch {
          clearTimeout(fallback);
          workerSleepCallbacks.delete(id);
        }
      }
      setTimeout(resolve, ms);
    });

  const TITLE_SEP = "｜";
  const baseTitle = () => {
    const t = document.title;
    const i = t.indexOf(TITLE_SEP);
    return i >= 0 && /^(⏳|💤|✅|⏸|⚠️|♻️|🎉|⏰|🛑)/.test(t) ? t.slice(i + 1) : t;
  };
  const setTitle = (prefix) => {
    const b = baseTitle();
    document.title = prefix ? `${prefix}${TITLE_SEP}${b}` : b;
  };
  const unlimited = () => !prefs.maxAttempts;
  const attemptLabel = () => `${S.attempt}/${unlimited() ? "∞" : prefs.maxAttempts}`;

  function loadSession() {
    // 严格禁止未授权自动恢复抢卡；仅保留用户显式设定的未来「定时预约开抢」或「定时自动关卡」时间戳
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}");
      const now = Date.now();
      const keepStart = Number(parsed.scheduledStartAt || 0) > now ? Number(parsed.scheduledStartAt) : 0;
      const keepStop = Number(parsed.autoStopAt || 0) > now ? Number(parsed.autoStopAt) : 0;
      if (keepStart || keepStop) {
        return {
          ...STATE_DEFAULTS,
          scheduledStartAt: keepStart,
          autoStopAt: keepStop,
          autoStopWarned: Boolean(parsed.autoStopWarned && keepStop - now <= 60000),
          log: Array.isArray(parsed.log) ? parsed.log.slice(0, 30) : [],
        };
      }
      sessionStorage.removeItem(SESSION_KEY);
    } catch {}
    return { ...STATE_DEFAULTS };
  }

  function saveSession() {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(S));
    } catch {}
  }

  function savePrefsStorage(p) {
    if (IS_EXT && chrome.storage?.local) {
      chrome.storage.local.set({ cgg_prefs: p });
    } else {
      try {
        localStorage.setItem(LOCAL_PREF_KEY, JSON.stringify(p));
      } catch {}
    }
  }

  function loadPrefsStorage(cb) {
    if (IS_EXT && chrome.storage?.local) {
      chrome.storage.local.get(["cgg_prefs", HISTORY_KEY], (res) => {
        if (Array.isArray(res?.[HISTORY_KEY])) {
          const cutoff = Date.now() - 7 * 86400000;
          hitHistory = res[HISTORY_KEY].filter((x) => x && Number(x.ts) >= cutoff).slice(-1500);
        }
        cb(res?.cgg_prefs || null);
      });
    } else {
      try {
        const rawH = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
        const cutoff = Date.now() - 7 * 86400000;
        if (Array.isArray(rawH)) hitHistory = rawH.filter((x) => x && Number(x.ts) >= cutoff).slice(-1500);
      } catch {}
      try {
        cb(JSON.parse(localStorage.getItem(LOCAL_PREF_KEY) || "null"));
      } catch {
        cb(null);
      }
    }
  }

  // 本地 24h / 7d 命中率与「卡型 × 小时段」放货热力持久化统计（纯本地存储，零联网）
  let hitHistory = [];
  const REF_CU_RATES = { G4: 9.5, H100: 17.5, A100: 11.5, L4: 2.2, T4: 1.2 };

  function saveHistoryStorage() {
    const cutoff = Date.now() - 7 * 86400000;
    hitHistory = hitHistory.filter((x) => x && Number(x.ts) >= cutoff).slice(-1500);
    if (IS_EXT && chrome.storage?.local) {
      chrome.storage.local.set({ [HISTORY_KEY]: hitHistory });
    } else {
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(hitHistory));
      } catch {}
    }
  }

  function clearHitHistory() {
    hitHistory = [];
    saveHistoryStorage();
    addLog("🧹 已清空本地 7 天放货热力统计记录");
    render();
  }

  function recordAttemptOutcome(gpuType, ok) {
    if (!gpuType) return;
    hitHistory.push({ ts: Date.now(), gpu: normalizeModel(gpuType) || String(gpuType), ok: Boolean(ok) });
    saveHistoryStorage();
  }

  function summarizeHitHistory() {
    const now = Date.now();
    const h24Cut = now - 86400000;
    const d7Cut = now - 7 * 86400000;
    const h24 = { hits: 0, total: 0 };
    const d7 = { hits: 0, total: 0 };
    const byGpu = {};
    const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, hits: 0, total: 0 }));
    for (const item of hitHistory) {
      if (!item || Number(item.ts) < d7Cut) continue;
      d7.total++;
      if (item.ok) d7.hits++;
      if (Number(item.ts) >= h24Cut) {
        h24.total++;
        if (item.ok) h24.hits++;
      }
      const g = item.gpu || "?";
      if (!byGpu[g]) byGpu[g] = { hits: 0, total: 0 };
      byGpu[g].total++;
      if (item.ok) byGpu[g].hits++;
      const hr = new Date(Number(item.ts)).getHours();
      if (hr >= 0 && hr < 24) {
        byHour[hr].total++;
        if (item.ok) byHour[hr].hits++;
      }
    }
    const topHours = byHour
      .filter((h) => h.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.hits / Math.max(1, b.total) - a.hits / Math.max(1, a.total))
      .slice(0, 4);
    return { h24, d7, byGpu, byHour, topHours };
  }

  function formatCuEstimate(cu, burnRate, rotation) {
    if (typeof cu !== "number" || !Number.isFinite(cu) || cu <= 0) return "";
    if (typeof burnRate === "number" && burnRate > 0.3) {
      return `≈当前剩 ${(cu / burnRate).toFixed(1)}h`;
    }
    const list = (Array.isArray(rotation) && rotation.length ? rotation : ["G4", "H100"]).slice(0, 2);
    const parts = list
      .filter((t) => REF_CU_RATES[t])
      .map((t) => `${t} ${(cu / REF_CU_RATES[t]).toFixed(0)}h`);
    return parts.length ? `≈${parts.join("/")}` : "";
  }

  // 鼠标/键盘活跃礼让监听（不打断页面人工交互）
  let lastUserInteractionAt = 0;
  let lastMoveRecordAt = 0;
  (() => {
    const isInPanel = (t) => Boolean(t && t.closest && t.closest("#cgg-root"));
    const onActive = (e) => {
      if (isInPanel(e.target)) return;
      const now = Date.now();
      lastUserInteractionAt = now;
      // 任务空闲停卡模式下（未进入最终 60s 倒计时前），页面人工操作重置空闲起算时刻
      if (prefs.autoStopEnabled && prefs.autoStopMode === "idle" && S.idleSince > 0 && !(S.autoStopAt > 0 && S.autoStopAt - now <= 60000)) {
        S.idleSince = now;
      }
    };
    const onMove = (e) => {
      const now = Date.now();
      if (now - lastMoveRecordAt < 1000 || isInPanel(e.target)) return;
      lastMoveRecordAt = now;
      lastUserInteractionAt = now;
    };
    window.addEventListener("pointerdown", onActive, { capture: true, passive: true });
    window.addEventListener("keydown", onActive, { capture: true, passive: true });
    window.addEventListener("mousemove", onMove, { capture: true, passive: true });
    window.__cggActivityCleanup = () => {
      window.removeEventListener("pointerdown", onActive, { capture: true });
      window.removeEventListener("keydown", onActive, { capture: true });
      window.removeEventListener("mousemove", onMove, { capture: true });
    };
  })();

  async function yieldIfUserActive(reasonLabel = "切卡菜单") {
    const YIELD_WINDOW_MS = 5500;
    if (!S.running || !lastUserInteractionAt || Date.now() - lastUserInteractionAt >= YIELD_WINDOW_MS) return;
    addLog(`🤝 检测到页面人工操作，礼让几秒后再执行${reasonLabel}…`);
    const deadline = Date.now() + 8000;
    while (S.running && Date.now() < deadline && Date.now() - lastUserInteractionAt < YIELD_WINDOW_MS) {
      await sleep(1000);
    }
  }

  function addLog(msg) {
    S.statusText = msg;
    S.log.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
    S.log = S.log.slice(0, 80);
    saveSession();
    render();
    console.log("[GPU抢卡助手 Gen3.2 v3.2]", msg);
  }

  function sendExtMsg(payload) {
    if (IS_EXT && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(payload).catch(() => {});
    }
  }

  function sendWebhookAlert(eventKind, title, message, opts = {}) {
    const manualTest = Boolean(opts.manualTest);
    const url = String(prefs.webhookUrl || "").trim();
    if (!url || (!manualTest && !prefs.webhookEnabled)) {
      if (manualTest) return Promise.resolve({ ok: false, error: "请先填写有效的 Webhook 地址" });
      return Promise.resolve({ ok: false, skipped: true });
    }
    if (!IS_EXT || !chrome.runtime?.sendMessage) {
      return Promise.resolve({ ok: false, error: "仅扩展模式支持后台 Webhook 推送" });
    }
    const ui = inspectBridge()?.net?.userInfo;
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: "sendWebhook",
          webhookUrl: url,
          webhookType: prefs.webhookType || "auto",
          eventKind,
          title,
          message,
          gpu: opts.gpu || S.grabbedGpu || "",
          cu: ui?.cu ?? null,
        },
        (res) => {
          const out = chrome.runtime.lastError
            ? { ok: false, error: chrome.runtime.lastError.message }
            : res || { ok: false, error: "后台未响应" };
          if (out.ok) {
            S.webhookStatus = `最近推送成功 ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (${out.channel || "ok"})`;
          } else {
            S.webhookStatus = `推送失败: ${(out.error || "未知").slice(0, 36)}`;
          }
          saveSession();
          render();
          resolve(out);
        }
      );
    });
  }

  function playChime(freqs = [880], stepMs = 180) {
    try {
      const ac = new AudioContext();
      freqs.forEach((f, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = "triangle";
        osc.frequency.value = f;
        const t0 = ac.currentTime + idx * (stepMs / 1000);
        const dur = stepMs / 1000;
        gain.gain.setValueAtTime(0.2, t0);
        gain.gain.exponentialRampToValueAtTime(0.01, t0 + dur);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(t0);
        osc.stop(t0 + dur);
      });
      setTimeout(() => ac.close().catch(() => {}), freqs.length * stepMs + 300);
    } catch {}
  }

  function notify(title, message, sticky = false, beepFreq = 0, showFocusBtn = false, cancelStopBtn = false) {
    sendExtMsg({ type: "notify", title, message, sticky, showFocusBtn, cancelStopBtn });
    if (!IS_EXT && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        const n = new Notification(title, { body: message, requireInteraction: Boolean(sticky) });
        n.onclick = () => {
          try { window.focus(); } catch {}
          n.close();
        };
      } catch {}
    }
    if (Array.isArray(beepFreq) && beepFreq.length) {
      playChime(beepFreq, 200);
    } else if (beepFreq > 0) {
      playChime([beepFreq], 320);
    }
  }

  // ---------------- MAIN 世界桥接：状态读取、防降级守卫、内核动作 ----------------
  function setGuard(mode, allowedModel = "", allowedShape = 0) {
    try {
      document.documentElement.setAttribute(
        "data-cgg-guard",
        JSON.stringify({ mode, allowedModel, allowedShape })
      );
      document.dispatchEvent(new CustomEvent("cgg:set-guard"));
    } catch {}
  }

  async function bridgeAction(cmd, params = {}, timeoutMs = 6000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        document.removeEventListener("cgg:action-done", onDone);
        clearTimeout(timer);
        resolve(res);
      };
      const onDone = () => {
        try {
          const raw = document.documentElement.getAttribute("data-cgg-action-res");
          document.documentElement.removeAttribute("data-cgg-action-res");
          finish(raw ? JSON.parse(raw) : { ok: false, error: "empty" });
        } catch {
          finish({ ok: false, error: "parse_error" });
        }
      };
      const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
      document.addEventListener("cgg:action-done", onDone);
      try {
        document.documentElement.removeAttribute("data-cgg-action-res");
        document.documentElement.setAttribute("data-cgg-action", JSON.stringify({ cmd, ...params }));
        document.dispatchEvent(new CustomEvent("cgg:action"));
      } catch {
        finish({ ok: false, error: "dispatch_failed" });
      }
    });
  }

  function inspectMainDirect() {
    const extract = (root, depth = 3, seen = new WeakSet()) => {
      if (!root || typeof root !== "object" || seen.has(root) || depth < 0) return null;
      seen.add(root);
      const tun = root.tunnelEndpoint && typeof root.tunnelEndpoint === "object" ? root.tunnelEndpoint : root;
      if (
        tun &&
        typeof tun === "object" &&
        (tun.acceleratorModel || tun.managedId || (typeof tun.accelerator === "string" && /^(CPU|GPU|TPU)$/i.test(tun.accelerator)))
      ) {
        return {
          model: String(tun.acceleratorModel || ""),
          accel: String(tun.accelerator || ""),
          shape: String(tun.shape || ""),
          managedId: String(tun.managedId || ""),
        };
      }
      for (const k of ["endpoint", "session", "currentSession", "kernel", "assignment", "runtime", "notebookSettings"]) {
        try {
          if (root[k] && typeof root[k] === "object") {
            const hit = extract(root[k], depth - 1, seen);
            if (hit) return hit;
          }
        } catch {}
      }
      return null;
    };

    const sessions = [];
    const dlg = document.querySelector("colab-sessions-dialog");
    if (dlg && dlg.shadowRoot) {
      dlg.shadowRoot.querySelectorAll("colab-session").forEach((cs) => {
        try {
          const s = cs.session || cs._session || {};
          const tun = s.tunnelEndpoint || {};
          const accelObj = s.accelerator && typeof s.accelerator === "object" ? s.accelerator : {};
          sessions.push({
            title: String(s.title || ""),
            model: String(tun.acceleratorModel || accelObj.model || ""),
            accel: String(tun.accelerator || accelObj.display_name || accelObj.name || ""),
            shape: String(tun.shape || ""),
            managedId: String(tun.managedId || ""),
            isCurrent: Boolean(cs.isCurrentSession),
          });
        } catch {}
      });
    }

    const btn = document.querySelector("colab-connect-button");
    let k = null;
    try { k = btn?.notebook?.getKernel?.() || null; } catch {}
    let current = null;
    try {
      const ep = k?.getEndpoint?.();
      if (ep) current = extract(ep, 1);
      if (!current || (!current.model && !current.managedId)) {
        const curSess = k?.getCurrentSession?.();
        if (curSess) current = extract(curSess, 2);
      }
      if ((!current || (!current.model && !current.managedId)) && k?.runtime) {
        current = extract(k.runtime, 2);
      }
      if ((!current || (!current.model && !current.managedId)) && btn?.runtime) {
        current = extract(btn.runtime, 2);
      }
    } catch {}
    if (!current || (!current.model && !current.managedId)) {
      for (const sel of ["colab-connect-button", "colab-sessions-dialog", "colab-usage-display", "colab-status-bar"]) {
        const el = document.querySelector(sel);
        if (el) {
          current = extract(el, 4);
          if (current && (current.model || current.managedId)) break;
        }
      }
    }
    let kernelState = "";
    try {
      if (k?.getState) kernelState = String(k.getState() || "");
    } catch {}
    return {
      sessions,
      current,
      connectState: btn?.connectState ? String(btn.connectState) : "",
      kernelState,
      net: window.__cggNet || null,
      guard: window.__cggGuard || null,
    };
  }

  function inspectBridge() {
    try {
      document.documentElement.removeAttribute("data-cgg-bridge");
      document.dispatchEvent(new CustomEvent("cgg:inspect"));
      const raw = document.documentElement.getAttribute("data-cgg-bridge");
      document.documentElement.removeAttribute("data-cgg-bridge");
      if (raw) return JSON.parse(raw);
    } catch {}
    return inspectMainDirect();
  }

  // ---------------- 嵌套 Shadow-DOM 感知选择器 ----------------
  function deepAll(sel, root = document, out = []) {
    if (root.nodeType === 1 && root.shadowRoot) deepAll(sel, root.shadowRoot, out);
    root.querySelectorAll(sel).forEach((e) => out.push(e));
    root.querySelectorAll("*").forEach((e) => e.shadowRoot && deepAll(sel, e.shadowRoot, out));
    return out;
  }

  const parentOf = (el) => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;

  function onScreen(el, minW = 4, minH = 4) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    for (let p = el; p && p.nodeType === 1; p = parentOf(p)) {
      const cs = getComputedStyle(p);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  // 短窗口/缩放视口容错可见性（用于下拉菜单项与弹窗内部控件：允许轻微超出底边，点击前自动 scrollIntoView）
  function isRenderedInDom(el, minW = 4, minH = 4) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH) return false;
    for (let p = el; p && p.nodeType === 1; p = parentOf(p)) {
      const cs = getComputedStyle(p);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  function ownText(el) {
    let t = "";
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent;
    return t.replace(/\s+/g, " ").trim();
  }

  function deepText(root, maxLen = 4000) {
    if (!root) return "";
    let out = "";
    const walk = (n) => {
      if (!n || out.length >= maxLen) return;
      if (n.nodeType === 3) {
        const s = n.textContent.replace(/\s+/g, " ").trim();
        if (s) out += (out ? " " : "") + s;
        return;
      }
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.tagName === "STYLE" || n.tagName === "SCRIPT") return;
      if (n.shadowRoot) walk(n.shadowRoot);
      for (const c of n.childNodes) walk(c);
    };
    walk(root);
    return out;
  }

  const textOf = (el) => deepText(el);

  const BTN_SEL =
    "button, md-text-button, md-filled-button, md-outlined-button, md-icon-button, mwc-button, md-menu-item, mwc-list-item, colab-menu-item, colab-toolbar-button, [role=button], [role=menuitem]";

  function matchControlText(el, re) {
    if (re.test(ownText(el))) return true;
    if (el.matches?.(BTN_SEL) || el.tagName === "LABEL") {
      const t = textOf(el);
      if (t && t.length <= 40 && re.test(t)) return true;
    }
    return false;
  }

  function findIn(root, re, relaxViewport = false) {
    const vis = relaxViewport ? isRenderedInDom : onScreen;
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && matchControlText(e, re) && vis(e));
    return hits.length ? hits[hits.length - 1] : null;
  }

  function findFirstIn(root, re, relaxViewport = false) {
    const vis = relaxViewport ? isRenderedInDom : onScreen;
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && matchControlText(e, re) && vis(e));
    return hits.length ? hits[0] : null;
  }

  const find = (re) => findIn(document, re);

  async function waitFind(re, ms = 5000, root = document, relaxViewport = false) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(220)) {
      const el = findIn(root, re, relaxViewport);
      if (el) return el;
    }
    return null;
  }

  function fire(el) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const o = {
      bubbles: true,
      composed: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, o));
    }
  }

  const clickable = (el) => (el?.closest && el.closest(BTN_SEL)) || el;

  const pressEscape = () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));

  function dialogOf(el) {
    for (let p = el, i = 0; p && i < 40; i++, p = parentOf(p)) {
      if (
        p.matches &&
        p.matches("md-dialog, mwc-dialog, paper-dialog, colab-dialog, colab-sessions-dialog, dialog, [role=dialog], [role=alertdialog]")
      ) {
        return p;
      }
    }
    return null;
  }

  // ---------------- Colab 状态与型号识别（直读属性 + 嵌套 Shadow DOM + MAIN 桥） ----------------
  function connText() {
    const b = document.querySelector("colab-connect-button");
    if (!b) return "";
    const aria = deepAll("[aria-label], [title], [tooltiptext], [message]", b)
      .map(
        (e) =>
          (e.getAttribute("aria-label") || "") +
          " " +
          (e.getAttribute("title") || "") +
          " " +
          (e.getAttribute("tooltiptext") || "") +
          " " +
          (e.getAttribute("message") || "")
      )
      .join(" ");
    return (deepText(b) + " " + aria).replace(/\s+/g, " ").trim();
  }

  function connBtnVisibleText() {
    const b = document.querySelector("colab-connect-button");
    return b ? deepText(b) : "";
  }

  let lastConnState = "";
  let connectedSince = 0;
  let lastDisconnectAt = 0;

  function connState() {
    let st = "unknown";
    const br = inspectBridge();
    if (br?.connectState) {
      if (br.connectState === "connected") st = "connected";
      else if (br.connectState === "connecting" || br.connectState === "restarting") st = "connecting";
      else if (br.connectState === "disconnected") st = "disconnected";
    }
    if (st === "unknown") {
      const vis = connBtnVisibleText();
      const full = connText();
      if (!vis && !full) st = "unknown";
      else if (/重新连接|Reconnect|点击即可连接|Click to connect|连接到新的运行时|Connect to a new runtime/i.test(full) && !/磁盘|Disk|RAM.*磁盘|RAM.*Disk/i.test(vis)) {
        st = "disconnected";
      } else if (/正在|连接中|Connecting|Allocating|分配|初始化|Initializing/i.test(vis)) st = "connecting";
      else if (/磁盘|Disk|已连接到|Connected to/i.test(full) && !/^(连接|Connect)\b/i.test(vis)) st = "connected";
      else if (/连接|Connect/i.test(vis)) st = "disconnected";
    }
    if (st === "connected" && lastConnState !== "connected") connectedSince = Date.now();
    if (st !== "connected") {
      if (lastConnState === "connected") lastDisconnectAt = Date.now();
      connectedSince = 0;
    }
    lastConnState = st;
    return st;
  }

  const KNOWN_GPU_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100|L4|T4|V100|P100|v6e-\d+|v5e-\d+)\b/i;

  function normalizeModel(raw) {
    if (!raw) return "";
    const s = String(raw).trim();
    if (/H100/i.test(s)) return "H100";
    if (/\bG4\b|RTX\s*PRO\s*6000/i.test(s)) return "G4";
    if (/A100/i.test(s)) return "A100";
    if (/\bL4\b/i.test(s)) return "L4";
    if (/\bT4\b/i.test(s)) return "T4";
    if (/V100/i.test(s)) return "V100";
    if (/P100/i.test(s)) return "P100";
    if (/v6e/i.test(s)) return "v6e TPU";
    if (/v5e/i.test(s)) return "v5e TPU";
    return s;
  }

  function isConfirmedModel(gpuName) {
    return /^(H100|G4|A100|L4|T4|V100|P100|CPU|v\de\s*TPU|v\de-\d+.*)$/i.test(String(gpuName || "").trim());
  }

  function isProtectedHighTier(gpuName) {
    return /^(H100|G4|A100)$/i.test(String(gpuName || "").trim()) || /\b(H100|RTX\s*PRO\s*6000|G4|A100)\b|gpu-(?:h100|g4|a100)-/i.test(String(gpuName || ""));
  }

  // 白名单删卡铁律：绝不对 H100/G4/A100、用户当前已勾选的目标卡（如 L4/T4）或未知型号执行自动释放
  function canAutoRelease(gpuName) {
    if (!gpuName || isProtectedHighTier(gpuName)) return false;
    if (Array.isArray(prefs.rotation) && prefs.rotation.some((t) => TARGET_MATCH[t]?.test(gpuName))) return false;
    return /^(L4|T4|V100|P100|CPU|v\de\s*TPU|v\de-\d+.*)$/i.test(String(gpuName).trim());
  }

  function detectAnyProtectedSignal() {
    const br = inspectBridge();
    const candidates = [
      br?.current?.model,
      br?.current?.managedId,
      br?.net?.lastResources?.at >= lastDisconnectAt && Date.now() - br.net.lastResources.at < 30000 ? br.net.lastResources.gpuNames?.[0] : "",
      br?.net?.lastAssignOk?.at >= lastDisconnectAt && Date.now() - br.net.lastAssignOk.at < 90000 ? br.net.lastAssignOk.model || br.net.lastAssignOk.managedId : "",
      br?.net?.lastHighTierAssign?.at >= lastDisconnectAt && Date.now() - br.net.lastHighTierAssign.at < 60000 ? br.net.lastHighTierAssign.model || br.net.lastHighTierAssign.managedId : "",
      connText(),
      document.querySelector("colab-status-bar")?.innerText,
    ];
    for (const c of candidates) {
      if (!c) continue;
      const m = String(c).match(/\b(H100|RTX\s*PRO\s*6000|G4|A100)\b|gpu-(h100|g4|a100)-/i);
      if (m) return normalizeModel(m[1] || m[2]);
      if (Array.isArray(prefs.rotation)) {
        for (const t of prefs.rotation) {
          if (TARGET_MATCH[t]?.test(String(c)) || new RegExp(`gpu-${t}-`, "i").test(String(c))) return t;
        }
      }
    }
    return "";
  }

  function assignedGpu(allowCpuFallback = false) {
    if (connState() !== "connected") return "";

    const bridge = inspectBridge();
    if (bridge?.current) {
      if (bridge.current.model) return normalizeModel(bridge.current.model);
      const idMatch = (bridge.current.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
      if (idMatch) return normalizeModel(idMatch[1].toUpperCase());
      if (/^cpu-/i.test(bridge.current.managedId || "") || /^CPU$/i.test(bridge.current.accel || "")) return "CPU";
    }

    const ct = connText();
    const mTop = ct.match(KNOWN_GPU_RE);
    if (mTop) return normalizeModel(mTop[1]);

    for (const el of deepAll("button, [role=button], md-text-button, colab-status-bar *")) {
      if (el.closest?.("#cgg-root")) continue;
      const t = textOf(el);
      const m = t.match(/^(.+?)\s*[（(]Python\s*3[）)]$/i);
      if (m) {
        const norm = normalizeModel(m[1]);
        if (norm && norm !== m[1]) return norm;
        const mSub = m[1].match(KNOWN_GPU_RE);
        if (mSub) return normalizeModel(mSub[1]);
      }
      const mGpu = t.match(KNOWN_GPU_RE);
      if (mGpu && /RAM|Python|GPU|TPU/i.test(t)) return normalizeModel(mGpu[1]);
    }

    const usage = document.querySelector("colab-usage-display");
    if (usage) {
      const mUsage = textOf(usage).match(KNOWN_GPU_RE);
      if (mUsage) return normalizeModel(mUsage[1]);
    }

    const lr = bridge?.net?.lastResources;
    if (lr && lr.at >= lastDisconnectAt && Date.now() - lr.at < 30000) {
      if (Array.isArray(lr.gpuNames) && lr.gpuNames.length) {
        const mRes = normalizeModel(lr.gpuNames[0]);
        if (mRes) return mRes;
      }
    }

    const lht = bridge?.net?.lastHighTierAssign;
    if (lht && lht.at >= lastDisconnectAt && Date.now() - lht.at < 180000) {
      if (lht.model) return normalizeModel(lht.model);
      const idH = (lht.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
      if (idH) return normalizeModel(idH[1].toUpperCase());
    }

    const la = bridge?.net?.lastAssignOk;
    if (la && la.at >= lastDisconnectAt && Date.now() - la.at < 180000) {
      if (la.model) return normalizeModel(la.model);
      const idM = (la.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
      if (idM) return normalizeModel(idM[1].toUpperCase());
    }

    const assigns = bridge?.net?.assignments;
    if (Array.isArray(assigns)) {
      if (bridge?.current?.managedId) {
        const curA = assigns.find((a) => a.managedId === bridge.current.managedId && a.model);
        if (curA) return normalizeModel(curA.model);
      } else if (assigns.length === 1 && assigns[0].model && assigns[0].managedId === la?.managedId) {
        return normalizeModel(assigns[0].model);
      }
    }

    const hasGpuHint = /\(\s*GPU\s*\)|\bGPU\b/i.test(ct);
    const hasTpuHint = /\(\s*TPU\s*\)|\bTPU\b/i.test(ct);
    if (allowCpuFallback) {
      if (hasGpuHint) return "GPU(型号待确认)";
      if (hasTpuHint) return "TPU(型号待确认)";
      if (lr && lr.at >= lastDisconnectAt && Array.isArray(lr.gpuNames) && lr.gpuNames.length === 0) return "CPU";
      if (/Google Compute Engine|Python\s*3/i.test(ct)) return "CPU";
    }
    return "";
  }

  async function waitAssignedGpu(ms = 6000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(350)) {
      const g = assignedGpu(false);
      if (g) return g;
    }
    return "";
  }

  async function confirmAssignedGpu(ms = 9000) {
    const fast = await waitAssignedGpu(Math.min(ms, 4500));
    if (fast) return fast;

    // 回退调用 kernel.listNotebookSessions() 静默查当前页会话型号，绝不凭空猜 CPU
    const direct = await bridgeAction("listSessions", {}, 3500);
    if (direct.ok && Array.isArray(direct.sessions) && direct.sessions.length) {
      const cur = direct.sessions.find((s) => s.isCurrent) || (direct.sessions.length === 1 ? direct.sessions[0] : null);
      if (cur) {
        const m = normalizeModel(cur.model) || normalizeModel((cur.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i)?.[1] || "");
        if (m) return m;
        if (/^CPU$/i.test(cur.accel || "") && !/\(\s*GPU\s*\)|\bGPU\b/i.test(connText())) return "CPU";
      }
    }

    const slow = await waitAssignedGpu(Math.max(1000, ms - 4500));
    if (slow) return slow;
    return assignedGpu(true);
  }

  async function verifyGpuVramIfNeeded(gpu) {
    if (normalizeModel(gpu) !== "A100" || !prefs.a100Min80GB) {
      return { pass: true, label: gpu, vramGiB: 0 };
    }
    const deadline = Date.now() + 8000;
    let lastVram = 0;
    while (Date.now() < deadline) {
      const probe = await bridgeAction("probeGpuVram", {}, 2500);
      if (probe?.ok && Number(probe.vramGiB) > 0) {
        lastVram = Number(probe.vramGiB);
        break;
      }
      const br = inspectBridge();
      const lr = br?.net?.lastResources;
      if (lr && lr.at >= lastDisconnectAt && Number(lr.maxVramGiB) > 0) {
        lastVram = Number(lr.maxVramGiB);
        break;
      }
      await sleep(700);
    }
    if (lastVram >= 10 && lastVram < 60) {
      return { pass: false, label: `A100(${lastVram}GB)`, vramGiB: lastVram };
    }
    if (lastVram >= 60) {
      return { pass: true, label: `A100 ${Math.round(lastVram)}GB`, vramGiB: lastVram };
    }
    addLog("⚠️ 暂未读取到 A100 显存规格，按 Fail-Closed 原则保留当前 A100 防止误删");
    return { pass: true, label: "A100", vramGiB: 0 };
  }

  const TARGET_MATCH = {
    H100: /H100/i,
    G4: /\bG4\b|RTX\s*PRO\s*6000/i,
    A100: /A100/i,
    L4: /\bL4\b/i,
    T4: /\bT4\b/i,
  };

  function matchesTarget(gpuName, rotation) {
    return Boolean(gpuName) && rotation.some((t) => TARGET_MATCH[t]?.test(gpuName));
  }

  function anyCellBusy() {
    return deepAll("colab-run-button").some((b) => /正在执行|Interrupt|中断|Running|Busy/i.test(textOf(b)));
  }

  // ---------------- 弹窗安全识别与防护关闭 ----------------
  function activeDialogs() {
    const candidates = deepAll(
      "mwc-dialog, md-dialog, paper-dialog, colab-dialog, dialog, [role=dialog], [role=alertdialog]"
    );
    const uniq = [];
    for (const el of candidates) {
      if (el.closest?.("#cgg-root")) continue;
      if (internalDialogOpen && (el.id === "sessions-dialog" || el.closest?.("#sessions-dialog") || el.closest?.("colab-sessions-dialog") || el.tagName === "COLAB-SESSIONS-DIALOG")) {
        continue;
      }
      const isOpen =
        el.open === true ||
        el.hasAttribute?.("open") ||
        el.getAttribute?.("aria-hidden") === "false" ||
        el.getAttribute?.("role") === "alertdialog" ||
        el.getAttribute?.("role") === "dialog";
      if (!isOpen || !onScreen(el, 80, 40)) continue;
      if (!uniq.some((u) => u.contains(el) || el.contains(u))) uniq.push(el);
    }
    return uniq;
  }

  function blocker() {
    if (
      deepAll('iframe[src*="recaptcha"][src*="bframe"], iframe[title*="challenge" i], iframe[title*="验证"]')
        .some((f) => onScreen(f, 140, 140))
    ) {
      return { kind: "captcha", text: "检测到人机验证（reCAPTCHA），请手动完成验证" };
    }
    const d = activeDialogs()[0];
    if (!d) return null;
    const text = textOf(d).slice(0, 260);
    if (!text) return null;
    if (/^(更改运行时类型|變更執行階段類型|Change runtime type|ランタイムのタイプを変更|런타임 유형 변경|正在进行的会话|正在進行的工作階段|Active sessions)/i.test(text)) return null;

    if (/captcha|机器人|robot|人机验证|verify you are human/i.test(text)) {
      return { kind: "captcha", text: text.slice(0, 120), el: d };
    }
    // 无害的 Colab 浏览器通知提示框，直接归类为可安全点「不」关闭，不暂停抢卡
    if (/启用浏览器通知|browser notifications|在“设置”中启用/i.test(text)) {
      return { kind: "benign_notice", text: text.slice(0, 120), el: d };
    }
    // 「并非由 Google 编写 / 仍然运行 (Run anyway)」安全提示框（仅在插件主动触发 Auto-Run 的短暂窗口内放行）
    if (
      /并非由\s*Google\s*编写|不是由\s*Google\s*制作|not authored by Google|Run anyway|仍然运行|依然运行/i.test(text) &&
      !/captcha|机器人|robot|人机验证|删除运行时|delete runtime|terminate|计算单元|compute units|quota/i.test(text)
    ) {
      return { kind: "untrusted_notebook", text: text.slice(0, 120), el: d };
    }
    // 切换运行时属性时的会话终止警告弹窗（仅当本插件连接或主动释放时确认）
    if (d.classList?.contains("dismiss-runtime-warning") || /更改运行时属性可能会终止当前会话|Changing runtime attributes may terminate/i.test(text)) {
      return { kind: "runtime_warning", text: text.slice(0, 120), el: d };
    }
    if (/太多有效会话|有效会话过多|too many active sessions|terminate other sessions|管理有效会话/i.test(text)) {
      return { kind: "too_many_sessions", text: text.slice(0, 120), el: d };
    }
    if (/计算单元不足|没有计算单元|out of compute units|insufficient compute units|购买更多计算单元/i.test(text)) {
      return { kind: "quota", text: text.slice(0, 120), el: d };
    }
    if (/无法连接到\s*GPU|无法连接.*后端|无法分配后端|cannot connect to gpu|can't connect to gpu|不可用|unavailable|not available|没有可用的|out of capacity|暂缺/i.test(text)) {
      return { kind: "unavailable", text: text.slice(0, 120), el: d };
    }
    const blkAt = inspectBridge()?.net?.lastBlocked?.at || 0;
    if (S.running && blkAt && Date.now() - blkAt < 5000 && /无法连接|连接失败|error|aborted|network/i.test(text)) {
      return { kind: "unavailable", text: text.slice(0, 120), el: d };
    }
    if (/最大时长|最长.*时[长间]|maximum\s+(?:lifetime|duration|session)|reached\s+its\s+maximum|24\s*(?:小时|hours)/i.test(text)) {
      return { kind: "max_lifetime", text: text.slice(0, 120), el: d };
    }
    if (/使用限制|用量限制|usage limit|配额|quota exceeded/i.test(text)) {
      return { kind: "quota", text: text.slice(0, 120), el: d };
    }
    if (/没有活动|inactivity|已断开连接|disconnected/i.test(text)) {
      return { kind: "idle_disconnect", text: text.slice(0, 120), el: d };
    }
    return { kind: "unknown", text: text.slice(0, 120), el: d };
  }

  function closeMdDialog(dlg, action = "cancel") {
    if (!dlg) return;
    try {
      if (typeof dlg.close === "function") dlg.close(action);
    } catch {}
  }

  function dismissSafe(dlg) {
    if (!dlg) return false;
    const cancelBtn =
      findFirstIn(dlg, /^(取消|关闭|不|否|Cancel|Close|Dismiss|No)$/i) ||
      findIn(dlg, /^(取消|关闭|Cancel|Close|Dismiss)$/i);
    if (cancelBtn) {
      const target = clickable(cancelBtn);
      fire(target);
      setTimeout(() => { if (dlg.open !== false) closeMdDialog(dlg, "cancel"); }, 180);
      return true;
    }
    const dlgText = textOf(dlg);
    if (/没有\s*GPU|不带\s*GPU|不使用\s*GPU|without\s+(a\s+)?gpu/i.test(dlgText)) {
      closeMdDialog(dlg, "cancel");
      pressEscape();
      return true;
    }
    const okBtn = findIn(dlg, /^(知道了|确定|好|OK|Got it)$/i);
    if (okBtn) {
      const target = clickable(okBtn);
      fire(target);
      setTimeout(() => { if (dlg.open !== false) closeMdDialog(dlg, "ok"); }, 180);
      return true;
    }
    closeMdDialog(dlg, "cancel");
    pressEscape();
    return false;
  }

  function confirmWarningDialog(dlg) {
    if (!dlg) return false;
    const okBtn =
      dlg.querySelector?.('md-filled-button[value="ok"], [dialogaction="ok"], [value="ok"]') ||
      findIn(dlg, /^(确定|是|好|OK|Yes)$/i);
    if (okBtn) {
      const target = clickable(okBtn);
      fire(target);
      setTimeout(() => { if (dlg.open !== false) closeMdDialog(dlg, "ok"); }, 180);
      return true;
    }
    return false;
  }

  function confirmUntrustedDialog(dlg) {
    if (!dlg) return false;
    const txt = textOf(dlg);
    if (/captcha|机器人|robot|人机验证|删除运行时|delete runtime|terminate|quota/i.test(txt)) return false;
    const runBtn =
      findIn(dlg, /^(仍然运行|依然运行|Run anyway)$/i) ||
      dlg.querySelector?.('md-filled-button[value="ok"], [dialogaction="ok"]');
    if (runBtn) {
      const target = clickable(runBtn);
      fire(target);
      setTimeout(() => { if (dlg.open !== false) closeMdDialog(dlg, "ok"); }, 220);
      return true;
    }
    return false;
  }

  // ---------------- Colab 菜单动作（多语言/ID优先/折叠顶栏自恢复/连接下拉回退）与无弹窗会话核查 ----------------
  const RUNTIME_MENU_TEXT_RE = /^(代码执行程序|程式碼執行階段|執行階段|Runtime|运行时|ランタイム|런타임)$/i;
  const CHANGE_RUNTIME_RE = /^(更改运行时类型|變更執行階段類型|Change runtime type|ランタイムのタイプを変更|런타임 유형 변경)$/i;
  const MANAGE_SESSIONS_RE = /^(管理会话|管理工作階段|Manage sessions|セッションを管理|세션 관리)$/i;
  const DISCONNECT_DELETE_RE = /^(断开连接并删除运行时|中斷連線並刪除執行階段|Disconnect and delete runtime|ランタイムを接続解除して削除|런타임 연결 해제 및 삭제)$/i;
  const RUNTIME_DLG_RE = /(更改运行时类型|變更執行階段類型|Change runtime type|ランタイムのタイプを変更|런타임 유형 변경|硬件加速器|硬體加速器|Hardware accelerator|ハードウェア\s*アクセラレータ|하드웨어\s*가속기)/i;
  const RADIO_SEL = "md-radio, mwc-radio, [role=radio], input[type=radio]";

  function findRuntimeMenuButton() {
    // 优先级 1：语言无关的 Colab 原生 DOM ID（不受繁中/日韩文/浏览器自动翻译影响）
    const byId = deepAll("#runtime-menu-button, [id='runtime-menu-button'], colab-menu-button[id*='runtime']").find(
      (e) => !e.closest?.("#cgg-root") && onScreen(e)
    );
    if (byId) return byId;
    // 优先级 2：多语言菜单文本匹配
    return find(RUNTIME_MENU_TEXT_RE);
  }

  function findConnectDropdownButton() {
    const host = document.querySelector("colab-connect-button");
    if (!host) return null;
    const candidates = deepAll("button, colab-toolbar-button, md-icon-button, [role=button]", host).filter(
      (e) => !e.closest?.("#cgg-root") && isRenderedInDom(e, 10, 10)
    );
    const byAria = candidates.find((e) => {
      const label = (
        (e.getAttribute?.("aria-label") || "") +
        " " +
        (e.getAttribute?.("title") || "") +
        " " +
        (e.id || "")
      ).trim();
      return /connect-dropdown|additional\s+connection|其他连接选项|其他連線選項|その他の接続オプション|추가\s*연결\s*옵션|下拉|dropdown/i.test(label) || e.getAttribute?.("aria-haspopup") === "menu";
    });
    if (byAria) return byAria;
    // 若存在多个按钮，右侧小箭头通常是最后一个可点击控件
    return candidates.length >= 2 ? candidates[candidates.length - 1] : null;
  }

  async function tryExpandCollapsedHeader() {
    const toggle = deepAll(
      "#toggle-header-button, [id*='toggle-header'], [aria-label*='切换标题'], [aria-label*='切換標題'], [aria-label*='Toggle header' i], [title*='Toggle header' i]"
    ).find((e) => !e.closest?.("#cgg-root") && onScreen(e));
    if (!toggle) return false;
    fire(clickable(toggle));
    await sleep(450);
    return Boolean(findRuntimeMenuButton());
  }

  async function openRuntimeMenuItem(re) {
    let menu = findRuntimeMenuButton();
    if (!menu) {
      await tryExpandCollapsedHeader();
      menu = findRuntimeMenuButton();
    }

    const tryTriggerAndClickItem = async (triggerEl) => {
      if (!triggerEl) return { ok: false, reason: "missing_trigger" };
      fire(clickable(triggerEl));
      const item = await waitFind(re, 3200, document, true);
      if (!item) {
        pressEscape();
        await sleep(180);
        return { ok: false, reason: "item_not_found" };
      }
      const target = clickable(item);
      if (target.disabled || target.getAttribute?.("aria-disabled") === "true") {
        pressEscape();
        await sleep(180);
        return { ok: false, reason: "disabled" };
      }
      try { target.scrollIntoView?.({ block: "nearest", inline: "nearest" }); } catch {}
      await sleep(80);
      fire(target);
      return { ok: true };
    };

    if (menu) {
      const firstTry = await tryTriggerAndClickItem(menu);
      if (firstTry.ok) return "ok";
      if (firstTry.reason === "disabled") return "菜单项当前不可用(disabled)";
    }

    // 回退路径：顶部菜单被折叠或菜单项未出现时，改走右上角连接按钮旁的下拉箭头
    const connDrop = findConnectDropdownButton();
    if (connDrop) {
      const fb = await tryTriggerAndClickItem(connDrop);
      if (fb.ok) return "ok";
      if (fb.reason === "disabled") return "菜单项当前不可用(disabled)";
    }

    return menu ? "菜单中未找到目标项（请检查浏览器窗口高度或刷新页面）" : "未找到顶部「代码执行程序 / Runtime」菜单或连接下拉按钮（如折叠了顶栏请展开）";
  }

  async function backendReachable(timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      await fetch("https://colab.clients6.google.com/?cgg_probe=" + Date.now(), {
        mode: "no-cors",
        cache: "no-store",
        credentials: "omit",
        signal: ctrl.signal,
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  const NET_DOWN_MSG = "浏览器无法连接 Colab 后端（colab.clients6.google.com），请检查代理/梯子是否放行 *.clients6.google.com";

  // 优先通过 kernel.listNotebookSessions() 静默查号内卡（零弹窗）；不可用时回退至 UI「管理会话」并确保关闭 md-dialog
  async function checkAccountSessions() {
    if (!(await backendReachable())) return { ok: false, error: NET_DOWN_MSG, sessions: [] };

    const direct = await bridgeAction("listSessions", {}, 5000);
    if (direct.ok && Array.isArray(direct.sessions)) {
      return { ok: true, sessions: direct.sessions, via: "kernel" };
    }

    internalDialogOpen = true;
    try {
      const r = await openRuntimeMenuItem(MANAGE_SESSIONS_RE);
      if (r !== "ok") return { ok: false, error: r, sessions: [] };

      let inner = null;
      let outer = null;
      for (const end = Date.now() + 4500; Date.now() < end; await sleep(200)) {
        outer = document.querySelector("md-dialog#sessions-dialog");
        inner = document.querySelector("colab-sessions-dialog");
        if (inner && inner.finishedLoading === true) break;
      }
      await sleep(300);

      let sessions = inspectBridge()?.sessions || [];
      if (!sessions.length && inner?.shadowRoot) {
        inner.shadowRoot.querySelectorAll("colab-session").forEach((cs) => {
          const title = cs.shadowRoot?.querySelector(".session-title")?.textContent?.trim() || "未知笔记本";
          const accel = cs.querySelector(".accel-column")?.textContent?.trim() || "";
          sessions.push({ title, model: "", accel, shape: "", managedId: "", isCurrent: false });
        });
      }

      const hostDlg = outer || dialogOf(inner) || inner;
      if (hostDlg) {
        const closeBtn =
          hostDlg.querySelector?.('md-filled-button[value="cancel"], [dialogaction="cancel"], [value="cancel"]') ||
          findIn(hostDlg, /^(关闭|取消|Close|Cancel|Done)$/i);
        if (closeBtn) {
          const t = clickable(closeBtn);
          fire(t);
          t.click?.();
        }
        await sleep(150);
        closeMdDialog(hostDlg, "cancel");
      } else {
        pressEscape();
      }
      await sleep(350);
      return { ok: true, sessions, via: "dialog" };
    } finally {
      internalDialogOpen = false;
    }
  }

  const TYPE_OPT_RE = {
    H100: /^H100(\s*GPU)?$/i,
    G4: /^(G4(\s*GPU)?|RTX\s*PRO\s*6000.*)$/i,
    A100: /^A100(\s*GPU)?$/i,
    L4: /^L4(\s*GPU)?$/i,
    T4: /^T4(\s*GPU)?$/i,
  };

  function isRadioSelected(radio) {
    if (!radio) return false;
    if (radio.checked === true || radio.selected === true) return true;
    if (radio.getAttribute?.("aria-checked") === "true") return true;
    const inner = radio.shadowRoot?.querySelector?.('input[type="radio"]');
    if (inner && inner.checked === true) return true;
    return false;
  }

  function isRadioDisabled(radio) {
    if (!radio) return false;
    if (radio.disabled === true || radio.hasAttribute?.("disabled") || radio.getAttribute?.("aria-disabled") === "true") return true;
    const inner = radio.shadowRoot?.querySelector?.('input[type="radio"]');
    if (inner && inner.disabled === true) return true;
    return false;
  }

  async function waitRuntimeSettingsDialog(ms = 5500) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(180)) {
      const dialogs = activeDialogs();
      for (let i = dialogs.length - 1; i >= 0; i--) {
        const d = dialogs[i];
        const txt = textOf(d);
        if (RUNTIME_DLG_RE.test(txt)) return d;
        const radios = deepAll(RADIO_SEL, d);
        if (radios.length >= 2 && /\b(T4|L4|A100|H100|G4|TPU)\b/i.test(txt)) return d;
      }
      // 某些 Colab 版本弹窗宿主可能未置 aria-hidden/open 标准属性，兜底扫描含足够 GPU 单选框的对话框容器
      const alt = deepAll("md-dialog, mwc-dialog, colab-dialog, [role=dialog]").find((d) => {
        if (d.closest?.("#cgg-root") || !isRenderedInDom(d, 180, 120)) return false;
        const txt = textOf(d);
        return RUNTIME_DLG_RE.test(txt) && deepAll(RADIO_SEL, d).length >= 2;
      });
      if (alt) return alt;
    }
    return null;
  }

  function findRadioForOption(opt, dlg, type) {
    // 1) opt 自身即为单选控件
    if (opt?.matches?.(RADIO_SEL)) return opt;

    // 2) label[for="..."] 精确绑定（Material Web 常用 <md-radio id="x"> + <label for="x">L4 GPU</label>）
    for (let p = opt, i = 0; p && p !== dlg && i < 4; i++, p = parentOf(p)) {
      const forId = p.getAttribute?.("for") || p.htmlFor || "";
      if (forId) {
        const rootNode = p.getRootNode?.();
        const byRoot = rootNode?.getElementById?.(forId);
        if (byRoot && byRoot.matches?.(RADIO_SEL)) return byRoot;
        const byDlg = deepAll(RADIO_SEL, dlg).find((r) => r.id === forId);
        if (byDlg) return byDlg;
      }
    }

    // 3) 紧邻兄弟节点（同层 <md-radio> 与 <span>/label 并排）
    for (let p = opt, i = 0; p && p !== dlg && i < 3; i++, p = parentOf(p)) {
      if (p.previousElementSibling?.matches?.(RADIO_SEL)) return p.previousElementSibling;
      if (p.nextElementSibling?.matches?.(RADIO_SEL)) return p.nextElementSibling;
    }

    // 4) 向上爬升，但严格限定容器内「恰好只有 1 个 radio」，绝不误拿父级 radiogroup 里的第一个 T4/CPU
    for (let p = opt, i = 0; p && p !== dlg && i < 5; i++, p = parentOf(p)) {
      const radios = deepAll(RADIO_SEL, p);
      if (radios.length === 1) return radios[0];
      if (radios.length > 1) break;
    }

    // 5) 在弹窗全部 radio 中按 aria-label / value / 邻近文本精准反查
    const allRadios = deepAll(RADIO_SEL, dlg);
    const modelRe = TYPE_OPT_RE[type] || new RegExp(`\\b${type}\\b`, "i");
    for (const r of allRadios) {
      const attrs = [r.getAttribute?.("aria-label"), r.getAttribute?.("value"), r.value, r.id].filter(Boolean).join(" ");
      if (attrs && (modelRe.test(attrs) || new RegExp(`\\b${type}\\b`, "i").test(attrs))) return r;
    }
    return null;
  }

  async function selectRadioReliably(opt, radio) {
    if (!radio) return false;
    try { radio.scrollIntoView?.({ block: "nearest", inline: "nearest" }); } catch {}
    if (isRadioSelected(radio)) return true;

    const attempts = [
      () => {
        if (opt && opt !== radio) fire(opt);
        if (!isRadioSelected(radio)) {
          radio.click?.();
          fire(radio);
        }
      },
      () => {
        const inner = radio.shadowRoot?.querySelector?.('input[type="radio"]');
        if (inner) {
          inner.click?.();
          fire(inner);
        } else {
          radio.click?.();
        }
      },
      () => {
        radio.focus?.();
        radio.click?.();
        radio.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        radio.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      },
    ];

    for (const step of attempts) {
      try { step(); } catch {}
      await sleep(200);
      if (isRadioSelected(radio)) return true;
    }
    return isRadioSelected(radio);
  }

  async function setRuntimeType(type, desiredShape = "hm") {
    // 仅当当前未连接且顶栏连接按钮已经精确匹配目标型号与内存规格时，才跳过打开弹窗
    if (connState() === "disconnected") {
      const btnVis = connBtnVisibleText();
      const hasHighRam = /\b高\s*RAM\b|High-RAM|高記憶體|ハイメモリ|고용량/i.test(btnVis);
      if (
        (type === "H100" && /\bH100\b/i.test(btnVis)) ||
        (type === "G4" && /\bG4\b/i.test(btnVis)) ||
        (type === "A100" && /\bA100\b/i.test(btnVis) && hasHighRam === (desiredShape === "hm")) ||
        (type === "L4" && /\bL4\b/i.test(btnVis)) ||
        (type === "T4" && /\bT4\b/i.test(btnVis))
      ) {
        return { status: "ok", skippedDialog: true };
      }
    }

    await yieldIfUserActive("切换运行时类型");
    const r = await openRuntimeMenuItem(CHANGE_RUNTIME_RE);
    if (r !== "ok") return { status: "error", msg: r };

    // P0 核心修复 (Issue #2)：先显式锁定「更改运行时类型」弹窗，所有元素查找严格限定在弹窗子树内，杜绝被笔记本 Markdown 正文中的 L4/T4/A100 劫持！
    const dlg = await waitRuntimeSettingsDialog(5500);
    if (!dlg) {
      pressEscape();
      await sleep(300);
      return { status: "error", msg: "未能打开「更改运行时类型」弹窗，请刷新页面重试" };
    }

    const opt = await waitFind(TYPE_OPT_RE[type], 3500, dlg, true);
    const radio = findRadioForOption(opt, dlg, type);
    if (!opt && !radio) {
      dismissSafe(dlg);
      await sleep(300);
      return { status: "locked", msg: `当前账号未显示「${type}」选项` };
    }

    if (!radio) {
      dismissSafe(dlg);
      await sleep(300);
      return { status: "error", msg: `弹窗内找到「${type}」标签但未定位到对应单选框（可能 Colab 界面已改版）` };
    }

    if (isRadioDisabled(radio)) {
      dismissSafe(dlg);
      await sleep(300);
      return { status: "locked", msg: `当前账号未解锁「${type}」权限` };
    }

    const selectedOk = await selectRadioReliably(opt, radio);
    if (!selectedOk) {
      dismissSafe(dlg);
      await sleep(300);
      return { status: "error", msg: `弹窗内未能成功选中「${type}」单选框（防误保存旧卡已中止，请点「复制诊断」反馈）` };
    }
    await sleep(200);

    // A100 按策略精确切换「高 RAM」，L4 / T4 若账号已解锁高内存开关也优先开启（H100 / G4 固定高内存为 disabled）
    if (type === "A100" || type === "L4" || type === "T4") {
      const sw =
        deepAll("md-switch, [role=switch]", dlg).find((e) => !e.closest?.("#cgg-root") && isRenderedInDom(e)) ||
        (() => {
          const hrLabel = findIn(dlg, /^(高\s*RAM|High-RAM|高記憶體|ハイメモリ|고용량\s*RAM)$/i, true);
          return hrLabel ? parentOf(hrLabel)?.querySelector?.("md-switch, [role=switch], input[type=checkbox]") : null;
        })();
      if (sw && !sw.disabled && sw.getAttribute?.("aria-disabled") !== "true") {
        const isOn = Boolean(sw.selected === true || sw.checked === true || sw.hasAttribute?.("selected") || sw.getAttribute?.("aria-checked") === "true");
        const wantOn = desiredShape === "hm";
        if (isOn !== wantOn) {
          fire(sw);
          await sleep(180);
        }
      }
    }

    await sleep(220);
    const saveBtn =
      dlg.querySelector?.('md-filled-button[value="ok"], [dialogaction="ok"]') ||
      findIn(dlg, /^(保存|儲存|Save|保存する|저장)$/i, true);
    if (!saveBtn) {
      dismissSafe(dlg);
      return { status: "error", msg: "弹窗中未找到「保存 / Save」按钮" };
    }
    const saveTarget = clickable(saveBtn);
    try { saveTarget.scrollIntoView?.({ block: "nearest" }); } catch {}
    fire(saveTarget);
    await sleep(700);

    // 若切换触发会话警告确认框且属于本脚本管控范围，自动点「确定」消除，避免弹窗堆积
    for (let k = 0; k < 3; k++) {
      const warn = activeDialogs().find(
        (d) =>
          d.classList?.contains("dismiss-runtime-warning") ||
          /更改运行时属性可能会终止当前会话|Changing runtime attributes/i.test(textOf(d))
      );
      if (!warn) break;
      if (connState() === "disconnected" && !inspectBridge()?.current?.managedId) {
        confirmWarningDialog(warn);
        await sleep(500);
      } else {
        break;
      }
    }
    await sleep(400);
    return { status: "ok" };
  }

  function clickConnect() {
    const b = document.querySelector("colab-connect-button");
    if (!b) return false;
    const inner = b.shadowRoot && b.shadowRoot.querySelector("#connect, colab-toolbar-button, button, [role=button]");
    fire(inner || b);
    return true;
  }

  async function disconnectAndDelete(expectedLowTier = "", opts = {}) {
    if (connState() === "disconnected") return { ok: true };

    const allowLowVramA100 = Boolean(
      opts &&
        opts.allowLowVramA100 === true &&
        prefs.a100Min80GB === true &&
        normalizeModel(expectedLowTier) === "A100" &&
        Number(opts.observedVramGiB) >= 10 &&
        Number(opts.observedVramGiB) < 60
    );

    if (!allowLowVramA100) {
      if (!canAutoRelease(expectedLowTier)) {
        return {
          ok: false,
          blocked: true,
          actualModel: expectedLowTier || "",
          reason: `删卡白名单拦截：${expectedLowTier || "未确认型号"} 不在允许自动释放的低配列表中`,
        };
      }

      const highSignal = detectAnyProtectedSignal();
      if (highSignal) {
        return {
          ok: false,
          blocked: true,
          actualModel: highSignal,
          reason: `硬核拦截：检测到高配卡信号 ${highSignal}，禁止自动删除！`,
        };
      }
    }

    const direct = await bridgeAction(
      "unassignCurrent",
      {
        expectedLowTier,
        protectedModels: prefs.rotation,
        allowLowVramA100,
        observedVramGiB: Number(opts.observedVramGiB || 0),
      },
      8000
    );
    if (direct.blocked) {
      return {
        ok: false,
        blocked: true,
        actualModel: direct.actualModel || "",
        reason: direct.reason || "MAIN 世界守卫拦截自动删除",
      };
    }
    if (direct.ok) {
      for (let i = 0; i < 12; i++) {
        if (connState() === "disconnected") return { ok: true };
        await sleep(300);
      }
      return { ok: connState() === "disconnected", blocked: false };
    }

    // 仅当 kernel API 不可用且 UI 明确显示为低配卡且无任何高配信号时，才允许回退菜单删除（残血 A100 严禁盲走菜单回退）
    const recheckGpu = assignedGpu(false);
    if (!allowLowVramA100 && direct.error === "no_kernel_api" && canAutoRelease(recheckGpu) && !detectAnyProtectedSignal()) {
      const r = await openRuntimeMenuItem(DISCONNECT_DELETE_RE);
      if (r !== "ok") return { ok: false, blocked: false, reason: r };
      const yes = await waitFind(/^(是|确定|Yes|OK)$/i, 4000);
      if (yes) fire(clickable(yes));
      await sleep(1800);
      return { ok: true };
    }
    return { ok: false, blocked: true, actualModel: recheckGpu, reason: `未获 kernel 安全确认 (${direct.error || "failed"})，拒绝盲删` };
  }

  // ---------------- 核心抢卡与看护状态机（含防系统休眠 WakeLock + 防冻结 WebLocks） ----------------
  let wakeSentinel = null;
  let webLockRelease = null;
  let wantProtection = false;

  async function syncWakeAndWebLocks(protect) {
    wantProtection = Boolean(protect);
    if (protect) {
      if (!webLockRelease && navigator.locks?.request) {
        try {
          navigator.locks.request("cgg_active_grab_lock", () => new Promise((res) => { webLockRelease = res; })).catch(() => {});
        } catch {}
      }
      if (!wakeSentinel && navigator.wakeLock?.request && document.visibilityState === "visible") {
        try {
          const s = await navigator.wakeLock.request("screen");
          wakeSentinel = s;
          s.addEventListener?.("release", () => { if (wakeSentinel === s) wakeSentinel = null; });
        } catch {}
      }
    } else {
      if (webLockRelease) {
        const r = webLockRelease;
        webLockRelease = null;
        try { r(); } catch {}
      }
      if (wakeSentinel) {
        const s = wakeSentinel;
        wakeSentinel = null;
        try { await s.release(); } catch {}
      }
    }
  }
  window.__cggReleaseWakeLock = () => syncWakeAndWebLocks(false);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && wantProtection && window.__colabGpuGrabberVer === CURRENT_VER) {
      syncWakeAndWebLocks(true);
    }
  });

  function setTabProtection(protect) {
    sendExtMsg({ type: "protectTab", discardable: !protect });
    syncWakeAndWebLocks(protect);
  }

  function pauseGrab(reason, sticky = true) {
    setGuard("off");
    S.running = false;
    S.watching = false;
    S.scheduledStartAt = 0;
    S.nextAt = 0;
    sendExtMsg({ type: "clearAlarms", kind: "start" });
    saveSession();
    setTabProtection(Boolean(S.autoStopAt > Date.now()));
    setTitle("⏸暂停");
    addLog(`⏸ 已暂停：${reason}`);
    notify("GPU 抢卡已暂停", reason, sticky, 440);
    if (/人机验证|captcha|计算单元|配额|quota|占卡|活跃高配卡/i.test(reason)) {
      sendWebhookAlert("alert", "⚠️ Colab 抢卡已暂停（需关注）", reason).catch(() => {});
    }
  }

  function stopAll(reason = "已手动停止", clearAutoStop = false) {
    setGuard("off");
    S.running = false;
    S.watching = false;
    S.scheduledStartAt = 0;
    S.nextAt = 0;
    sendExtMsg({ type: "clearAlarms", kind: "start" });
    if (clearAutoStop) {
      S.autoStopAt = 0;
      S.autoStopWarned = false;
      S.idleSince = 0;
      sendExtMsg({ type: "clearAlarms", kind: "stop" });
      sendExtMsg({ type: "clearAlarms", kind: "stop_warn" });
    }
    saveSession();
    setTabProtection(Boolean(S.autoStopAt > Date.now()));
    document.title = baseTitle();
    addLog(`⏹ ${reason}`);
  }

  // 跨刷新持久化追踪实例真实启动时刻，确保 24 小时到期续抢判定不因中途刷新网页丢失时长
  function syncVmBirthTime() {
    const now = Date.now();
    const br = inspectBridge();
    const curId = br?.current?.managedId || br?.net?.lastAssignOk?.managedId || S.grabbedManagedId || "";
    if (!curId) return S.grabbedAt || now;
    if (S.grabbedManagedId !== curId) {
      S.grabbedManagedId = curId;
      saveSession();
    }
    try {
      const map = JSON.parse(localStorage.getItem(VM_BIRTH_KEY) || "{}");
      if (!map[curId]) {
        map[curId] = S.grabbedAt || now;
        const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 12);
        localStorage.setItem(VM_BIRTH_KEY, JSON.stringify(Object.fromEntries(entries)));
      }
      const birth = Number(map[curId]) || S.grabbedAt || now;
      if (!S.grabbedAt || birth < S.grabbedAt) {
        S.grabbedAt = birth;
        saveSession();
      }
      return birth;
    } catch {
      return S.grabbedAt || now;
    }
  }

  // ---------------- Gen 3: 双向智能定时系统 & 一键启动自动执行引擎 ----------------
  function resolveClockTargetMs(hhmm) {
    const m = String(hhmm || "07:30").trim().match(/^(\d{1,2}):(\d{2})$/);
    const hh = m ? Math.min(23, Math.max(0, Number(m[1]))) : 7;
    const mm = m ? Math.min(59, Math.max(0, Number(m[2]))) : 30;
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    let tomorrow = false;
    if (target.getTime() <= Date.now() + 3000) {
      target.setDate(target.getDate() + 1);
      tomorrow = true;
    }
    const pad = (n) => String(n).padStart(2, "0");
    return {
      ms: target.getTime(),
      label: `${tomorrow ? "次日" : "今日"} ${pad(hh)}:${pad(mm)}`,
      hhmm: `${pad(hh)}:${pad(mm)}`,
    };
  }

  function formatCountdown(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  function armAutoStopFromPrefs(reasonPrefix = "定时关卡") {
    if (!prefs.autoStopEnabled) {
      cancelAutoStop(false);
      return;
    }
    if (prefs.autoStopMode === "idle") {
      const idleMin = Math.min(240, Math.max(3, Math.floor(Number(prefs.autoStopIdleMin) || 15)));
      S.idleSince = anyCellBusy() ? 0 : Date.now();
      S.autoStopAt = 0;
      S.autoStopWarned = false;
      sendExtMsg({ type: "clearAlarms", kind: "stop" });
      sendExtMsg({ type: "clearAlarms", kind: "stop_warn" });
      saveSession();
      setTabProtection(true);
      addLog(`🛑 [${reasonPrefix}] 已启用任务空闲自动关卡：全部单元格空闲满 ${idleMin} 分钟后自动停卡（含 60s 预警）`);
      return;
    }
    let targetMs = 0;
    let desc = "";
    if (prefs.autoStopMode === "clock") {
      const r = resolveClockTargetMs(prefs.autoStopClock);
      targetMs = r.ms;
      desc = r.label;
    } else {
      const hrs = Math.min(23.5, Math.max(0.1, Number(prefs.autoStopHours) || 3));
      targetMs = Date.now() + Math.round(hrs * 3600000);
      desc = `${hrs} 小时后 (${new Date(targetMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`;
    }
    S.idleSince = 0;
    S.autoStopAt = targetMs;
    S.autoStopWarned = false;
    saveSession();
    setTabProtection(true);
    sendExtMsg({ type: "setAlarm", kind: "stop", when: targetMs });
    if (targetMs - 60000 > Date.now()) {
      sendExtMsg({ type: "setAlarm", kind: "stop_warn", when: targetMs - 60000 });
    }
    addLog(`🛑 [${reasonPrefix}] 已排期自动关卡停费：${desc}`);
  }

  function cancelAutoStop(logIt = true) {
    const had = S.autoStopAt > 0 || S.idleSince > 0;
    S.autoStopAt = 0;
    S.autoStopWarned = false;
    S.idleSince = 0;
    sendExtMsg({ type: "clearAlarms", kind: "stop" });
    sendExtMsg({ type: "clearAlarms", kind: "stop_warn" });
    saveSession();
    const warnBox = document.getElementById("cgg-stop-warn-box");
    if (warnBox) warnBox.style.display = "none";
    if (had && logIt) {
      addLog("🛑 已取消当前定时/空闲自动关卡计划（实例继续保留运行）");
    }
    render();
  }

  let shuttingDownBusy = false;
  async function executeScheduledShutdown() {
    if (shuttingDownBusy) return;
    shuttingDownBusy = true;
    try {
      const targetAt = S.autoStopAt;
      S.autoStopAt = 0;
      S.autoStopWarned = false;
      S.idleSince = 0;
      S.running = false;
      S.watching = false;
      S.scheduledStartAt = 0;
      sendExtMsg({ type: "clearAlarms" });
      saveSession();
      const warnBox = document.getElementById("cgg-stop-warn-box");
      if (warnBox) warnBox.style.display = "none";

      if (connState() !== "connected" && connState() !== "connecting") {
        addLog("🛑 [定时关卡] 到达设定时间，当前无连接中的运行时，已完成停机核验");
        setTabProtection(false);
        return;
      }

      addLog("🛑 [定时关卡] 到达设定时间，正在安全中断任务并释放 GPU 实例以停止计费…");
      const res = await bridgeAction("scheduledShutdown", { confirmScheduled: true }, 12000);
      if (res?.ok) {
        S.grabbedGpu = "";
        S.grabbedManagedId = "";
        S.weConnected = false;
        saveSession();
        setTabProtection(false);
        setTitle("🛑定时已关卡");
        addLog(`✅ [定时关卡] 已安全断开并销毁实例 (${res.releasedManagedId || "当前会话"})，计费已清零！`);
        const stopMsg = `到达预设关卡时间 (${new Date(targetAt || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})，GPU 实例已安全释放，不再消耗计算单元。`;
        notify("🛑 已按定时计划自动关卡停费", stopMsg, true, [523, 392]);
        sendWebhookAlert("stopped", "🛑 Colab 已定时自动关卡停费", stopMsg).catch(() => {});
      } else {
        addLog(`⚠️ [定时关卡] 自动释放返回异常 (${res?.error || "未知"})，请手动检查「断开连接并删除运行时」`);
        notify("⚠️ 定时关卡需手动确认", "自动释放接口未返回成功，请检查 Colab 页面会话状态。", true, 440);
        sendWebhookAlert("alert", "⚠️ Colab 定时关卡需手动确认", `自动释放返回异常: ${res?.error || "未知"}`).catch(() => {});
      }
    } finally {
      shuttingDownBusy = false;
      render();
    }
  }

  let autoRunWindowUntil = 0;
  async function triggerAutoRunNotebook(mode, sourceLabel = "抢到自动执行") {
    const m = String(mode || "none");
    if (m === "none") return;
    const modeNames = {
      all: "全部运行 (Run All Cells)",
      first: "运行第 1 个代码单元格",
      keepalive: "自动注入并运行防闲置保活单元格",
    };
    autoRunWindowUntil = Date.now() + 20000;
    addLog(`🚀 [${sourceLabel}] 正在等待内核就绪并触发「${modeNames[m] || m}」…`);
    await sleep(2400);
    const b = blocker();
    if (b && b.kind === "benign_notice") {
      dismissSafe(b.el);
      await sleep(350);
    } else if (b && b.kind === "untrusted_notebook" && Date.now() < autoRunWindowUntil) {
      if (confirmUntrustedDialog(b.el)) {
        addLog("✅ 已自动放行「不受信任笔记本 · 仍然运行」确认框");
        await sleep(350);
      }
    }
    const res = await bridgeAction("runNotebook", { mode: m, keepaliveCode: KEEPALIVE_SNIPPET }, 9000);
    if (res?.ok) {
      addLog(`✅ [${sourceLabel}] 已成功启动「${modeNames[m] || m}」！`);
      // 触发运行后短窗口监听 Colab「并非由 Google 编写 — 仍然运行 (Run anyway)」弹窗并自动放行（严格跳过验证码）
      for (let i = 0; i < 12 && Date.now() < autoRunWindowUntil; i++) {
        await sleep(420);
        const pop = blocker();
        if (!pop) continue;
        if (pop.kind === "untrusted_notebook") {
          if (confirmUntrustedDialog(pop.el)) {
            addLog("✅ 已自动放行「不受信任笔记本 · 仍然运行 (Run anyway)」弹窗");
          }
          break;
        }
        if (pop.kind === "benign_notice") {
          dismissSafe(pop.el);
        }
        if (pop.kind === "captcha" || pop.kind === "quota") break;
      }
    } else {
      addLog(`⚠️ [${sourceLabel}] 触发未成功 (${res?.error || "未找到可执行代码格"})，可手动点击单元格运行`);
    }
  }

  function onGrabSuccess(gpu) {
    setGuard("off");
    S.running = false;
    S.scheduledStartAt = 0;
    S.nextAt = 0;
    S.consecEmptyRounds = 0;
    S.consecRateLimit = 0;
    S.lastErrorKind = "none";
    S.cardMissStreak = {};
    S.wsDetached = false;
    S.wsDetachedLogged = false;
    S.idleSince = 0;
    S.grabbedGpu = gpu;
    S.grabbedManagedId = "";
    S.grabbedAt = Date.now();
    S.idleReminded = false;
    S.watching = Boolean(prefs.idleWatch || prefs.autoRegrab24h);
    const curId = syncVmBirthTime();
    recordAttemptOutcome(gpu, true);
    saveSession();
    setTabProtection(true);

    const focusWin = Boolean(prefs.focusOnGrab);
    setTitle(`🎉✅${gpu}`);
    addLog(`🎉 第 ${S.attempt} 次尝试成功抢到 ${gpu}！（已连接并开始计费${focusWin ? " · 已触发窗口置顶提醒" : ""}）`);

    if (prefs.autoStopEnabled) {
      armAutoStopFromPrefs("抢到卡自动排期");
    }

    const autoMode = prefs.autoRunMode || "none";
    const autoNote =
      autoMode !== "none"
        ? "正在为您自动启动笔记本代码任务！"
        : prefs.autoRegrab24h
          ? "已开启 24h 到期自动续抢。"
          : "可在面板一键启动笔记本任务或复制保活代码。";

    notify(
      `🎉 已抢到 ${gpu}！点击立即使用`,
      `Colab ${gpu} 运行时已就绪。${autoNote}`,
      true,
      [587, 784, 1047],
      true
    );
    const uiInfo = inspectBridge()?.net?.userInfo;
    const stopHint = S.autoStopAt > Date.now()
      ? `｜自动关卡: ${new Date(S.autoStopAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
      : "";
    const cuHint = uiInfo?.cu != null ? `｜余 ${uiInfo.cu.toFixed(1)} CU` : "";
    sendWebhookAlert(
      "grabbed",
      `🎉 已抢到 Colab ${gpu}！`,
      `第 ${S.attempt} 次尝试命中 ${gpu}${cuHint}${stopHint}。${autoNote}`,
      { gpu }
    ).catch(() => {});
    sendExtMsg({ type: "grabbed", gpu, focusWindow: focusWin });
    if (focusWin && !IS_EXT) {
      try { window.focus(); } catch {}
    }

    if (autoMode !== "none") {
      const runKey = `${curId || gpu}_${S.grabbedAt}`;
      if (S.autoRunTriggeredFor !== runKey) {
        S.autoRunTriggeredFor = runKey;
        saveSession();
        triggerAutoRunNotebook(autoMode, "抢到卡自动启动").catch(() => {});
      }
    }
  }

  async function abortColabLoopToCooldown() {
    setGuard("cooldown");
    await bridgeAction("abortConnecting", {}, 1500);
  }

  function scheduleNext(reloadPage) {
    setGuard("cooldown");
    let baseMin = prefs.intervalMin;
    let modeNote = "";
    if (S.lastErrorKind === "rate_limit") {
      baseMin = Math.min(8, 1.5 * Math.pow(2, Math.max(0, (S.consecRateLimit || 1) - 1)));
      modeNote = ` [限频指数退避 #${S.consecRateLimit || 1}]`;
    } else if (S.lastErrorKind === "server_err") {
      baseMin = Math.max(prefs.intervalMin, 1.0);
      modeNote = " [服务端抖动退避]";
    } else if ((S.consecEmptyRounds || 0) >= 15) {
      baseMin = Math.min(3.0, Math.max(prefs.intervalMin * 2.5, 1.2));
      modeNote = ` [连续${S.consecEmptyRounds}轮空窗·低频防风控巡航]`;
    }
    const ms = baseMin * 60000 * (0.8 + Math.random() * 0.4); // ±20% 随机抖动
    S.nextAt = Date.now() + ms;
    if (S.lastErrorKind !== "rate_limit") S.lastErrorKind = "none";
    saveSession();
    setTitle(modeNote ? "🛡️退避等待" : "💤等待中");
    const canReload = Boolean(reloadPage && IS_EXT);
    addLog(`本轮暂无库存${modeNote}，等待 ${(ms / 60000).toFixed(1)} 分钟后开启下一轮${canReload ? "（即将干净刷新）" : ""}…`);
    if (canReload) setTimeout(() => location.reload(), 1500);
  }

  // 清除页面上的无害或积压确认弹窗（绝不自动点验证码或配额框）
  async function handlePopup(b) {
    if (!b) return "none";
    if (b.kind === "captcha" || b.kind === "quota") {
      pauseGrab(b.text);
      return "paused";
    }
    if (b.kind === "untrusted_notebook") {
      if (Date.now() < autoRunWindowUntil && confirmUntrustedDialog(b.el)) {
        addLog("✅ 已自动放行「不受信任笔记本 · 仍然运行」确认框");
        await sleep(300);
        return "cleared";
      }
      pauseGrab("发现不受信任笔记本运行提示框，请手动确认是否运行");
      return "paused";
    }
    if (b.kind === "too_many_sessions") {
      dismissSafe(b.el);
      pauseGrab("账号已有其它活跃会话占满配额，请先在「代码执行程序 → 管理会话」释放后再抢");
      return "paused";
    }
    if (b.kind === "benign_notice" || b.kind === "max_lifetime" || b.kind === "idle_disconnect") {
      dismissSafe(b.el);
      await sleep(300);
      return "cleared";
    }
    if (b.kind === "runtime_warning") {
      if (connState() === "disconnected" && !inspectBridge()?.current?.managedId) {
        confirmWarningDialog(b.el);
        await sleep(400);
        return "cleared";
      }
      pauseGrab("发现运行时切换确认弹窗，为保护现有任务已暂停");
      return "paused";
    }
    if (b.kind === "unavailable") {
      dismissSafe(b.el);
      await sleep(300);
      return "unavailable";
    }
    if (b.kind === "unknown") {
      pauseGrab(`发现未识别弹窗：${b.text}`);
      return "paused";
    }
    dismissSafe(b.el);
    await sleep(300);
    return "cleared";
  }

  // 构建本轮尝试队列（支持 A100 双内存池 + v3.2.1 按轮动态热池聚焦：避免 A100 双试双倍累加，锚定高概率主力卡每轮必抢，稀缺冷卡每 3 轮探 1 次）
  const HOT_POOL_COLD_STREAK = 12;
  const HOT_POOL_PROBE_EVERY = 3;
  const AVAILABILITY_PRIORITY = { T4: 5, L4: 4, A100: 3, G4: 2, H100: 1 };
  const roundHotTypes = new Set();

  function markCardPoolHot(type) {
    if (!type) return;
    roundHotTypes.add(type);
    if (!S.cardMissStreak || typeof S.cardMissStreak !== "object") S.cardMissStreak = {};
    S.cardMissStreak[type] = 0;
    saveSession();
  }

  function pickHotPoolAnchor(unlocked, streaks) {
    if (!unlocked.length) return "";
    const histByGpu = summarizeHitHistory().byGpu || {};
    let best = unlocked[0];
    let bestScore = -Infinity;
    for (const t of unlocked) {
      const miss = Number(streaks[t]) || 0;
      const gStat = histByGpu[t] || { hits: 0, total: 0 };
      const hitRate = gStat.total > 0 ? gStat.hits / gStat.total : 0;
      const avail = AVAILABILITY_PRIORITY[t] || 0;
      // 优先连续空窗轮数更少 → 其次 7 天真实命中率更高 → 再次池子库存充裕度更高（如 A100 优于 H100）
      const score = -miss * 1000 + hitRate * 100 + (gStat.hits > 0 ? 20 : 0) + avail;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  function buildRoundTasks(roundNum = S.round || 1) {
    const unlocked = prefs.rotation.filter((t) => !S.lockedTypes.includes(t));
    const streaks = S.cardMissStreak || {};
    let activeTypes = unlocked;
    const cooledTypes = [];

    if (prefs.hotPoolFocus && unlocked.length >= 2) {
      const anchorType = pickHotPoolAnchor(unlocked, streaks);
      const kept = [];
      for (const t of unlocked) {
        const st = Number(streaks[t]) || 0;
        const isCold = t !== anchorType && st >= HOT_POOL_COLD_STREAK;
        if (isCold && roundNum % HOT_POOL_PROBE_EVERY !== 0) {
          cooledTypes.push({ type: t, streak: st });
        } else {
          kept.push(t);
        }
      }
      if (kept.length > 0) {
        activeTypes = kept;
      }
    }

    if (cooledTypes.length > 0 && activeTypes.length < unlocked.length) {
      const desc = cooledTypes.map((c) => `${c.type}(连空${c.streak}轮)`).join("、");
      addLog(`🔥 [动态热池] ${desc} 暂降频(每${HOT_POOL_PROBE_EVERY}轮探1次)，本轮集中火力抢 ${activeTypes.join(" → ")}`);
    }

    const tasks = [];
    for (const type of activeTypes) {
      if (type === "A100") {
        const mode = prefs.a100Shape || "both";
        if (mode === "s") {
          tasks.push({ type: "A100", shape: "s", rpcShape: 1, label: "A100(标准RAM)" });
        } else if (mode === "hm") {
          tasks.push({ type: "A100", shape: "hm", rpcShape: 2, label: "A100(高RAM)" });
        } else {
          tasks.push({ type: "A100", shape: "s", rpcShape: 1, label: "A100(标准RAM)" });
          tasks.push({ type: "A100", shape: "hm", rpcShape: 2, label: "A100(高RAM)" });
        }
      } else if (type === "L4" || type === "T4") {
        // L4 / T4 允许高 RAM 缺货时自动回退标准 RAM（rpcShape=0 仅校验卡型，不死锁内存规格）
        tasks.push({ type, shape: "hm", rpcShape: 0, label: type });
      } else {
        tasks.push({ type, shape: "hm", rpcShape: 1, label: type });
      }
    }
    return tasks;
  }

  // 超时/轮前“迟到孤儿卡”静默对账：认领压线命中的目标高配卡，或清理后台残留未勾选低配卡
  async function reconcileOrphanSessions(contextLabel = "孤儿卡对账") {
    const direct = await bridgeAction("listSessions", {}, 4000);
    if (!direct?.ok || !Array.isArray(direct.sessions) || !direct.sessions.length) return "clean";

    const cur = direct.sessions.find((s) => s.isCurrent);
    if (cur) {
      const idModel = (cur.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i)?.[1] || "";
      const m = normalizeModel(cur.model) || normalizeModel(idModel) || (/GPU|CPU|TPU/i.test(cur.accel) ? normalizeModel(cur.accel) : "");
      if (matchesTarget(m, prefs.rotation)) {
        const vramCheck = await verifyGpuVramIfNeeded(m);
        if (!vramCheck.pass) {
          markCardPoolHot("A100");
          addLog(`🛡️ [${contextLabel}] 认领到 ${vramCheck.label}（低于 80GB 阈值），受控释放重抢…`);
          const del = await disconnectAndDelete("A100", { allowLowVramA100: true, observedVramGiB: vramCheck.vramGiB });
          if (del?.blocked) {
            pauseGrab(del.reason || "显存校验释放被守卫拦截，已暂停保护");
            return "paused";
          }
          S.weConnected = false;
          saveSession();
          return "released";
        }
        addLog(`🎯 [${contextLabel}] 捕获压线分配成功的目标卡 ${vramCheck.label}，立即认领！`);
        onGrabSuccess(vramCheck.label);
        return "grabbed";
      }
      if (isProtectedHighTier(m)) {
        pauseGrab(`[${contextLabel}] 检测到本页存在高配稀缺卡 ${m}，已保留并暂停保护`);
        return "paused";
      }
      if (S.weConnected && canAutoRelease(m)) {
        addLog(`🧹 [${contextLabel}] 清理本页迟到残留低配卡 ${m}…`);
        const del = await disconnectAndDelete(m);
        if (del?.blocked) {
          if (matchesTarget(del.actualModel, prefs.rotation)) {
            onGrabSuccess(del.actualModel);
            return "grabbed";
          }
          pauseGrab(del.reason || "孤儿卡释放被守卫拦截，已暂停保护");
          return "paused";
        }
        S.weConnected = false;
        saveSession();
        return "released";
      }
    }

    const otherHigh = direct.sessions.find((s) => {
      if (s.isCurrent) return false;
      const idModel = (s.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i)?.[1] || "";
      const m = normalizeModel(s.model) || normalizeModel(idModel);
      return matchesTarget(m, ["H100", "G4", "A100"]);
    });
    if (otherHigh) {
      const m = normalizeModel(otherHigh.model) || normalizeModel(otherHigh.managedId) || otherHigh.accel;
      pauseGrab(`[${contextLabel}] 检测到同账号「${otherHigh.title || "其它笔记本"}」已占卡 (${m})，已暂停防止无效刷接口`);
      return "paused";
    }
    return "clean";
  }

  // 单卡连接监测：返回 "grabbed" | "paused" | "stopped" | "next_card" | "abort_round"
  async function trySingleCard(task) {
    const { type, shape, rpcShape, label } = task;
    if (!S.running) return "stopped";
    if (!unlimited() && S.attempt >= prefs.maxAttempts) {
      setGuard("off");
      S.running = false;
      saveSession();
      document.title = baseTitle();
      addLog(`已达最大尝试次数 (${prefs.maxAttempts})，停止抢卡`);
      notify("Colab 抢卡结束", `已尝试 ${S.attempt} 次仍未抢到目标卡，建议稍后再试。`, false);
      return "stopped";
    }

    for (let k = 0; k < 3; k++) {
      const b0 = blocker();
      if (!b0) break;
      const res = await handlePopup(b0);
      if (res === "paused") return "paused";
    }

    // 开连前再次确保当前页没有残留的非目标运行时（例如 L4/T4）
    if (connState() === "connected") {
      const gpu = await confirmAssignedGpu(6000);
      if (matchesTarget(gpu, prefs.rotation)) {
        onGrabSuccess(gpu);
        return "grabbed";
      }
      if (isProtectedHighTier(gpu)) {
        pauseGrab(`当前页面已连接高配稀缺卡 ${gpu}，为保护资产绝不自动删除`);
        return "paused";
      }
      if (!S.weConnected || !canAutoRelease(gpu)) {
        pauseGrab(`当前页面已连接 ${gpu || "未确认型号运行时"}，为保护现有/高配任务不会自动删除，请先手动确认或断开`);
        return "paused";
      }
      addLog(`🧹 释放残留的非目标卡 ${gpu}…`);
      const del = await disconnectAndDelete(gpu);
      if (del?.blocked) {
        if (matchesTarget(del.actualModel, prefs.rotation)) {
          onGrabSuccess(del.actualModel);
          return "grabbed";
        }
        pauseGrab(del.reason || "守卫拦截释放操作，已暂停保护");
        return "paused";
      }
      S.weConnected = false;
      saveSession();
    }

    // 若之前还处在 Colab 遗留的 connecting 状态，先复位为 disconnected 再切换卡型
    if (connState() === "connecting") {
      await abortColabLoopToCooldown();
      for (let i = 0; i < 8 && connState() === "connecting"; i++) await sleep(200);
    }

    S.attempt++;
    S.nextAt = 0;
    saveSession();
    setTitle(`⏳#${S.attempt} ${label}`);
    addLog(`第 ${attemptLabel()} 次（第 ${S.round} 轮）：尝试连接 ${label}…`);

    const sw = await setRuntimeType(type, shape);
    if (sw.status === "locked") {
      S.attempt--;
      if (!S.lockedTypes.includes(type)) S.lockedTypes.push(type);
      saveSession();
      addLog(`⚠️ ${sw.msg}，已自动跳过 ${type}`);
      return "next_card";
    }
    if (sw.status !== "ok") {
      pauseGrab(`切换到 ${label} 失败：${sw.msg}`);
      return "paused";
    }

    // 开启精确拦截守卫：仅允许本次目标型号与规格，拦截 Colab 后台擅自回退 L4 / T4
    setGuard("grab", type, rpcShape);
    if (connState() === "connecting") {
      await bridgeAction("abortConnecting", {}, 1200);
      await sleep(200);
    }

    if (connState() !== "connecting" && connState() !== "connected") {
      if (!clickConnect()) {
        pauseGrab("未找到右上角「连接 / Connect」按钮");
        return "paused";
      }
    }
    S.weConnected = true;
    S.stats[label] = (S.stats[label] || 0) + 1;
    saveSession();

    const start = Date.now();
    let sawConnecting = connState() === "connecting";

    while (S.running && Date.now() - start < prefs.waitSec * 1000) {
      await sleep(1100);
      const st = connState();
      if (st === "connecting") sawConnecting = true;

      const b = blocker();
      if (b) {
        const pr = await handlePopup(b);
        if (pr === "paused") return "paused";
        if (pr === "unavailable") {
          addLog(`${label} 当前无可用库存`);
          await abortColabLoopToCooldown();
          return "next_card";
        }
      }

      if (st === "connected") {
        const gpu = await confirmAssignedGpu(9000);
        if (matchesTarget(gpu, prefs.rotation)) {
          const vramCheck = await verifyGpuVramIfNeeded(gpu);
          if (!vramCheck.pass) {
            recordAttemptOutcome(type, false);
            markCardPoolHot("A100");
            addLog(`🛡️ 抽到 40GB 残血 A100 (${vramCheck.vramGiB}GB < 80GB 阈值)，走受控令牌释放重抢…`);
            const del = await disconnectAndDelete("A100", {
              allowLowVramA100: true,
              observedVramGiB: vramCheck.vramGiB,
            });
            if (del?.blocked) {
              pauseGrab(del.reason || "低显存 A100 释放被守卫拦截，已暂停保护");
              return "paused";
            }
            S.weConnected = false;
            saveSession();
            return "next_card";
          }
          onGrabSuccess(vramCheck.label);
          return "grabbed";
        }
        if (isProtectedHighTier(gpu)) {
          pauseGrab(`⚠️ 意外连接高配卡 ${gpu}（未在目标列表），已强制保留并暂停防误删`);
          return "paused";
        }
        if (!canAutoRelease(gpu)) {
          pauseGrab(`⚠️ ${label} 已连接但未确认具体 GPU 型号 (${gpu || "未知"})，为防误删高配卡已暂停，请手动确认`);
          return "paused";
        }
        recordAttemptOutcome(type, false);
        addLog(`🛡️ ${label} 确认为降级卡 ${gpu}，立即断开释放避免扣费…`);
        const del = await disconnectAndDelete(gpu);
        if (del?.blocked) {
          if (matchesTarget(del.actualModel, prefs.rotation)) {
            onGrabSuccess(del.actualModel);
            return "grabbed";
          }
          pauseGrab(del.reason || "守卫拦截释放操作，已暂停保护");
          return "paused";
        }
        S.weConnected = false;
        saveSession();
        return "next_card";
      }

      const br = inspectBridge();
      const fail = br?.net?.lastAssignFail;
      if (fail && fail.at >= start) {
        const ui = br?.net?.userInfo;
        const codeText = fail.code != null ? `AssignFailure [${fail.code}]` : `HTTP ${fail.status}`;
        await abortColabLoopToCooldown();
        recordAttemptOutcome(type, false);

        if (fail.isRateLimit || fail.status === 429) {
          S.consecRateLimit = (S.consecRateLimit || 0) + 1;
          S.lastErrorKind = "rate_limit";
          saveSession();
          addLog(`🛡️ ${label} 触发后端限频 (${codeText})，立刻终止本轮进入指数退避防风控`);
          return "abort_round";
        }
        if (fail.isServerErr || fail.status >= 500) {
          S.lastErrorKind = "server_err";
          saveSession();
          addLog(`⚠️ ${label} 后端临时错误 (${codeText})，切换下一步并在轮末适度退避`);
          return "next_card";
        }
        if (fail.isBadRequest) {
          S.lastErrorKind = "bad_shape";
          saveSession();
          addLog(`⚠️ ${label} 规格参数被拒 (${codeText})，自动跳过进入下一步`);
          return "next_card";
        }

        S.consecRateLimit = 0;
        if (fail.code === 4 && ui && (ui.activeCount > 0 || ui.burnRate >= 8)) {
          addLog(`⚠️ ${label} 返回 ${codeText}，且账号正消耗 ${ui.burnRate} CU/h，正在复检号内活跃卡…`);
          const chk = await checkAccountSessions();
          if (chk.ok && chk.sessions.length) {
            const high = chk.sessions.find((s) => matchesTarget(normalizeModel(s.model) || s.managedId, ["H100", "G4", "A100"]));
            if (high) {
              if (high.isCurrent) {
                const highModel = normalizeModel(high.model);
                const vramCheck = await verifyGpuVramIfNeeded(highModel);
                if (vramCheck.pass) {
                  onGrabSuccess(vramCheck.label);
                  return "grabbed";
                }
              }
              const lbl = `${normalizeModel(high.model) || high.accel}${high.shape === "hm" ? " 高RAM" : ""}`;
              pauseGrab(`后端返回 ${codeText}：号内「${high.title || "未知笔记本"}」正占着 ${lbl}，请先释放后再抢`);
              return "paused";
            }
          }
        }
        addLog(`${label} 后端返回 ${codeText}（暂无可用库存），立即切换下一步`);
        return "next_card";
      }

      // 若拦截守卫已阻断了 Colab 内部的降级回退，页面会瞬间退回 disconnected
      const blk = br?.net?.lastBlocked;
      if (blk && blk.at >= start && blk.at > lastBlockedReportedAt) {
        lastBlockedReportedAt = blk.at;
        addLog(`🛡️ ${blk.reason}`);
      }

      if (sawConnecting && Date.now() - start > 5000 && st === "disconnected") {
        await sleep(900);
        const bAfter = blocker();
        if (!bAfter && connState() === "disconnected") {
          addLog(`${label} 分配未成功（已拦截回退并复位）`);
          return "next_card";
        }
      }
    }

    if (!S.running) return "stopped";
    // 超时截断前先复核是否恰在压线时刻连上或收到高配分配成功包，避免误弃已到手的卡
    const lateBr = inspectBridge();
    const lateOk = lateBr?.net?.lastHighTierAssign?.at >= start ? lateBr.net.lastHighTierAssign : lateBr?.net?.lastAssignOk;
    if (connState() === "connected" || (lateOk && lateOk.at >= start && matchesTarget(normalizeModel(lateOk.model || lateOk.managedId), prefs.rotation))) {
      for (let i = 0; i < 6 && connState() !== "connected"; i++) await sleep(900);
      if (connState() === "connected") {
        const lateGpu = await confirmAssignedGpu(8000);
        if (matchesTarget(lateGpu, prefs.rotation)) {
          const vramCheck = await verifyGpuVramIfNeeded(lateGpu);
          if (vramCheck.pass) {
            onGrabSuccess(vramCheck.label);
            return "grabbed";
          }
          markCardPoolHot("A100");
          addLog(`🛡️ 超时压线捕获 40GB 残血 A100，走受控令牌释放重抢…`);
          await disconnectAndDelete("A100", { allowLowVramA100: true, observedVramGiB: vramCheck.vramGiB });
          S.weConnected = false;
          saveSession();
          return "next_card";
        }
        if (isProtectedHighTier(lateGpu) || !canAutoRelease(lateGpu)) {
          pauseGrab(`超时前检测到连接 ${lateGpu || "未知GPU"}，已暂停保护`);
          return "paused";
        }
      }
    }
    await abortColabLoopToCooldown();
    const orphanRes = await reconcileOrphanSessions("超时孤儿卡对账");
    if (orphanRes === "grabbed" || orphanRes === "paused") return orphanRes;
    recordAttemptOutcome(type, false);
    if (!sawConnecting && !(await backendReachable())) {
      S.attempt--;
      saveSession();
      addLog(`⚠️ ${label} 未发出有效分配：${NET_DOWN_MSG}（本次不计入尝试次数）`);
      return "next_card";
    }
    addLog(`${label} 在 ${prefs.waitSec} 秒内未完成分配，切换下一步`);
    return "next_card";
  }

  // 执行整轮抢卡：同轮内依次尝试所有目标卡型与规格
  async function runGrabRound() {
    if (!S.running) return;

    const readyRes = await waitReady(30000);
    if (!readyRes.ready) {
      return pauseGrab(readyRes.reason || "Colab 页面 30 秒内未就绪，请刷新页面重试");
    }

    // 清理页面上遗留的无害通知弹窗
    const bInit = blocker();
    if (bInit && bInit.kind === "benign_notice") await handlePopup(bInit);

    // 若当前已连接（例如冷却期后台接上了 L4/T4），先处理当前连接再继续
    if (connState() === "connected") {
      const curGpu = await confirmAssignedGpu(6000);
      if (matchesTarget(curGpu, prefs.rotation)) {
        return onGrabSuccess(curGpu);
      }
      if (isProtectedHighTier(curGpu)) {
        return pauseGrab(`当前页面已连接高配稀缺卡 ${curGpu}，为保护资产绝不自动删除`);
      }
      if (S.weConnected && canAutoRelease(curGpu)) {
        addLog(`🧹 发现残留非目标卡 ${curGpu}，立即断开释放…`);
        const del = await disconnectAndDelete(curGpu);
        if (del?.blocked) {
          if (matchesTarget(del.actualModel, prefs.rotation)) return onGrabSuccess(del.actualModel);
          return pauseGrab(del.reason || "守卫拦截释放操作，已暂停保护");
        }
        S.weConnected = false;
        saveSession();
      } else {
        return pauseGrab(`当前页面已连接 ${curGpu || "未确认型号运行时"}，为保护现有/高配任务不会自动删除`);
      }
    }

    const liveUi = inspectBridge()?.net?.userInfo;
    const needPreCheck = prefs.preCheckAccount && (!S.preChecked || (liveUi && liveUi.activeCount > 0));
    if (needPreCheck) {
      addLog("🔎 正在检测账号内是否已有活跃卡…");
      const res = await checkAccountSessions();
      if (!res.ok) {
        if (res.error === NET_DOWN_MSG) {
          return pauseGrab(`号内卡检测失败：${NET_DOWN_MSG}（网络恢复后再开抢）`);
        }
        addLog(`⚠️ 号内检测未完成（${res.error}），将继续尝试`);
      } else {
        S.preChecked = true;
        saveSession();
      }
      if (res.ok && res.sessions.length) {
        for (const s of res.sessions) {
          const idModel = (s.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i)?.[1] || "";
          const m = normalizeModel(s.model) || normalizeModel(idModel) || (/GPU|CPU|TPU/i.test(s.accel) ? normalizeModel(s.accel) : "");
          if (s.isCurrent) {
            if (matchesTarget(m, prefs.rotation)) return onGrabSuccess(m);
            if (isProtectedHighTier(m)) return pauseGrab(`当前页面已有高配稀缺卡 ${m}，为保护资产绝不自动删除`);
            if (S.weConnected && canAutoRelease(m)) {
              addLog(`🧹 检测到本页挂着残留 ${m || s.accel}，正在释放…`);
              const del = await disconnectAndDelete(m);
              if (del?.blocked) {
                if (matchesTarget(del.actualModel, prefs.rotation)) return onGrabSuccess(del.actualModel);
                return pauseGrab(del.reason || "守卫拦截释放操作，已暂停保护");
              }
              S.weConnected = false;
              saveSession();
            } else {
              return pauseGrab(`当前页面已有活跃运行时（${m || s.accel || "未确认型号"}），为保护任务不会自动删除`);
            }
          } else if (matchesTarget(m, ["H100", "G4", "A100"])) {
            const label = `${m || s.accel}${s.shape === "hm" ? " 高RAM" : ""}`;
            return pauseGrab(
              `检测到号内已有活跃高配卡：「${s.title || "未知笔记本"}」(${label})！同账号最多同时持有 1 张高配卡，请直接使用或先去「管理会话」释放后再抢`
            );
          }
        }
      } else if (res.ok) {
        addLog("✅ 号内检测通过：当前无其它活跃 GPU 会话，开始抢卡！");
      }
    }

    const nextRoundNum = (S.round || 0) + 1;
    const tasks = buildRoundTasks(nextRoundNum);
    if (!tasks.length) {
      return pauseGrab(`所选目标卡型（${prefs.rotation.join("/")}）在当前账号均未解锁，请检查订阅权限`);
    }

    // 第 2 轮起每轮开抢前静默对账，避免上轮迟到分配形成的后台孤儿卡阻断或白扣 CU
    if ((S.round || 0) > 0) {
      const preOrphan = await reconcileOrphanSessions("轮前孤儿卡对账");
      if (preOrphan === "grabbed" || preOrphan === "paused") return;
    }

    S.round = nextRoundNum;
    roundHotTypes.clear();
    const attemptedTypesThisRound = new Set();
    saveSession();

    let abortedByRateLimit = false;
    for (let i = 0; i < tasks.length; i++) {
      if (!S.running) return;
      const task = tasks[i];
      const outcome = await trySingleCard(task);
      if (!S.lockedTypes.includes(task.type)) {
        attemptedTypesThisRound.add(task.type);
      }
      if (outcome === "grabbed" || outcome === "paused" || outcome === "stopped") return;
      if (outcome === "abort_round") {
        abortedByRateLimit = true;
        break;
      }

      const remaining = tasks.slice(i + 1).filter((t) => !S.lockedTypes.includes(t.type));
      if (S.running && remaining.length > 0) {
        addLog(`↻ 1.2 秒后极速顺位尝试 ${remaining[0].label}…`);
        await sleep(1200);
      }
    }

    if (!S.running) return;
    const unlockedAfter = prefs.rotation.filter((t) => !S.lockedTypes.includes(t));
    if (!unlockedAfter.length) {
      return pauseGrab(`所选目标卡型（${prefs.rotation.join("/")}）在当前账号均未解锁`);
    }
    if (!abortedByRateLimit) {
      if (!S.cardMissStreak || typeof S.cardMissStreak !== "object") S.cardMissStreak = {};
      for (const t of attemptedTypesThisRound) {
        if (!roundHotTypes.has(t)) {
          S.cardMissStreak[t] = (Number(S.cardMissStreak[t]) || 0) + 1;
        }
      }
      S.consecEmptyRounds = (S.consecEmptyRounds || 0) + 1;
      saveSession();
    }
    scheduleNext(false); // v3.1 智能分级退避 + MAIN 世界防降级守卫，无需频繁刷新页面
  }

  // 冷却期哨兵：防止在途请求突然连上 L4/T4 白烧钱，或错过刚成功连上的高配卡
  let lastCooldownCheck = 0;
  async function cooldownTick() {
    if (!S.running || loopBusy || !(S.nextAt > Date.now())) return;
    const now = Date.now();
    if (now - lastCooldownCheck < 2500) return;
    lastCooldownCheck = now;

    if (connState() === "connected") {
      loopBusy = true;
      try {
        const gpu = await confirmAssignedGpu(6000);
        if (matchesTarget(gpu, prefs.rotation)) {
          const vramCheck = await verifyGpuVramIfNeeded(gpu);
          if (!vramCheck.pass) {
            addLog(`🛡️ 冷却期捕获 40GB 残血 A100，自动受控释放继续等待…`);
            await disconnectAndDelete("A100", { allowLowVramA100: true, observedVramGiB: vramCheck.vramGiB });
            S.weConnected = false;
            saveSession();
          } else {
            onGrabSuccess(vramCheck.label);
          }
        } else if (isProtectedHighTier(gpu)) {
          pauseGrab(`冷却期检测到高配稀缺卡 ${gpu}，已立即保留并暂停`);
        } else if (S.weConnected && canAutoRelease(gpu)) {
          addLog(`🛡️ 冷却期检测到意外连接降级卡 ${gpu}，立即自动释放防扣费…`);
          const del = await disconnectAndDelete(gpu);
          if (del?.blocked) {
            if (matchesTarget(del.actualModel, prefs.rotation)) onGrabSuccess(del.actualModel);
            else pauseGrab(del.reason || "守卫拦截释放操作");
          } else {
            S.weConnected = false;
            saveSession();
          }
        } else {
          pauseGrab(`冷却期检测到未确认型号运行时 (${gpu || "未知"})，为保护高配卡已暂停`);
        }
      } finally {
        loopBusy = false;
      }
    }
  }

  // 防闲置看护 + 后台 WS 假断连智能识别 + 24 小时到期自动续抢下一张
  const AUTO_REGRAB_24H_THRESHOLD_MS = 23 * 3600 * 1000; // 满 23h+ 断开或明确弹出最大时长提示时判定为 24h 到期回收
  let lastWatchCheck = 0;
  let watchProbeBusy = false;
  async function watchTick() {
    const stNow = connState();
    if (stNow === "connected" && S.wsDetached) {
      S.wsDetached = false;
      S.wsDetachedLogged = false;
      saveSession();
    }
    if (!S.watching || watchProbeBusy) return;
    const now = Date.now();
    if (now - lastWatchCheck < 15000) return;
    lastWatchCheck = now;

    const birthAt = syncVmBirthTime();
    const onlineMs = Math.max(0, now - birthAt);
    const mins = Math.max(1, Math.floor(onlineMs / 60000));
    const b = blocker();
    const st = connState();
    const isDisconnected = st === "disconnected" || (b && (b.kind === "idle_disconnect" || b.kind === "max_lifetime"));

    if (isDisconnected) {
      // P0-3：判断是「网页后台 WS 假断连（后端 GPU 仍在运行计费）」还是「真回收停机」
      const isExplicitTerminated = Boolean(b && (b.kind === "idle_disconnect" || b.kind === "max_lifetime"));
      if (!isExplicitTerminated) {
        watchProbeBusy = true;
        let backendStillAlive = false;
        try {
          const br = inspectBridge();
          const ui = br?.net?.userInfo;
          const sessRes = await bridgeAction("listSessions", {}, 3500);
          if (sessRes?.ok && Array.isArray(sessRes.sessions)) {
            if (S.grabbedManagedId) {
              backendStillAlive = sessRes.sessions.some((s) => s.managedId === S.grabbedManagedId);
            } else {
              backendStillAlive = sessRes.sessions.some((s) => s.isCurrent || isProtectedHighTier(s.model || s.managedId));
            }
          } else if (ui && ui.at && now - ui.at < 120000 && ui.activeCount > 0 && ui.burnRate >= 1) {
            backendStillAlive = true;
          }
        } finally {
          watchProbeBusy = false;
        }
        if (backendStillAlive) {
          S.wsDetached = true;
          if (!S.wsDetachedLogged) {
            S.wsDetachedLogged = true;
            addLog(`🟡 检测到浏览器标签页 WebSocket 假断连，但后端 ${S.grabbedGpu || "GPU"} 仍在正常运行计费！点击右上角「重新连接」即可无损恢复显示`);
          }
          saveSession();
          setTitle(`🟡假断连(${S.grabbedGpu || "GPU"})`);
          return;
        }
      }

      const prevGpu = S.grabbedGpu || "GPU";
      const is24hExpiry = Boolean((b && b.kind === "max_lifetime") || onlineMs >= AUTO_REGRAB_24H_THRESHOLD_MS);
      S.wsDetached = false;
      S.wsDetachedLogged = false;
      if (prefs.autoRegrab24h && is24hExpiry) {
        if (b?.el) dismissSafe(b.el);
        const hrs = (onlineMs / 3600000).toFixed(1);
        S.watching = false;
        S.running = true;
        S.grabbedGpu = "";
        S.grabbedManagedId = "";
        S.weConnected = false;
        S.preChecked = false;
        S.round = 0;
        S.attempt = 0;
        S.cardMissStreak = {};
        S.nextAt = Date.now() + 2500;
        saveSession();
        setTabProtection(true);
        setTitle("♻️24h续抢");
        addLog(`♻️ ${prevGpu} 已满 24 小时到期回收（累计在线 ${hrs} 小时），自动为您续抢下一张卡！`);
        const msg24 = `前一张卡已运行约 ${hrs} 小时到期回收，已自动开启下一轮抢卡，抢到后将再次提醒您。`;
        notify(`♻️ ${prevGpu} 24h 到期，正在自动续抢`, msg24, false, [660, 880]);
        sendWebhookAlert("watch", `♻️ ${prevGpu} 24h 到期自动续抢`, msg24).catch(() => {});
        return;
      }

      S.watching = false;
      saveSession();
      setTabProtection(false);
      setTitle("⚠️已断开");
      if (b && b.kind === "idle_disconnect") {
        addLog(`⚠️ ${prevGpu} 因闲置已断开！（在线约 ${mins} 分钟，未满 24h 不自动续抢）`);
        notify("⚠️ Colab 运行时因闲置断开", `此前抢到的 ${prevGpu} 已因闲置回收（未满 24h 未触发自动续抢）。`, true, 440);
        sendWebhookAlert("watch", `⚠️ Colab ${prevGpu} 因闲置已断开`, `共在线约 ${mins} 分钟，已停止计费。`).catch(() => {});
      } else {
        addLog(`⚠️ ${prevGpu} 已断开连接（共在线约 ${mins} 分钟，已停止计费）`);
        notify("⚠️ Colab 已断开连接", `${prevGpu} 当前已断开并停止计费。`, false, 440);
        sendWebhookAlert("watch", `⚠️ Colab ${prevGpu} 已断开连接`, `共在线约 ${mins} 分钟，已停止计费。`).catch(() => {});
      }
      return;
    }

    setTitle(`✅${S.grabbedGpu} (${mins}m)`);
    if (prefs.idleWatch && !S.idleReminded && mins >= 20 && !anyCellBusy()) {
      S.idleReminded = true;
      saveSession();
      addLog(`💡 已在线 ${mins} 分钟且无单元格运行，注意防闲置回收或及时断开停费`);
      notify(
        `💡 ${S.grabbedGpu} 已空闲连接 ${mins} 分钟`,
        "若跑后台服务，建议点面板「📋 防闲置代码」粘到单元格运行；若不用了记得断开连接并删除运行时。",
        false
      );
    }
  }

  let loopBusy = false;
  let viewCache = { at: 0, conn: "unknown", gpu: "" };
  function cachedView() {
    if (Date.now() - viewCache.at > 2000) viewCache = { at: Date.now(), conn: connState(), gpu: assignedGpu(false) };
    return viewCache;
  }

  async function waitReady(ms) {
    let triedExpand = false;
    const isNotebookPath = /\/(?:drive|github|gist|notebook|v2)\//i.test(location.pathname) || location.hash.includes("fileId");
    for (const end = Date.now() + ms; Date.now() < end; await sleep(700)) {
      const hasConn = Boolean(document.querySelector("colab-connect-button"));
      if (hasConn) {
        if (findRuntimeMenuButton() || findConnectDropdownButton()) {
          return { ready: true };
        }
        if (!triedExpand) {
          triedExpand = true;
          if (await tryExpandCollapsedHeader()) {
            return { ready: true };
          }
        }
      }
    }
    const hasConn = Boolean(document.querySelector("colab-connect-button"));
    const hasMenu = Boolean(findRuntimeMenuButton());
    const hasDrop = Boolean(findConnectDropdownButton());
    if (!hasConn && !isNotebookPath) {
      return { ready: false, reason: "当前似乎在 Colab 首页或非笔记本页面，请先打开具体的 .ipynb 笔记本再点击开始抢卡" };
    }
    if (!hasConn) {
      return { ready: false, reason: "Colab 页面 30 秒内未找到右上角连接按钮（请等待页面加载完成或刷新重试）" };
    }
    return {
      ready: false,
      reason: `Colab 页面 30 秒内未就绪（顶部菜单=${hasMenu ? "有" : "缺失"}，连接下拉=${hasDrop ? "有" : "缺失"}；如折叠了顶栏请点右上角展开后重试）`,
    };
  }

  async function manualAccountCheck() {
    if (loopBusy) return;
    loopBusy = true;
    try {
      addLog("🔎 正在检查账号内活跃会话…");
      const res = await checkAccountSessions();
      if (!res.ok) {
        addLog(`❌ 检查失败：${res.error}`);
        return;
      }
      if (!res.sessions.length) {
        addLog(`✅ 号内当前没有任何活跃运行时会话（0 张卡在线，方式：${res.via}），可放心开抢！`);
        return;
      }
      const lines = res.sessions.map((s, idx) => {
        const m = normalizeModel(s.model) || s.accel || "CPU";
        const ram = s.shape === "hm" ? " · 高RAM" : s.shape === "s" ? " · 标准RAM" : "";
        const cur = s.isCurrent ? " [当前页]" : "";
        return `  ${idx + 1}. ${s.title || "未知笔记本"} — ${m}${ram}${cur}`;
      });
      addLog(`🔎 检测到号内有 ${res.sessions.length} 个活跃会话（${res.via}）：\n${lines.join("\n")}`);
    } finally {
      loopBusy = false;
    }
  }

  function selfCheck() {
    const menu = Boolean(findRuntimeMenuButton());
    const drop = Boolean(findConnectDropdownButton());
    const btn = Boolean(document.querySelector("colab-connect-button"));
    const st = connState();
    const gpu = assignedGpu(true);
    const b = blocker();
    const br = inspectBridge();
    backendReachable().then((ok) => addLog(`${ok ? "✅" : "❌"} Colab 后端连通性：${ok ? "正常" : NET_DOWN_MSG}`));
    const delBlk = br?.net?.deleteBlockedCount || 0;
    const autoRunNames = { none: "仅连接待命", all: "自动全部运行", first: "自动运行首格", keepalive: "自动注入保活" };
    const schedInfo =
      S.scheduledStartAt > Date.now()
        ? `预约开抢(${formatCountdown(S.scheduledStartAt - Date.now())})`
        : "未预约";
    const stopInfo =
      S.autoStopAt > Date.now()
        ? `${prefs.autoStopMode === "idle" ? "空闲关卡" : "定时关卡"}(${formatCountdown(S.autoStopAt - Date.now())})`
        : prefs.autoStopEnabled
          ? prefs.autoStopMode === "idle"
            ? `任务空闲 ${prefs.autoStopIdleMin || 15}m 停卡`
            : "抢到后生效"
          : "关闭";
    const hist = summarizeHitHistory();
    const h24Rate = hist.h24.total ? `${Math.round((hist.h24.hits / hist.h24.total) * 100)}% (${hist.h24.hits}/${hist.h24.total})` : "暂无";
    const d7Rate = hist.d7.total ? `${Math.round((hist.d7.hits / hist.d7.total) * 100)}% (${hist.d7.hits}/${hist.d7.total})` : "暂无";
    const lines = [
      `${menu ? "✅" : drop ? "🟡" : "❌"} 顶部菜单/连接下拉（菜单=${menu ? "正常" : "隐藏/未见"} ｜ 连接下拉=${drop ? "可用" : "未见"}）`,
      `${btn ? "✅" : "❌"} 右上角连接按钮（状态：${st}${S.wsDetached ? " · 后端卡在线假断连" : ""}）`,
      `${st !== "connected" || gpu ? "✅" : "❌"} 当前连接型号：${gpu || (st === "connected" ? "未识别" : "未连接")}${br?.net?.lastResources?.maxVramGiB ? ` (${br.net.lastResources.maxVramGiB}GB)` : ""}`,
      `${br ? "✅" : "⚠️"} MAIN 五层硬锁守卫：已就绪（拦降级 ${br?.net?.blockedCount || 0} 次 ｜ 拦误删 ${delBlk} 次 ｜ A100仅80G=${prefs.a100Min80GB ? "开" : "关"} ｜ 热池聚焦=${prefs.hotPoolFocus ? "开" : "关"}）`,
      `🚀 Gen3.2 一键执行=${autoRunNames[prefs.autoRunMode || "none"]} ｜ ⏰ ${schedInfo} ｜ 🛑 ${stopInfo}`,
      `📊 本地命中统计：24h ${h24Rate} ｜ 7d ${d7Rate}`,
      `🔔 手机 Webhook 推送：${prefs.webhookEnabled ? `已开启 (${prefs.webhookType || "auto"})` : "关闭（默认）"} ｜ 🔗 隧道同步：${prefs.tunnelSyncEnabled ? "已开启" : "关闭"}`,
      `⚡ 防节流引擎：计时=${timerMode === "worker" ? "Worker独立线程" : "标准"} ｜ 防休眠=${wakeSentinel ? "已锁定" : "激活后锁定"}`,
      `${b ? "⚠️" : "✅"} 弹窗检测：${b ? b.kind + " - " + b.text.slice(0, 40) : "无异常弹窗"}`,
    ];
    addLog(`🔍 自检结果 (Gen 3.2 · v${CURRENT_VER})：\n` + lines.join("\n"));
  }

  function sanitizeDiagText(str) {
    return String(str || "")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]")
      .replace(/https?:\/\/[^\s]+/gi, (u) => {
        if (/trycloudflare\.com/i.test(u)) return "https://[TUNNEL].trycloudflare.com";
        return "[URL_REDACTED]";
      })
      .replace(/\/drive\/[A-Za-z0-9_-]{10,}/g, "/drive/[FILE_ID]");
  }

  function buildSanitizedDiagnostics() {
    const br = inspectBridge();
    const ui = br?.net?.userInfo;
    const hist = summarizeHitHistory();
    const safePath = location.pathname.replace(/(\/drive\/)[^/?#]+/i, "$1[REDACTED]").replace(/(\/github\/)[^?#]+/i, "$1[REDACTED]");
    const dlgs = activeDialogs().map((d) => sanitizeDiagText(textOf(d).slice(0, 60)));
    const report = {
      version: `v${CURRENT_VER} (Gen 3.2)`,
      timestamp: new Date().toISOString(),
      page: {
        path: safePath,
        lang: document.documentElement.lang || navigator.language || "",
        viewport: `${innerWidth}x${innerHeight}@${window.devicePixelRatio || 1}`,
      },
      dom: {
        hasConnectBtn: Boolean(document.querySelector("colab-connect-button")),
        connectBtnText: sanitizeDiagText(connBtnVisibleText().slice(0, 60)),
        hasRuntimeMenu: Boolean(findRuntimeMenuButton()),
        hasConnectDropdown: Boolean(findConnectDropdownButton()),
        connState: connState(),
        wsDetached: Boolean(S.wsDetached),
        activeDialogs: dlgs,
      },
      bridge: {
        connected: Boolean(br),
        connectState: br?.connectState || "",
        kernelState: br?.kernelState || "",
        notebookMeta: br?.notebookMeta || null,
        unlockedGpus: ui?.unlockedGpus || [],
        activeCount: ui?.activeCount ?? null,
        burnRate: ui?.burnRate ?? null,
        blockedCount: br?.net?.blockedCount || 0,
        deleteBlockedCount: br?.net?.deleteBlockedCount || 0,
        lastAssignFail: br?.net?.lastAssignFail
          ? { status: br.net.lastAssignFail.status, code: br.net.lastAssignFail.code, isRateLimit: br.net.lastAssignFail.isRateLimit }
          : null,
      },
      prefsSafe: {
        rotation: prefs.rotation,
        a100Shape: prefs.a100Shape,
        a100Min80GB: prefs.a100Min80GB,
        hotPoolFocus: prefs.hotPoolFocus,
        intervalMin: prefs.intervalMin,
        autoRunMode: prefs.autoRunMode,
        autoStopEnabled: prefs.autoStopEnabled,
        autoStopMode: prefs.autoStopMode,
        tunnelSyncEnabled: prefs.tunnelSyncEnabled,
        webhookEnabled: prefs.webhookEnabled,
        webhookType: prefs.webhookType,
      },
      stats: {
        h24: hist.h24,
        d7: hist.d7,
        cardMissStreak: S.cardMissStreak || {},
      },
      recentLogs: (S.log || []).slice(0, 15).map(sanitizeDiagText),
    };
    return "```json\n" + JSON.stringify(report, null, 2) + "\n```";
  }

  function compareSemver(a, b) {
    const pa = String(a || "").replace(/^v/i, "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "").replace(/^v/i, "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return 1;
      if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
  }

  async function fetchLatestReleaseManual() {
    if (IS_EXT && chrome.runtime?.sendMessage) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "checkUpdate" }, (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve({ ok: false, error: chrome.runtime.lastError?.message || "扩展后台未响应" });
          } else {
            resolve(res);
          }
        });
      });
    }
    try {
      const r = await fetch(GITHUB_LATEST_API, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
      });
      if (!r.ok) return { ok: false, error: `GitHub API HTTP ${r.status}` };
      const data = await r.json();
      const tag = String(data?.tag_name || "").trim();
      const assets = Array.isArray(data?.assets) ? data.assets : [];
      const zipAsset = assets.find((a) => /\.zip$/i.test(String(a?.name || "")));
      return {
        ok: true,
        tag,
        title: String(data?.name || tag),
        htmlUrl: String(data?.html_url || "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest"),
        zipUrl: String(
          zipAsset?.browser_download_url ||
            (tag
              ? `https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/${tag}/colab-gpu-grabber-${tag}.zip`
              : "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest")
        ),
      };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  }

  async function startGrabNow(opts = {}) {
    if (S.running || loopBusy) return;
    const rotation = opts.keepPrefs ? prefs.rotation : readPrefsFromUi();
    if (!rotation.length) {
      alert("请至少勾选一种目标 GPU 卡型（H100 / G4 / A100 / L4 / T4）。");
      return;
    }
    if (!IS_EXT && typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
    S.scheduledStartAt = 0;
    sendExtMsg({ type: "clearAlarms", kind: "start" });
    S.running = true;
    S.watching = false;
    S.round = 0;
    S.attempt = 0;
    S.consecEmptyRounds = 0;
    S.consecRateLimit = 0;
    S.lastErrorKind = "none";
    S.cardMissStreak = {};
    S.wsDetached = false;
    S.wsDetachedLogged = false;
    S.idleSince = 0;
    S.nextAt = 0;
    S.weConnected = false;
    S.preChecked = false;
    S.lockedTypes = [];
    S.stats = {};
    saveSession();
    setTabProtection(true);
    const prefix = opts.express ? "⚡ [一键极速启动]" : opts.fromSchedule ? "⏰ [定时到点开抢]" : "🚀 启动";
    const autoMap = { none: "仅连接", all: "抢到自动全部运行", first: "抢到运行首格", keepalive: "抢到自动保活" };
    addLog(
      `${prefix} Gen3.2 v${CURRENT_VER}：${rotation.join(" → ")}（A100:${prefs.a100Shape}${prefs.a100Min80GB ? "/仅80G" : ""}${prefs.hotPoolFocus && rotation.length >= 2 ? "/热池聚焦" : ""}，间隔 ${prefs.intervalMin}m，${
        autoMap[prefs.autoRunMode || "none"]
      }${prefs.autoStopEnabled ? "，含定时/空闲关卡" : ""}）`
    );
    loopBusy = true;
    try {
      await runGrabRound();
    } finally {
      loopBusy = false;
    }
  }

  let lastIdleProbeAt = 0;
  async function schedulerTick() {
    const now = Date.now();

    // 1) 预约定时开抢倒计时检查
    if (!S.running && S.scheduledStartAt > 0) {
      const rem = S.scheduledStartAt - now;
      if (rem <= 0) {
        S.scheduledStartAt = 0;
        saveSession();
        await startGrabNow({ fromSchedule: true, keepPrefs: true });
        return;
      }
      setTitle(`⏰${formatCountdown(rem)}后开抢`);
    }

    // 1.5) 任务空闲自动关卡模式：实时监测全部单元格是否均已空闲
    if (prefs.autoStopEnabled && prefs.autoStopMode === "idle") {
      if (connState() === "connected") {
        if (now - lastIdleProbeAt >= 3500) {
          lastIdleProbeAt = now;
          let busy = anyCellBusy();
          if (!busy) {
            const probe = await bridgeAction("notebookBusy", {}, 2000);
            if (probe?.ok && probe.busy) busy = true;
          }
          if (busy) {
            if (S.idleSince > 0 || S.autoStopAt > 0) {
              S.idleSince = 0;
              S.autoStopAt = 0;
              S.autoStopWarned = false;
              sendExtMsg({ type: "clearAlarms", kind: "stop" });
              sendExtMsg({ type: "clearAlarms", kind: "stop_warn" });
              const wb = document.getElementById("cgg-stop-warn-box");
              if (wb) wb.style.display = "none";
              saveSession();
            }
          } else {
            if (!S.idleSince) S.idleSince = now;
            const idleMs = Math.min(240, Math.max(3, Math.floor(Number(prefs.autoStopIdleMin) || 15))) * 60000;
            const target = S.idleSince + idleMs;
            if (Math.abs((S.autoStopAt || 0) - target) > 4000) {
              S.autoStopAt = target;
              if (target - now > 60000) S.autoStopWarned = false;
              saveSession();
              setTabProtection(true);
              sendExtMsg({ type: "setAlarm", kind: "stop", when: target });
              if (target - 60000 > now) {
                sendExtMsg({ type: "setAlarm", kind: "stop_warn", when: target - 60000 });
              }
            }
          }
        }
      } else if (S.idleSince > 0 || S.autoStopAt > 0) {
        S.idleSince = 0;
        S.autoStopAt = 0;
        S.autoStopWarned = false;
        saveSession();
      }
    }

    // 2) 定时/空闲自动关卡停费倒计时与 60s 预警检查
    if (S.autoStopAt > 0) {
      const remStop = S.autoStopAt - now;
      const warnBox = document.getElementById("cgg-stop-warn-box");
      if (remStop <= 0) {
        await executeScheduledShutdown();
        return;
      }
      if (remStop <= 60000) {
        if (warnBox) {
          warnBox.style.display = "flex";
          const span = warnBox.querySelector("#cgg-stop-warn-txt");
          const kindLbl = prefs.autoStopMode === "idle" ? "任务空闲" : "定时";
          if (span) span.textContent = `⚠️ ${Math.ceil(remStop / 1000)} 秒后将${kindLbl}释放 GPU 停费！`;
        }
        if (!S.autoStopWarned) {
          S.autoStopWarned = true;
          saveSession();
          const kindLbl = prefs.autoStopMode === "idle" ? "任务空闲关卡预警" : "定时关卡预警";
          addLog(`⚠️ [${kindLbl}] 距离自动断开并释放 GPU 仅剩 60 秒！如需继续使用请立即点击面板「取消关卡」`);
          notify(
            `⚠️ 60 秒后将自动关卡停费！`,
            `${prefs.autoStopMode === "idle" ? "所有代码格已空闲达到设定分钟数" : "定时关卡时间即将到达"}。若仍需保留运行时，请点击下方按钮取消。`,
            true,
            [660, 440, 660],
            false,
            true
          );
          sendWebhookAlert(
            "stop_warn",
            "⚠️ Colab 60 秒后将自动关卡停费",
            `${prefs.autoStopMode === "idle" ? "全部代码格已空闲达到设定分钟数" : "定时关卡时间即将到达"}，如需保留请立即在浏览器取消。`
          ).catch(() => {});
        }
      } else if (warnBox) {
        warnBox.style.display = "none";
      }
    }
  }

  // Option A（可选 · 默认关闭）：扫描笔记本输出的 trycloudflare.com 隧道地址并热同步至本机回环网关
  // v3.1.1: 记录连接前页面已存在的旧隧道基线，自动同步时只推送本次新生成的隧道，彻底避免误推历史缓存输出
  let lastTunnelScanAt = 0;
  let tunnelSyncBusy = false;
  let tunnelBaselineCapturedFor = "";
  const baselineTunnelUrls = new Set();
  const tunnelPushAttempts = new Map(); // url -> { count, lastAt }

  async function captureTunnelBaseline(connKey) {
    tunnelBaselineCapturedFor = connKey;
    baselineTunnelUrls.clear();
    try {
      const scan = await bridgeAction("scanTunnelUrls", {}, 2000);
      if (scan?.ok && Array.isArray(scan.urls)) {
        scan.urls.forEach((u) => baselineTunnelUrls.add(String(u).replace(/\/+$/, "")));
      }
    } catch {}
  }

  function pushEndpointViaBackground(gatewayUrl, token, upstreamBase, gpu) {
    if (IS_EXT && chrome.runtime?.sendMessage) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { type: "pushEndpoint", gatewayUrl, token, upstreamBase, gpu },
          (res) => {
            if (chrome.runtime.lastError || !res) {
              resolve({ ok: false, error: chrome.runtime.lastError?.message || "后台未响应" });
            } else {
              resolve(res);
            }
          }
        );
      });
    }
    return Promise.resolve({ ok: false, error: "仅扩展模式支持后台推送本地网关" });
  }

  async function scanAndSyncTunnelEndpoint(manual = false) {
    if (tunnelSyncBusy) return;
    if (!manual && (!prefs.tunnelSyncEnabled || connState() !== "connected")) return;
    tunnelSyncBusy = true;
    try {
      const connKey = `${connectedSince || 0}_${S.grabbedManagedId || ""}`;
      if (!manual && tunnelBaselineCapturedFor !== connKey) {
        await captureTunnelBaseline(connKey);
        return;
      }
      const scan = await bridgeAction("scanTunnelUrls", {}, 2500);
      let candidateUrls = scan?.ok && Array.isArray(scan.urls) ? scan.urls.map((u) => String(u).replace(/\/+$/, "")) : [];
      if (!candidateUrls.length) {
        const m = (document.body?.innerText || "").match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi);
        if (m && m.length) candidateUrls = m.map((u) => u.replace(/\/+$/, ""));
      }
      const filtered = manual ? candidateUrls : candidateUrls.filter((u) => !baselineTunnelUrls.has(u));
      const latestUrl = filtered.length ? filtered[filtered.length - 1] : "";
      if (!latestUrl) {
        if (manual) addLog("🔗 未在当前笔记本输出中检测到 https://*.trycloudflare.com 隧道地址");
        return;
      }
      if (!manual && latestUrl === S.lastSyncedTunnelUrl) return;

      const rec = tunnelPushAttempts.get(latestUrl) || { count: 0, lastAt: 0 };
      if (!manual && (rec.count >= 3 || Date.now() - rec.lastAt < 15000)) return;
      tunnelPushAttempts.set(latestUrl, { count: manual ? 0 : rec.count + 1, lastAt: Date.now() });

      const gwUrl = String(prefs.tunnelSyncEndpoint || "http://127.0.0.1:18088/_admin/endpoint").trim();
      const res = await pushEndpointViaBackground(gwUrl, prefs.tunnelSyncToken || "", latestUrl, S.grabbedGpu || assignedGpu(false));
      if (res?.ok) {
        S.lastSyncedTunnelUrl = latestUrl;
        S.tunnelSyncStatus = `已同步 ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
        tunnelPushAttempts.delete(latestUrl);
        saveSession();
        addLog(`🔗 已自动热同步最新隧道至本地网关：${latestUrl}`);
      } else {
        S.tunnelSyncStatus = `同步失败: ${(res?.error || "未知").slice(0, 32)}`;
        saveSession();
        if (manual || rec.count === 0) {
          addLog(`⚠️ 隧道热同步失败（${res?.error || "请确认本地网关已启动"}）— 检测到隧道: ${latestUrl}`);
        }
      }
      render();
    } finally {
      tunnelSyncBusy = false;
    }
  }

  async function tunnelSyncTick() {
    if (!prefs.tunnelSyncEnabled || connState() !== "connected") return;
    const now = Date.now();
    if (now - lastTunnelScanAt < 5000) return;
    lastTunnelScanAt = now;
    await scanAndSyncTunnelEndpoint(false);
  }

  tickHandler = async () => {
    render();
    await watchTick();
    await schedulerTick();
    await tunnelSyncTick();
    await cooldownTick();
    if (S.running && !loopBusy && S.nextAt > 0 && Date.now() >= S.nextAt) {
      loopBusy = true;
      try {
        await runGrabRound();
      } finally {
        loopBusy = false;
      }
    }
  };
  if (timerMode !== "worker" && !window.__cggTimerId) {
    window.__cggTimerId = setInterval(tickHandler, 1000);
  }

  // ---------------- 第三代 (Gen 3.2 · v3.2.0) 可缩小悬浮球 + 自适应视口工作站 UI ----------------
  const root = document.createElement("div");
  root.id = "cgg-root";
  root.dataset.ver = CURRENT_VER;
  root.dataset.gen = "3.2";
  root.style.cssText =
    "position:fixed;left:16px;bottom:16px;z-index:2147483647;width:342px;max-height:calc(100vh - 24px);" +
    "display:flex;flex-direction:column;background:#ffffff;color:#1e293b;" +
    "border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 12px 32px rgba(15,23,42,.22);" +
    "font:12px/1.45 system-ui,-apple-system,'Microsoft YaHei',sans-serif;user-select:none;overflow:hidden;";
  root.innerHTML = `
    <div id="cgg-pill" title="点击展开 GPU 抢卡助手面板（按住可拖动）" style="display:none;align-items:center;gap:7px;padding:7px 12px;background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 58%,#2563eb 100%);color:#ffffff;cursor:move;white-space:nowrap;border-radius:999px;">
      <span id="cgg-pill-dot" style="width:8px;height:8px;border-radius:999px;background:#38bdf8;flex:0 0 auto;"></span>
      <span id="cgg-pill-txt" style="font-size:12px;font-weight:700;letter-spacing:.2px;">⚡ GPU 抢卡助手</span>
      <span id="cgg-pill-expand" title="展开完整面板" style="margin-left:2px;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,.18);font-size:11px;font-weight:700;cursor:pointer;">⤢</span>
    </div>
    <div id="cgg-hdr" title="双击可一键缩小为悬浮胶囊（按住拖动）" style="flex:0 0 auto;display:flex;justify-content:space-between;align-items:center;padding:9px 11px;background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 58%,#2563eb 100%);color:#ffffff;cursor:move;">
      <div style="display:flex;align-items:center;gap:6px;min-width:0;">
        <strong style="font-size:13px;letter-spacing:.2px;white-space:nowrap;">⚡ GPU 抢卡助手</strong>
        <span style="padding:1px 6px;border-radius:999px;background:rgba(56,189,248,.22);border:1px solid rgba(125,211,252,.55);color:#e0f2fe;font-size:10px;font-weight:700;letter-spacing:.3px;white-space:nowrap;">v${CURRENT_VER}</span>
      </div>
      <div style="display:flex;align-items:center;gap:4px;flex:0 0 auto;">
        <span id="cgg-compact-btn" title="切换紧凑/标准尺寸" style="cursor:pointer;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,.14);color:#e0f2fe;font-size:10.5px;font-weight:700;">紧凑</span>
        <span id="cgg-pill-btn" title="缩小为悬浮胶囊（不挡屏幕）" style="cursor:pointer;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,.14);color:#f8fafc;font-size:11px;font-weight:700;">🫧</span>
        <span id="cgg-min" title="折叠 / 展开正文" style="cursor:pointer;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.14);color:#f8fafc;font-weight:700;">—</span>
      </div>
    </div>
    <div id="cgg-body" style="flex:1 1 auto;overflow-y:auto;overscroll-behavior:contain;padding:9px 11px;background:#ffffff;">
      <div id="cgg-upd-box" style="display:none;margin-bottom:8px;padding:7px 9px;background:#dafbe1;border:1px solid #82e596;border-radius:8px;font-size:11.5px;color:#116329;"></div>
      <div id="cgg-stop-warn-box" style="display:none;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;padding:7px 9px;background:#fef2f2;border:1px solid #f87171;border-radius:8px;font-size:11.5px;color:#991b1b;font-weight:600;">
        <span id="cgg-stop-warn-txt">⚠️ 即将定时释放 GPU 停费！</span>
        <button id="cgg-cancel-stop-btn" style="padding:3px 8px;border:0;border-radius:5px;background:#dc2626;color:#fff;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;">取消关卡</button>
      </div>

      <!-- 一键极速启动主控区 -->
      <button id="cgg-oneclick" title="自动套用 0.4分极速高配策略开抢，并在抢到卡后立即自动运行笔记本代码任务" style="width:100%;margin-bottom:6px;padding:8px 10px;border:0;border-radius:8px;background:linear-gradient(90deg,#2563eb 0%,#4f46e5 52%,#7c3aed 100%);color:#ffffff;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 3px 10px rgba(79,70,229,.28);display:flex;justify-content:center;align-items:center;gap:6px;">
        <span>⚡ 一键极速启动</span>
        <span style="font-size:10.5px;font-weight:500;opacity:.92;">(极速抢卡 + 抢到自动运行)</span>
      </button>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <button id="cgg-start" style="flex:1.25;padding:6px 0;border:0;border-radius:7px;background:#0f172a;color:#fff;font-weight:600;font-size:12px;cursor:pointer;">▶️ 开始抢卡</button>
        <button id="cgg-stop" style="flex:.85;padding:6px 0;border:1px solid #cbd5e1;border-radius:7px;background:#f8fafc;color:#334155;font-weight:600;font-size:12px;cursor:pointer;">⏹ 停止</button>
        <button id="cgg-shrink-inline" type="button" title="缩小成迷你悬浮胶囊，不遮挡笔记本" style="flex:.65;padding:6px 0;border:1px solid #bfdbfe;border-radius:7px;background:#eff6ff;color:#1d4ed8;font-weight:600;font-size:11.5px;cursor:pointer;">🫧 缩小</button>
      </div>

      <!-- 模块 1：目标卡型与轮询策略 -->
      <div style="padding:7px 9px;margin-bottom:7px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <span style="font-weight:700;color:#0f172a;font-size:11.5px;">🎯 目标卡型（顺位连试 · 勾选即防误删）</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:5px 10px;margin-bottom:6px;">
          <label style="cursor:pointer;font-weight:600;"><input type="checkbox" data-t="H100"> H100</label>
          <label style="cursor:pointer;font-weight:600;"><input type="checkbox" data-t="G4"> G4 (96G)</label>
          <label style="cursor:pointer;font-weight:600;"><input type="checkbox" data-t="A100"> A100</label>
          <label style="cursor:pointer;color:#64748b;" title="应急可选 24G 显存卡"><input type="checkbox" data-t="L4"> L4 (24G)</label>
          <label style="cursor:pointer;color:#64748b;" title="应急可选 16G 显存卡"><input type="checkbox" data-t="T4"> T4 (16G)</label>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;font-size:11.5px;">
          <span style="color:#475569;">A100 内存池</span>
          <select id="cgg-a100-shape" style="padding:2px 6px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;font-size:11.5px;">
            <option value="both">标准 + 高RAM 双试 (推荐)</option>
            <option value="s">仅标准 RAM (~9.6 CU/h)</option>
            <option value="hm">仅高 RAM (~13.1 CU/h)</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:5px;margin-bottom:4px;font-size:11px;color:#334155;cursor:pointer;" title="开启后若抽到 40GB A100 将走受控令牌自动释放并重抢 80GB 满血卡（读不到显存时按 Fail-Closed 保留防误删）">
          <input id="cgg-a100-80g" type="checkbox">
          <span>🎯 A100 显存下限：仅收 80GB（自动退回 40GB 残血卡）</span>
        </label>
        <label style="display:flex;align-items:center;gap:5px;margin-bottom:5px;font-size:11px;color:#334155;cursor:pointer;" title="多卡连抢时，若某卡连续空窗 12 轮无货，自动降频为每 3 轮顺带探 1 次，把主力频次留给热池卡">
          <input id="cgg-hotpool" type="checkbox">
          <span>🔥 动态热池聚焦（死卡连空 12 轮自动降频为每 3 轮探 1 次）</span>
        </label>
        <div style="display:flex;gap:8px;font-size:11.5px;">
          <label style="flex:1;display:flex;justify-content:space-between;align-items:center;color:#475569;">
            <span>间隔(分≥0.4)</span>
            <input id="cgg-int" type="number" min="0.4" max="60" step="0.1" style="width:44px;padding:1.5px 4px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;">
          </label>
          <label style="flex:1;display:flex;justify-content:space-between;align-items:center;color:#475569;">
            <span>次数(0=∞)</span>
            <input id="cgg-max" type="number" min="0" max="999" style="width:44px;padding:1.5px 4px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;">
          </label>
        </div>
      </div>

      <!-- 模块 2：一键启动笔记本动作 -->
      <div style="padding:7px 9px;margin-bottom:7px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;">
        <div style="font-weight:700;color:#1e3a8a;font-size:11.5px;margin-bottom:4px;">🚀 抢到卡后自动执行（一键启动工作流）</div>
        <div style="display:flex;gap:5px;align-items:center;">
          <select id="cgg-autorun" style="flex:1;padding:3px 6px;border:1px solid #93c5fd;border-radius:5px;background:#fff;font-size:11.5px;color:#0f172a;">
            <option value="none">仅连接待命（不自动跑代码）</option>
            <option value="all">🚀 自动「全部运行 (Run All)」</option>
            <option value="first">▶️ 自动运行「第 1 个代码格」</option>
            <option value="keepalive">🛡️ 自动注入并运行「防闲置保活格」</option>
          </select>
          <button id="cgg-run-now" title="对当前已连接的笔记本立即执行所选动作" style="padding:3.5px 8px;border:1px solid #60a5fa;border-radius:5px;background:#ffffff;color:#1d4ed8;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;">▶️ 立即执行</button>
        </div>
      </div>

      <!-- 模块 3：双向智能定时中心 -->
      <div style="padding:7px 9px;margin-bottom:7px;background:#faf5ff;border:1px solid #e9d5ff;border-radius:8px;">
        <div style="font-weight:700;color:#581c87;font-size:11.5px;margin-bottom:5px;">⏰ 双向智能定时（预约开抢 · 自动关卡停费）</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:5px;font-size:11.5px;">
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#3b0764;font-weight:600;white-space:nowrap;">
            <input id="cgg-sched-en" type="checkbox">
            <span>预约开抢</span>
          </label>
          <input id="cgg-sched-time" type="time" value="07:30" style="padding:1px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
          <div style="display:flex;gap:3px;">
            <button type="button" data-delay="30" class="cgg-qdelay" style="padding:1.5px 5px;border:1px solid #d8b4fe;border-radius:4px;background:#fff;color:#6b21a8;font-size:10.5px;cursor:pointer;">+30m</button>
            <button type="button" data-delay="60" class="cgg-qdelay" style="padding:1.5px 5px;border:1px solid #d8b4fe;border-radius:4px;background:#fff;color:#6b21a8;font-size:10.5px;cursor:pointer;">+1h</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:11.5px;">
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#3b0764;font-weight:600;white-space:nowrap;">
            <input id="cgg-autostop-en" type="checkbox">
            <span>定时关卡</span>
          </label>
          <select id="cgg-autostop-mode" style="padding:1.5px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11px;">
            <option value="duration">满时长(小时)</option>
            <option value="clock">指定时刻</option>
            <option value="idle">任务空闲(分)</option>
          </select>
          <input id="cgg-autostop-hours" type="number" min="0.2" max="23.5" step="0.5" value="3" style="width:48px;padding:1.5px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
          <input id="cgg-autostop-clock" type="time" value="01:00" style="display:none;padding:1px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
          <input id="cgg-autostop-idle" type="number" min="3" max="240" step="1" value="15" title="全部代码格空闲满设定分钟后自动停卡" style="display:none;width:48px;padding:1.5px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
        </div>
      </div>

      <!-- 模块 4：提醒与安全守护开关 (2x2 紧凑矩阵) -->
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-bottom:7px;font-size:11.5px;color:#334155;">
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;" title="命中目标卡瞬间将窗口拉到屏幕最前并响铃">
          <input id="cgg-focus-alert" type="checkbox">
          <span>🔔 抢到弹窗置顶</span>
        </label>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;" title="仅在满 24h 被官方回收后自动续抢下一张">
          <input id="cgg-regrab-24h" type="checkbox">
          <span>♻️ 24h到期续抢</span>
        </label>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;" title="开抢前静默检测同账号是否已有其它活跃卡">
          <input id="cgg-precheck" type="checkbox">
          <span>🔎 开抢前查占卡</span>
        </label>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;" title="连接满 20 分钟无代码运行时发出防闲置提醒">
          <input id="cgg-watch" type="checkbox">
          <span>🛡️ 防闲置看护</span>
        </label>
      </div>

      <!-- 可选进阶模块：手机 Webhook 推送 (默认折叠关闭) -->
      <details id="cgg-webhook-details" style="margin-bottom:6px;padding:5px 8px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;font-size:11px;">
        <summary style="cursor:pointer;font-weight:600;color:#9a3412;display:flex;justify-content:space-between;align-items:center;list-style:none;">
          <span>🔔 手机 Webhook 推送 (可选)</span>
          <span id="cgg-wh-badge" style="font-size:10px;padding:1px 6px;border-radius:999px;background:#ffedd5;color:#c2410c;">默认关闭</span>
        </summary>
        <div style="margin-top:6px;display:flex;flex-direction:column;gap:5px;">
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer;color:#7c2d12;font-weight:600;">
            <input id="cgg-wh-en" type="checkbox">
            <span>抢到卡 / 验证码 / 停卡预警 / 断连 实时推手机</span>
          </label>
          <div style="display:flex;gap:5px;align-items:center;">
            <select id="cgg-wh-type" style="flex:1;padding:2.5px 5px;border:1px solid #fdba74;border-radius:5px;background:#fff;font-size:11px;">
              <option value="auto">自动识别渠道 (推荐)</option>
              <option value="bark">Bark (iOS)</option>
              <option value="telegram">Telegram Bot</option>
              <option value="feishu">飞书 / Lark 机器人</option>
              <option value="dingtalk">钉钉机器人</option>
              <option value="wecom">企业微信机器人</option>
              <option value="serverchan">Server酱</option>
              <option value="discord">Discord Webhook</option>
              <option value="ntfy">ntfy</option>
              <option value="custom">自定义 JSON Webhook</option>
            </select>
            <button id="cgg-wh-test" type="button" style="padding:2.5px 8px;border:1px solid #f97316;border-radius:5px;background:#fff;color:#c2410c;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;">📨 测试推送</button>
          </div>
          <div style="display:flex;gap:4px;align-items:center;">
            <input id="cgg-wh-url" type="password" placeholder="粘贴 Bark / 飞书 / 钉钉 / TG 等 https:// Webhook" style="flex:1;min-width:0;padding:3px 6px;border:1px solid #fdba74;border-radius:5px;background:#fff;font-size:11px;font-family:Consolas,monospace;">
            <button id="cgg-wh-eye" type="button" title="显示 / 隐藏地址" style="padding:2.5px 6px;border:1px solid #fdba74;border-radius:5px;background:#fff;color:#9a3412;font-size:11px;cursor:pointer;">👁</button>
          </div>
          <div id="cgg-wh-info" style="font-size:10.5px;color:#9a3412;word-break:break-all;">纯直连你自己的 Webhook，零第三方中转，关闭时零请求。</div>
        </div>
      </details>

      <!-- 可选进阶模块：本地 7 天放货时段热力统计 (纯本地，零联网) -->
      <details id="cgg-heat-details" style="margin-bottom:6px;padding:5px 8px;background:#f0f9ff;border:1px solid #bae6fd;border-radius:8px;font-size:11px;">
        <summary style="cursor:pointer;font-weight:600;color:#075985;display:flex;justify-content:space-between;align-items:center;list-style:none;">
          <span>📊 7 天放货时段热力统计 (本地)</span>
          <span id="cgg-heat-badge" style="font-size:10px;padding:1px 6px;border-radius:999px;background:#e0f2fe;color:#0369a1;">展开查看</span>
        </summary>
        <div style="margin-top:6px;">
          <div id="cgg-heat-gpu" style="font-size:10.5px;color:#0c4a6e;margin-bottom:4px;line-height:1.45;"></div>
          <div id="cgg-heat-bars" style="display:flex;align-items:flex-end;gap:2px;height:30px;padding:3px 2px;background:#ffffff;border:1px solid #e0f2fe;border-radius:5px;margin-bottom:4px;"></div>
          <div style="display:flex;justify-content:space-between;font-size:9.5px;color:#64748b;margin-bottom:4px;">
            <span>00h</span><span>06h</span><span>12h</span><span>18h</span><span>23h</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span id="cgg-heat-top" style="font-size:10.5px;color:#0369a1;"></span>
            <button id="cgg-heat-clear" type="button" style="padding:1.5px 6px;border:1px solid #93c5fd;border-radius:4px;background:#fff;color:#0369a1;font-size:10px;cursor:pointer;white-space:nowrap;">清空统计</button>
          </div>
        </div>
      </details>

      <!-- 可选进阶模块：本地网关隧道热同步 (默认折叠关闭) -->
      <details id="cgg-sync-details" style="margin-bottom:7px;padding:5px 8px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;font-size:11px;">
        <summary style="cursor:pointer;font-weight:600;color:#166534;display:flex;justify-content:space-between;align-items:center;list-style:none;">
          <span>🔗 本地网关隧道热同步 (可选)</span>
          <span id="cgg-sync-badge" style="font-size:10px;padding:1px 6px;border-radius:999px;background:#dcfce7;color:#15803d;">默认关闭</span>
        </summary>
        <div style="margin-top:6px;display:flex;flex-direction:column;gap:5px;">
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer;color:#14532d;font-weight:600;">
            <input id="cgg-sync-en" type="checkbox">
            <span>自动捕获 trycloudflare.com 并推给本机网关</span>
          </label>
          <input id="cgg-sync-url" type="text" placeholder="http://127.0.0.1:18088/_admin/endpoint" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid #86efac;border-radius:5px;background:#fff;font-size:11px;font-family:Consolas,monospace;">
          <div style="display:flex;gap:5px;align-items:center;">
            <input id="cgg-sync-token" type="password" placeholder="可选 Token（默认留空）" style="flex:1;padding:3px 6px;border:1px solid #86efac;border-radius:5px;background:#fff;font-size:11px;">
            <button id="cgg-sync-now" type="button" style="padding:3px 8px;border:1px solid #22c55e;border-radius:5px;background:#fff;color:#15803d;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;">🔄 立即同步</button>
          </div>
          <div id="cgg-sync-info" style="font-size:10.5px;color:#15803d;word-break:break-all;">仅限本机 127.0.0.1 / localhost，关闭时零请求。</div>
        </div>
      </details>

      <!-- 工具快捷栏 -->
      <div style="display:flex;gap:3px;margin-bottom:7px;">
        <button id="cgg-acct" title="检查本账号是否已占有 GPU" style="flex:1.25;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#1d4ed8;font-size:10.5px;cursor:pointer;">🔎 查卡</button>
        <button id="cgg-copy" title="复制前台防闲置心跳 Python 代码" style="flex:1.25;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#0284c7;font-size:10.5px;cursor:pointer;">📋 保活</button>
        <button id="cgg-check" title="运行第三代全项环境自检" style="flex:1.1;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#475569;font-size:10.5px;cursor:pointer;">🔍 自检</button>
        <button id="cgg-diag" title="一键复制脱敏诊断快照（自动剔除邮箱/文件ID/密钥，方便反馈排障）" style="flex:1.25;padding:4.5px 0;border:1px dashed #818cf8;border-radius:6px;background:#fff;color:#4f46e5;font-size:10.5px;cursor:pointer;">🩺 诊断</button>
        <button id="cgg-update" title="手动查询 GitHub 最新 Release（平时零联网）" style="flex:1.3;padding:4.5px 0;border:1px dashed #22c55e;border-radius:6px;background:#fff;color:#15803d;font-size:10.5px;cursor:pointer;">🔄 更新</button>
      </div>

      <!-- 实时遥测状态与日志区 -->
      <div id="cgg-status" style="padding:6px 8px;background:#f1f5f9;border-radius:7px;font-size:11.5px;font-weight:600;color:#0f172a;word-break:break-all;"></div>
      <div id="cgg-sched-bar" style="display:none;margin-top:4px;padding:4px 8px;background:#f3e8ff;border:1px solid #d8b4fe;border-radius:6px;font-size:11px;color:#581c87;justify-content:space-between;align-items:center;"></div>
      <div id="cgg-cu" style="margin-top:4px;font-size:11px;color:#0369a1;font-weight:500;display:none;"></div>
      <div id="cgg-stats" style="margin-top:3px;font-size:11px;color:#64748b;"></div>
      <div id="cgg-log" style="margin-top:6px;max-height:115px;overflow:auto;padding:4px 6px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;font:10.5px/1.42 Consolas,monospace;color:#475569;white-space:pre-wrap;user-select:text;"></div>
      <div style="margin-top:5px;font-size:10.5px;color:#94a3b8;text-align:center;">⚡ Gen 3.2 · 弹窗隔离校验 · 动态热池 · 手机推送 · 五层防误删硬锁</div>
    </div>
  `;
  document.body.appendChild(root);

  const $ = (sel) => root.querySelector(sel);

  function clampPanelInViewport() {
    const r = root.getBoundingClientRect();
    const maxL = Math.max(8, innerWidth - Math.min(r.width || 160, innerWidth - 16) - 8);
    if (root.style.top && root.style.top !== "auto") {
      const curTop = parseFloat(root.style.top) || 12;
      const curLeft = parseFloat(root.style.left) || 16;
      const maxT = Math.max(8, innerHeight - Math.min(r.height || 44, innerHeight - 16) - 8);
      root.style.top = Math.max(8, Math.min(maxT, curTop)) + "px";
      root.style.left = Math.max(8, Math.min(maxL, curLeft)) + "px";
    } else {
      const curLeft = parseFloat(root.style.left) || 16;
      root.style.left = Math.max(8, Math.min(maxL, curLeft)) + "px";
      root.style.bottom = "16px";
    }
  }

  function applyPanelLayout() {
    const mode = prefs.panelMode || "full";
    const compact = Boolean(prefs.compactMode);
    const pill = $("#cgg-pill");
    const hdr = $("#cgg-hdr");
    const body = $("#cgg-body");
    const compactBtn = $("#cgg-compact-btn");
    if (compactBtn) {
      compactBtn.textContent = compact ? "标准" : "紧凑";
      compactBtn.style.background = compact ? "rgba(56,189,248,.35)" : "rgba(255,255,255,.14)";
    }
    if (mode === "pill") {
      pill.style.display = "flex";
      hdr.style.display = "none";
      body.style.display = "none";
      root.style.width = "auto";
      root.style.borderRadius = "999px";
      root.style.border = "1px solid rgba(125,211,252,.55)";
      root.style.background = "transparent";
      root.style.zoom = "";
    } else {
      pill.style.display = "none";
      hdr.style.display = "flex";
      body.style.display = mode === "bar" ? "none" : "";
      root.style.width = compact ? "312px" : "342px";
      root.style.borderRadius = "14px";
      root.style.border = "1px solid #cbd5e1";
      root.style.background = "#ffffff";
      root.style.zoom = compact ? "0.88" : "";
      $("#cgg-min").textContent = mode === "bar" ? "□" : "—";
    }
    requestAnimationFrame(clampPanelInViewport);
  }

  function setPanelMode(nextMode) {
    prefs.panelMode = nextMode;
    savePrefsStorage(prefs);
    applyPanelLayout();
    render();
  }

  (() => {
    const hdr = $("#cgg-hdr");
    const pill = $("#cgg-pill");
    let dx = 0, dy = 0, startX = 0, startY = 0, dragging = false, moved = false, fromPill = false;
    const beginDrag = (e, isPill) => {
      if (!isPill && ["cgg-min", "cgg-pill-btn", "cgg-compact-btn"].includes(e.target.id)) return;
      dragging = true;
      moved = false;
      fromPill = isPill;
      startX = e.clientX;
      startY = e.clientY;
      const r = root.getBoundingClientRect();
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
    };
    hdr.addEventListener("mousedown", (e) => beginDrag(e, false));
    pill.addEventListener("mousedown", (e) => beginDrag(e, true));
    hdr.addEventListener("dblclick", (e) => {
      if (["cgg-min", "cgg-pill-btn", "cgg-compact-btn"].includes(e.target.id)) return;
      setPanelMode("pill");
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      if (Math.abs(e.clientX - startX) > 4 || Math.abs(e.clientY - startY) > 4) moved = true;
      if (!moved) return;
      root.style.left = Math.max(8, Math.min(innerWidth - 110, e.clientX - dx)) + "px";
      root.style.top = Math.max(8, Math.min(innerHeight - 44, e.clientY - dy)) + "px";
      root.style.bottom = "auto";
    });
    window.addEventListener("mouseup", () => {
      const wasPillClick = dragging && fromPill && !moved;
      dragging = false;
      if (wasPillClick) setPanelMode("full");
    });
    window.addEventListener("resize", clampPanelInViewport);
  })();

  $("#cgg-min").onclick = () => {
    setPanelMode(prefs.panelMode === "bar" ? "full" : "bar");
  };
  $("#cgg-pill-btn").onclick = () => setPanelMode("pill");
  $("#cgg-shrink-inline").onclick = () => setPanelMode("pill");
  $("#cgg-compact-btn").onclick = () => {
    prefs.compactMode = !prefs.compactMode;
    savePrefsStorage(prefs);
    applyPanelLayout();
  };

  function syncStopInputVisibility() {
    const mode = $("#cgg-autostop-mode").value;
    $("#cgg-autostop-hours").style.display = mode === "duration" ? "" : "none";
    $("#cgg-autostop-clock").style.display = mode === "clock" ? "" : "none";
    $("#cgg-autostop-idle").style.display = mode === "idle" ? "" : "none";
    $("#cgg-start").textContent = $("#cgg-sched-en").checked ? "⏰ 预约定时开抢" : "▶️ 开始抢卡";
  }

  function syncPrefsToUi() {
    root.querySelectorAll("input[data-t]").forEach((c) => {
      c.checked = prefs.rotation.includes(c.dataset.t);
    });
    $("#cgg-a100-shape").value = prefs.a100Shape || "both";
    $("#cgg-a100-80g").checked = Boolean(prefs.a100Min80GB);
    $("#cgg-hotpool").checked = prefs.hotPoolFocus !== false;
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    $("#cgg-autorun").value = prefs.autoRunMode || "none";
    $("#cgg-sched-en").checked = Boolean(prefs.schedStartEnabled);
    $("#cgg-sched-time").value = prefs.schedStartTime || "07:30";
    $("#cgg-autostop-en").checked = Boolean(prefs.autoStopEnabled);
    $("#cgg-autostop-mode").value = prefs.autoStopMode || "duration";
    $("#cgg-autostop-hours").value = prefs.autoStopHours ?? 3;
    $("#cgg-autostop-clock").value = prefs.autoStopClock || "01:00";
    $("#cgg-autostop-idle").value = prefs.autoStopIdleMin ?? 15;
    $("#cgg-focus-alert").checked = Boolean(prefs.focusOnGrab);
    $("#cgg-regrab-24h").checked = Boolean(prefs.autoRegrab24h);
    $("#cgg-precheck").checked = prefs.preCheckAccount !== false;
    $("#cgg-watch").checked = Boolean(prefs.idleWatch);
    $("#cgg-sync-en").checked = Boolean(prefs.tunnelSyncEnabled);
    $("#cgg-sync-url").value = prefs.tunnelSyncEndpoint || "http://127.0.0.1:18088/_admin/endpoint";
    $("#cgg-sync-token").value = prefs.tunnelSyncToken || "";
    $("#cgg-wh-en").checked = Boolean(prefs.webhookEnabled);
    $("#cgg-wh-type").value = prefs.webhookType || "auto";
    $("#cgg-wh-url").value = prefs.webhookUrl || "";
    syncStopInputVisibility();
    applyPanelLayout();
  }

  function readPrefsFromUi() {
    const rotation = [...root.querySelectorAll("input[data-t]")].filter((c) => c.checked).map((c) => c.dataset.t);
    prefs = {
      ...prefs,
      rotation,
      a100Shape: $("#cgg-a100-shape").value || "both",
      a100Min80GB: $("#cgg-a100-80g").checked,
      hotPoolFocus: $("#cgg-hotpool").checked,
      intervalMin: Math.max(0.4, Number($("#cgg-int").value) || 0.5),
      maxAttempts: Math.min(999, Math.max(0, Math.floor(Number($("#cgg-max").value)) || 0)),
      autoRunMode: $("#cgg-autorun").value || "none",
      schedStartEnabled: $("#cgg-sched-en").checked,
      schedStartTime: $("#cgg-sched-time").value || "07:30",
      autoStopEnabled: $("#cgg-autostop-en").checked,
      autoStopMode: $("#cgg-autostop-mode").value || "duration",
      autoStopHours: Math.min(23.5, Math.max(0.1, Number($("#cgg-autostop-hours").value) || 3)),
      autoStopClock: $("#cgg-autostop-clock").value || "01:00",
      autoStopIdleMin: Math.min(240, Math.max(3, Math.floor(Number($("#cgg-autostop-idle").value) || 15))),
      focusOnGrab: $("#cgg-focus-alert").checked,
      autoRegrab24h: $("#cgg-regrab-24h").checked,
      preCheckAccount: $("#cgg-precheck").checked,
      idleWatch: $("#cgg-watch").checked,
      tunnelSyncEnabled: $("#cgg-sync-en").checked,
      tunnelSyncEndpoint: ($("#cgg-sync-url").value || "http://127.0.0.1:18088/_admin/endpoint").trim(),
      tunnelSyncToken: ($("#cgg-sync-token").value || "").trim(),
      webhookEnabled: $("#cgg-wh-en").checked,
      webhookType: $("#cgg-wh-type").value || "auto",
      webhookUrl: ($("#cgg-wh-url").value || "").trim(),
    };
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    $("#cgg-autostop-hours").value = prefs.autoStopHours;
    $("#cgg-autostop-idle").value = prefs.autoStopIdleMin;
    syncStopInputVisibility();
    savePrefsStorage(prefs);
    return rotation;
  }

  root.querySelectorAll("input[data-t]").forEach((el) => {
    el.addEventListener("change", () => readPrefsFromUi());
  });
  [
    "#cgg-focus-alert",
    "#cgg-regrab-24h",
    "#cgg-precheck",
    "#cgg-watch",
    "#cgg-a100-shape",
    "#cgg-a100-80g",
    "#cgg-hotpool",
    "#cgg-int",
    "#cgg-max",
    "#cgg-autorun",
    "#cgg-sched-en",
    "#cgg-sched-time",
    "#cgg-sync-en",
    "#cgg-sync-url",
    "#cgg-sync-token",
    "#cgg-wh-en",
    "#cgg-wh-type",
    "#cgg-wh-url",
  ].forEach((sel) => {
    $(sel)?.addEventListener("change", () => {
      readPrefsFromUi();
      if (S.grabbedGpu && connState() === "connected") {
        S.watching = Boolean(prefs.idleWatch || prefs.autoRegrab24h);
        saveSession();
      }
      render();
    });
  });

  $("#cgg-sync-now").onclick = () => {
    readPrefsFromUi();
    scanAndSyncTunnelEndpoint(true);
  };

  $("#cgg-wh-eye").onclick = () => {
    const inp = $("#cgg-wh-url");
    if (inp) inp.type = inp.type === "password" ? "text" : "password";
  };

  $("#cgg-wh-test").onclick = async () => {
    readPrefsFromUi();
    const btn = $("#cgg-wh-test");
    const old = btn.textContent;
    btn.textContent = "⏳ 发送中…";
    try {
      const res = await sendWebhookAlert(
        "test",
        "🔔 GPU 抢卡助手 v3.2.1 推送测试",
        "恭喜！你的手机 Webhook 推送已连通，抢到 GPU、遇到验证码或停卡预警时将第一时间通知你。",
        { manualTest: true }
      );
      if (res?.ok) {
        addLog(`✅ Webhook 测试推送成功（渠道：${res.channel || "auto"}）`);
        btn.textContent = "✅ 已送达";
      } else {
        addLog(`⚠️ Webhook 测试推送失败：${res?.error || "请检查地址格式与网络"}`);
        btn.textContent = "⚠️ 失败";
      }
    } finally {
      setTimeout(() => { btn.textContent = old; }, 2500);
    }
  };

  $("#cgg-heat-clear").onclick = () => clearHitHistory();

  ["#cgg-autostop-en", "#cgg-autostop-mode", "#cgg-autostop-hours", "#cgg-autostop-clock", "#cgg-autostop-idle"].forEach((sel) => {
    $(sel)?.addEventListener("change", () => {
      readPrefsFromUi();
      if (!prefs.autoStopEnabled) {
        cancelAutoStop(true);
      } else if (connState() === "connected") {
        armAutoStopFromPrefs("在线重设定时关卡");
      }
      render();
    });
  });

  // 快捷预约按钮 (+30m / +1h)
  root.querySelectorAll(".cgg-qdelay").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mins = Number(btn.dataset.delay || 30);
      const t = new Date(Date.now() + mins * 60000);
      const hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
      $("#cgg-sched-time").value = hhmm;
      $("#cgg-sched-en").checked = true;
      readPrefsFromUi();
      const targetMs = t.getTime();
      S.running = false;
      S.scheduledStartAt = targetMs;
      saveSession();
      setTabProtection(true);
      sendExtMsg({ type: "setAlarm", kind: "start", when: targetMs });
      addLog(`⏰ 已快捷预约 ${mins} 分钟后 (${hhmm}) 自动开抢！`);
      render();
    });
  });

  $("#cgg-cancel-stop-btn").onclick = () => {
    $("#cgg-autostop-en").checked = false;
    readPrefsFromUi();
    cancelAutoStop(true);
  };

  let lastLogText = "";
  function render() {
    const stMap = { connected: "已连接", connecting: "连接中", disconnected: "未连接", unknown: "加载中" };
    const view = cachedView();
    const gpu = view.gpu;
    const now = Date.now();
    let badge = "⚪ 空闲";
    if (S.running || S.watching || S.scheduledStartAt > now || S.autoStopAt > now) {
      setTabProtection(true);
    }
    if (S.running) {
      const waitSec = S.nextAt > now ? ` · ${Math.ceil((S.nextAt - now) / 1000)}s后下一轮` : "";
      badge = `🟢 抢卡中 #${attemptLabel()}${waitSec}`;
    } else if (S.scheduledStartAt > now) {
      badge = `⏰ 预约待命 (${formatCountdown(S.scheduledStartAt - now)} 后开抢)`;
    } else if (S.wsDetached) {
      badge = `🟡 后端卡在线 · 网页假断连(点右上角重连)`;
    } else if (S.watching) {
      const mins = Math.max(0, Math.floor((now - S.grabbedAt) / 60000));
      badge = `🛡️ 看护中 (${S.grabbedGpu} · ${mins}分)`;
    }
    const gpuLabel = gpu || (view.conn === "connected" && /\(\s*GPU\s*\)|\bGPU\b/i.test(connText()) ? "GPU识别中" : "");
    $("#cgg-status").textContent = `${badge} ｜ 运行时：${stMap[view.conn]}${gpuLabel ? " (" + gpuLabel + ")" : ""}`;

    // 更新迷你悬浮胶囊的实时状态文本与指示灯颜色
    const pillTxt = $("#cgg-pill-txt");
    const pillDot = $("#cgg-pill-dot");
    if (pillTxt && pillDot) {
      if (S.running) {
        const wSec = S.nextAt > now ? ` (${Math.ceil((S.nextAt - now) / 1000)}s)` : "";
        pillTxt.textContent = `⚡ 抢卡中 #${attemptLabel()}${wSec}`;
        pillDot.style.background = "#4ade80";
      } else if (S.autoStopAt > now && S.autoStopAt - now <= 60000) {
        pillTxt.textContent = `⚠️ ${Math.ceil((S.autoStopAt - now) / 1000)}s 后停卡`;
        pillDot.style.background = "#f87171";
      } else if (S.wsDetached) {
        pillTxt.textContent = `🟡 后端在线(点重连)`;
        pillDot.style.background = "#facc15";
      } else if (S.scheduledStartAt > now) {
        pillTxt.textContent = `⏰ ${formatCountdown(S.scheduledStartAt - now)} 后开抢`;
        pillDot.style.background = "#c084fc";
      } else if (view.conn === "connected") {
        pillTxt.textContent = `✅ ${gpuLabel || S.grabbedGpu || "GPU"} 在线`;
        pillDot.style.background = "#38bdf8";
      } else {
        pillTxt.textContent = `⚡ GPU 抢卡助手`;
        pillDot.style.background = "#94a3b8";
      }
    }

    const schedBar = $("#cgg-sched-bar");
    const schedParts = [];
    if (S.scheduledStartAt > now) {
      const hm = new Date(S.scheduledStartAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      schedParts.push(`⏰ 定时开抢: ${hm} (剩 ${formatCountdown(S.scheduledStartAt - now)})`);
    }
    if (S.autoStopAt > now) {
      const hm = new Date(S.autoStopAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const tag = prefs.autoStopMode === "idle" ? "🛑 空闲停卡" : "🛑 定时关卡";
      schedParts.push(`${tag}: ${hm} (剩 ${formatCountdown(S.autoStopAt - now)})`);
    } else if (prefs.autoStopEnabled && prefs.autoStopMode === "idle" && view.conn === "connected") {
      schedParts.push(`🛑 空闲停卡待命中 (任务跑完空闲 ${prefs.autoStopIdleMin || 15}m 停卡)`);
    }
    if (schedParts.length) {
      schedBar.style.display = "flex";
      schedBar.textContent = schedParts.join(" ｜ ");
    } else {
      schedBar.style.display = "none";
    }

    const syncBadge = $("#cgg-sync-badge");
    const syncInfo = $("#cgg-sync-info");
    if (syncBadge) {
      if (!prefs.tunnelSyncEnabled) {
        syncBadge.textContent = "默认关闭";
        syncBadge.style.background = "#e2e8f0";
        syncBadge.style.color = "#475569";
      } else if (S.lastSyncedTunnelUrl) {
        syncBadge.textContent = S.tunnelSyncStatus || "已同步";
        syncBadge.style.background = "#dcfce7";
        syncBadge.style.color = "#15803d";
      } else {
        syncBadge.textContent = "监听中";
        syncBadge.style.background = "#dbeafe";
        syncBadge.style.color = "#1d4ed8";
      }
    }
    if (syncInfo) {
      syncInfo.textContent = S.lastSyncedTunnelUrl
        ? `最新已同步：${S.lastSyncedTunnelUrl}`
        : S.tunnelSyncStatus || "仅限本机 127.0.0.1 / localhost，关闭时零请求。";
    }

    const whBadge = $("#cgg-wh-badge");
    const whInfo = $("#cgg-wh-info");
    if (whBadge) {
      if (!prefs.webhookEnabled) {
        whBadge.textContent = "默认关闭";
        whBadge.style.background = "#e2e8f0";
        whBadge.style.color = "#475569";
      } else if (prefs.webhookUrl) {
        whBadge.textContent = "已启用";
        whBadge.style.background = "#ffedd5";
        whBadge.style.color = "#c2410c";
      } else {
        whBadge.textContent = "待填地址";
        whBadge.style.background = "#fef2f2";
        whBadge.style.color = "#b91c1c";
      }
    }
    if (whInfo && S.webhookStatus) {
      whInfo.textContent = S.webhookStatus;
    }

    const hist = summarizeHitHistory();
    const heatBadge = $("#cgg-heat-badge");
    if (heatBadge) {
      heatBadge.textContent = hist.d7.total > 0 ? `7天 ${hist.d7.hits}/${hist.d7.total}` : "暂无数据";
    }
    const heatDetails = $("#cgg-heat-details");
    if (heatDetails && heatDetails.open) {
      const gpuEntries = Object.entries(hist.byGpu).sort((a, b) => b[1].hits - a[1].hits || b[1].total - a[1].total);
      $("#cgg-heat-gpu").textContent = gpuEntries.length
        ? "分卡 7 天命中：" + gpuEntries.map(([g, v]) => `${g} ${v.hits}/${v.total}(${Math.round((v.hits / Math.max(1, v.total)) * 100)}%)`).join(" · ")
        : "尚无 7 天尝试记录，开始抢卡后将自动统计各卡型与各小时段放货规律。";
      const barsEl = $("#cgg-heat-bars");
      if (barsEl) {
        const maxTotal = Math.max(1, ...hist.byHour.map((h) => h.total));
        barsEl.textContent = "";
        for (const h of hist.byHour) {
          const bar = document.createElement("div");
          const pct = h.total > 0 ? Math.max(16, Math.round((h.total / maxTotal) * 100)) : 8;
          const color = h.hits > 0 ? "#16a34a" : h.total > 0 ? "#93c5fd" : "#e2e8f0";
          bar.title = `${String(h.hour).padStart(2, "0")}:00-${String(h.hour).padStart(2, "0")}:59｜命中 ${h.hits} / 尝试 ${h.total}`;
          bar.style.cssText = `flex:1;height:${pct}%;background:${color};border-radius:2px 2px 0 0;min-height:2px;`;
          barsEl.appendChild(bar);
        }
      }
      $("#cgg-heat-top").textContent = hist.topHours.length
        ? "🔥 热门放货时段：" + hist.topHours.map((h) => `${String(h.hour).padStart(2, "0")}点(${h.hits}次)`).join(" ")
        : "绿柱=有命中，蓝柱=仅尝试，悬停看详情";
    }

    const br = inspectBridge();
    const ui = br?.net?.userInfo;
    const blkCount = br?.net?.blockedCount || 0;
    const cuEl = $("#cgg-cu");
    if (ui && ui.cu != null) {
      const est = formatCuEstimate(ui.cu, ui.burnRate, prefs.rotation);
      cuEl.style.display = "";
      cuEl.textContent = `💳 ${ui.cu.toFixed(1)} CU${est ? " (" + est + ")" : ""} ｜ ${ui.burnRate}/h ｜ 会话:${ui.activeCount}${blkCount ? " ｜ 拦降级:" + blkCount : ""}`;
    } else if (blkCount > 0) {
      cuEl.style.display = "";
      cuEl.textContent = `🛡️ 已拦截后台降级回退：${blkCount} 次`;
    } else {
      cuEl.style.display = "none";
    }
    const stats = Object.entries(S.stats || {})
      .map(([k, v]) => `${k}×${v}`)
      .join("  ");
    const rateParts = [];
    if (hist.h24.total > 0) rateParts.push(`24h:${hist.h24.hits}/${hist.h24.total}(${Math.round((hist.h24.hits / hist.h24.total) * 100)}%)`);
    if (hist.d7.total > 0) rateParts.push(`7d:${hist.d7.hits}/${hist.d7.total}(${Math.round((hist.d7.hits / hist.d7.total) * 100)}%)`);
    const statSegments = [];
    if (stats) statSegments.push(`本次：${stats}`);
    if (rateParts.length) statSegments.push(`命中率：${rateParts.join(" · ")}`);
    $("#cgg-stats").textContent = statSegments.join(" ｜ ");
    const logText = S.log.join("\n");
    if (logText !== lastLogText) {
      $("#cgg-log").textContent = logText;
      lastLogText = logText;
    }
  }

  // ⚡ 一键极速启动：自动套用 0.4m 高配极速参数 + 抢到自动运行全部单元格（若当前已持目标卡则直接一键跑代码）
  $("#cgg-oneclick").onclick = async () => {
    if (S.running || loopBusy) return;
    const checked = [...root.querySelectorAll("input[data-t]")].filter((c) => c.checked);
    if (!checked.length) {
      ["H100", "G4", "A100"].forEach((t) => {
        const el = root.querySelector(`input[data-t="${t}"]`);
        if (el) el.checked = true;
      });
    }
    $("#cgg-int").value = "0.4";
    if ($("#cgg-autorun").value === "none") {
      $("#cgg-autorun").value = "all";
    }
    $("#cgg-sched-en").checked = false;
    readPrefsFromUi();

    if (connState() === "connected") {
      const curGpu = await confirmAssignedGpu(4000);
      if (matchesTarget(curGpu, prefs.rotation) || isProtectedHighTier(curGpu)) {
        if (prefs.autoStopEnabled && !S.autoStopAt) armAutoStopFromPrefs("一键启动排期");
        await triggerAutoRunNotebook(prefs.autoRunMode, `一键启动（当前已连 ${curGpu || "GPU"}）`);
        return;
      }
    }
    await startGrabNow({ express: true, keepPrefs: true });
  };

  // ▶️ 立即执行所选笔记本动作
  $("#cgg-run-now").onclick = async () => {
    readPrefsFromUi();
    const mode = prefs.autoRunMode === "none" ? "all" : prefs.autoRunMode;
    if (connState() !== "connected") {
      addLog("⚠️ 当前尚未连接 GPU 运行时，请先抢卡或点顶部「⚡ 一键极速启动」");
      return;
    }
    await triggerAutoRunNotebook(mode, "手动立即执行");
  };

  // ▶️ 开始抢卡 / ⏰ 预约定时开抢
  $("#cgg-start").onclick = async () => {
    if (S.running || loopBusy) return;
    const rotation = readPrefsFromUi();
    if (!rotation.length) {
      alert("请至少勾选一种目标 GPU 卡型（H100 / G4 / A100 / L4 / T4）。");
      return;
    }
    if (prefs.schedStartEnabled) {
      const r = resolveClockTargetMs(prefs.schedStartTime);
      S.running = false;
      S.watching = false;
      S.scheduledStartAt = r.ms;
      saveSession();
      setTabProtection(true);
      sendExtMsg({ type: "setAlarm", kind: "start", when: r.ms });
      addLog(`⏰ 已开启定时预约：将于 ${r.label} 自动启动抢卡（倒计时 ${formatCountdown(r.ms - Date.now())}）`);
      render();
      return;
    }
    await startGrabNow({ keepPrefs: true });
  };

  $("#cgg-stop").onclick = () => stopAll("已手动停止", false);
  $("#cgg-acct").onclick = () => manualAccountCheck();
  $("#cgg-check").onclick = () => selfCheck();
  $("#cgg-diag").onclick = async () => {
    const diag = buildSanitizedDiagnostics();
    const btn = $("#cgg-diag");
    const old = btn.textContent;
    try {
      await navigator.clipboard.writeText(diag);
      btn.textContent = "✅ 已复制";
      addLog("🩺 已复制脱敏诊断快照到剪贴板（已自动过滤邮箱、文件 ID 与密钥，可直接粘贴到 GitHub Issue）");
      setTimeout(() => { btn.textContent = old; }, 2200);
    } catch {
      addLog("🩺 脱敏诊断快照：\n" + diag);
      prompt("请复制以下脱敏诊断快照：", diag);
    }
  };
  $("#cgg-heat-details")?.addEventListener("toggle", () => render());

  function renderUpdateBanner(info) {
    const box = $("#cgg-upd-box");
    box.textContent = "";
    box.style.display = "";

    const topRow = document.createElement("div");
    topRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-weight:600;margin-bottom:4px;";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = `🎉 发现新版本 ${info.tag}（当前 v${CURRENT_VER}）`;
    const closeSpan = document.createElement("span");
    closeSpan.textContent = "✕";
    closeSpan.title = "关闭提示";
    closeSpan.style.cssText = "cursor:pointer;padding:0 4px;color:#1a7f37;";
    closeSpan.onclick = () => { box.style.display = "none"; };
    topRow.append(titleSpan, closeSpan);

    const descDiv = document.createElement("div");
    descDiv.style.cssText = "margin-bottom:6px;color:#24292f;word-break:break-word;";
    descDiv.textContent = info.title || info.tag;

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:8px;align-items:center;";
    const dlLink = document.createElement("a");
    dlLink.href = /^https:\/\/github\.com\//i.test(info.zipUrl)
      ? info.zipUrl
      : "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";
    dlLink.target = "_blank";
    dlLink.rel = "noopener noreferrer";
    dlLink.textContent = "📥 一键下载最新安装包 (.zip)";
    dlLink.style.cssText =
      "padding:3px 8px;background:#1f883d;color:#fff;border-radius:5px;text-decoration:none;font-weight:600;font-size:11px;";

    const relLink = document.createElement("a");
    relLink.href = /^https:\/\/github\.com\//i.test(info.htmlUrl)
      ? info.htmlUrl
      : "https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";
    relLink.target = "_blank";
    relLink.rel = "noopener noreferrer";
    relLink.textContent = "更新说明 ↗";
    relLink.style.cssText = "color:#0969da;text-decoration:none;font-size:11px;";

    btnRow.append(dlLink, relLink);
    box.append(topRow, descDiv, btnRow);
  }

  let checkingUpdate = false;
  $("#cgg-update").onclick = async () => {
    if (checkingUpdate) return;
    checkingUpdate = true;
    const btn = $("#cgg-update");
    const origText = "🔄 更新";
    btn.textContent = "⏳ 检查中";
    try {
      const res = await fetchLatestReleaseManual();
      if (!res.ok || !res.tag) {
        addLog(`⚠️ 检查更新失败：${res.error || "未获取到版本信息"}`);
        btn.textContent = "⚠️ 稍后重试";
        setTimeout(() => { btn.textContent = origText; }, 2500);
        return;
      }
      if (compareSemver(res.tag, CURRENT_VER) > 0) {
        renderUpdateBanner(res);
        addLog(`🎉 发现 GitHub 新版本 ${res.tag}：${res.title}（可点面板顶部绿色按钮下载）`);
        btn.textContent = `🎉 有新版 ${res.tag}`;
      } else {
        $("#cgg-upd-box").style.display = "none";
        addLog(`✅ 当前已是最新版本 (v${CURRENT_VER}，GitHub 最新 Release: ${res.tag})`);
        btn.textContent = "✅ 已是最新";
        setTimeout(() => { btn.textContent = origText; }, 2800);
      }
    } finally {
      checkingUpdate = false;
    }
  };

  $("#cgg-copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(KEEPALIVE_SNIPPET);
      const btn = $("#cgg-copy");
      const old = btn.textContent;
      btn.textContent = "✅ 已复制";
      setTimeout(() => {
        btn.textContent = old;
      }, 2200);
    } catch {
      prompt("请手动复制以下 Python 防闲置监控代码：", KEEPALIVE_SNIPPET);
    }
  };

  if (IS_EXT && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "togglePanel") {
        const hidden = root.style.display === "none";
        root.style.display = hidden ? "" : "none";
      } else if (msg.type === "remoteStop" && (S.running || S.scheduledStartAt > 0)) {
        stopAll(msg.reason || "其它标签页已抢到卡", false);
      } else if (msg.type === "cancelAutoStop") {
        $("#cgg-autostop-en").checked = false;
        readPrefsFromUi();
        cancelAutoStop(true);
      } else if (msg.type === "alarmFired") {
        schedulerTick().catch(() => {});
      }
    });
  }

  loadPrefsStorage((saved) => {
    if (saved) prefs = { ...PREF_DEFAULTS, ...saved };
    S.running = false;
    S.watching = false;
    S.nextAt = 0;
    syncPrefsToUi();
    if (S.scheduledStartAt > Date.now()) {
      sendExtMsg({ type: "setAlarm", kind: "start", when: S.scheduledStartAt });
    }
    if (S.autoStopAt > Date.now()) {
      sendExtMsg({ type: "setAlarm", kind: "stop", when: S.autoStopAt });
      if (S.autoStopAt - 60000 > Date.now()) {
        sendExtMsg({ type: "setAlarm", kind: "stop_warn", when: S.autoStopAt - 60000 });
      }
    }
    render();
  });
})();
