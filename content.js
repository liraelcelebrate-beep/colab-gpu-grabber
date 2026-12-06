// GPU 抢卡助手 (for Google Colab) v1.2.0 - 页面悬浮窗与抢卡看护引擎
// 升级亮点：
// 1) MAIN 世界只读 RPC 旁路观测：实时显示计算单元余额/消耗速率/活跃会话数，零延迟捕获 AssignFailure [4]；
// 2) 开抢前及 AssignFailure 触发时自动核查「管理会话」，精准揪出同账号占额的 A100/H100/G4，杜绝无效空转；
// 3) 修复「T4 高 RAM（Python 3）」等含中文字符的状态栏型号识别，适配 2026 顶栏/底栏/组件多源判卡；
// 4) 同轮多卡顺位连试 + 智能跳过未解锁卡型 + 后端连通性探测 + 防误触「无 GPU 连接」弹窗。
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__colabGpuGrabberVer === "1.2.0") return;
  if (window.__cggTimerId) clearInterval(window.__cggTimerId);
  const oldRoot = document.getElementById("cgg-root");
  if (oldRoot) oldRoot.remove();
  window.__colabGpuGrabberV1 = true;
  window.__colabGpuGrabberVer = "1.2.0";

  const IS_EXT = typeof chrome !== "undefined" && Boolean(chrome?.runtime?.id);
  const SESSION_KEY = "cgg_tab_state_v1";
  const LOCAL_PREF_KEY = "cgg_prefs_v1";

  // 独立注入模式（非扩展环境）直接处于 MAIN 世界，自挂同款只读 RPC 旁路观察器
  if (!IS_EXT && !window.__cggRpcHooked) {
    window.__cggRpcHooked = true;
    const net = (window.__cggNet = window.__cggNet || {
      userInfo: null,
      assignments: null,
      lastAssignFail: null,
      lastAssignOk: null,
    });
    const parseColab = (txt) => {
      if (!txt) return null;
      const c = txt.replace(/^\)\]\}'\s*\n?/, "").trim();
      if (!c.startsWith("[") && !c.startsWith("{")) return null;
      try { return JSON.parse(c); } catch { return null; }
    };
    const observe = (url, status, body) => {
      if (!url) return;
      try {
        if (url.includes("UserInfoService/GetUserInfo") && status === 200) {
          const d = parseColab(body);
          if (Array.isArray(d)) {
            const g = Array.isArray(d[2]) ? d[2].find((x) => Array.isArray(x) && x[0] === 1 && Array.isArray(x[1])) : null;
            net.userInfo = {
              cu: typeof d[1] === "number" ? d[1] : null,
              unlockedGpus: g ? g[1].map(String) : [],
              burnRate: typeof d[4] === "number" ? d[4] : 0,
              activeCount: typeof d[5] === "number" ? d[5] : 0,
              at: Date.now(),
            };
          }
        } else if (url.includes("RuntimeService/ListAssignments") && status === 200) {
          const d = parseColab(body);
          const list = Array.isArray(d) && Array.isArray(d[0]) ? d[0] : [];
          net.assignments = list
            .filter((a) => Array.isArray(a) && typeof a[0] === "string")
            .map((a) => ({ managedId: String(a[0]), model: String(a[3] || ""), shape: /-hm-/i.test(String(a[0])) || a[2] === 2 ? "hm" : "s" }));
        } else if (url.includes("RuntimeService/CreateAssignment") && status >= 400) {
          const m = body && body.match(/AssignFailure[^\d]*(\d+)/i);
          net.lastAssignFail = { status, code: m ? Number(m[1]) : null, snippet: String(body || "").slice(0, 160), at: Date.now() };
        }
      } catch {}
    };
    const oFetch = window.fetch;
    if (typeof oFetch === "function") {
      window.fetch = function (...args) {
        const u = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
        const p = oFetch.apply(this, args);
        if (u && /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment)/.test(u)) {
          p.then((r) => { try { r.clone().text().then((t) => observe(u, r.status, t)).catch(() => {}); } catch {} }).catch(() => {});
        }
        return p;
      };
    }
    const oOpen = XMLHttpRequest.prototype.open;
    const oSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u, ...rest) {
      this.__cggUrl = typeof u === "string" ? u : "";
      return oOpen.call(this, m, u, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
      if (this.__cggUrl && /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment)/.test(this.__cggUrl)) {
        this.addEventListener("load", () => { try { observe(this.__cggUrl, this.status, typeof this.responseText === "string" ? this.responseText : ""); } catch {} });
      }
      return oSend.apply(this, args);
    };
  }

  const PREF_DEFAULTS = {
    rotation: ["H100", "G4", "A100"],
    intervalMin: 3,
    maxAttempts: 0,
    waitSec: 55,
    idleWatch: true,
    preCheckAccount: true,
  };

  const STATE_DEFAULTS = {
    running: false,
    watching: false,
    grabbedGpu: "",
    grabbedAt: 0,
    idleReminded: false,
    round: 0,
    attempt: 0,
    nextAt: 0,
    weConnected: false,
    preChecked: false,
    lockedTypes: [],
    stats: {},
    statusText: "空闲",
    log: [],
  };

  const KEEPALIVE_SNIPPET = `# 前台状态心跳监控（每 60 秒打印一次显卡状态，防止后台服务被判闲置回收）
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
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const TITLE_SEP = "｜";
  const baseTitle = () => {
    const t = document.title;
    const i = t.indexOf(TITLE_SEP);
    return i >= 0 && /^(⏳|💤|✅|⏸|⚠️)/.test(t) ? t.slice(i + 1) : t;
  };
  const setTitle = (prefix) => {
    const b = baseTitle();
    document.title = prefix ? `${prefix}${TITLE_SEP}${b}` : b;
  };
  const unlimited = () => !prefs.maxAttempts;
  const attemptLabel = () => `${S.attempt}/${unlimited() ? "∞" : prefs.maxAttempts}`;

  function loadSession() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}");
      return {
        ...STATE_DEFAULTS,
        ...parsed,
        lockedTypes: Array.isArray(parsed.lockedTypes) ? parsed.lockedTypes : [],
        stats: parsed.stats && typeof parsed.stats === "object" ? parsed.stats : {},
        log: Array.isArray(parsed.log) ? parsed.log : [],
      };
    } catch {
      return { ...STATE_DEFAULTS };
    }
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
      chrome.storage.local.get(["cgg_prefs"], (res) => cb(res?.cgg_prefs || null));
    } else {
      try {
        cb(JSON.parse(localStorage.getItem(LOCAL_PREF_KEY) || "null"));
      } catch {
        cb(null);
      }
    }
  }

  function addLog(msg) {
    S.statusText = msg;
    S.log.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
    S.log = S.log.slice(0, 60);
    saveSession();
    render();
    console.log("[Colab抢卡助手 v1.2]", msg);
  }

  function sendExtMsg(payload) {
    if (IS_EXT && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(payload).catch(() => {});
    }
  }

  function notify(title, message, sticky = false, beepFreq = 0) {
    sendExtMsg({ type: "notify", title, message, sticky });
    if (!IS_EXT && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        new Notification(title, { body: message, requireInteraction: Boolean(sticky) });
      } catch {}
    }
    if (beepFreq > 0) {
      try {
        const ac = new AudioContext();
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.frequency.value = beepFreq;
        gain.gain.value = 0.15;
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start();
        setTimeout(() => {
          osc.stop();
          ac.close();
        }, 550);
      } catch {}
    }
  }

  // ---------------- MAIN 世界桥接与回退探测 ----------------
  function inspectMainDirect() {
    const extract = (root, depth = 3, seen = new WeakSet()) => {
      if (!root || typeof root !== "object" || seen.has(root) || depth < 0) return null;
      seen.add(root);
      const tun = root.tunnelEndpoint;
      if (tun && typeof tun === "object" && (tun.acceleratorModel || tun.managedId)) {
        return {
          model: String(tun.acceleratorModel || ""),
          accel: String(tun.accelerator || ""),
          shape: String(tun.shape || ""),
          managedId: String(tun.managedId || ""),
        };
      }
      for (const k of ["session", "currentSession", "kernel", "assignment", "runtime", "notebookSettings"]) {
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

    let current = null;
    for (const sel of ["colab-connect-button", "colab-sessions-dialog", "colab-usage-display", "colab-status-bar"]) {
      const el = document.querySelector(sel);
      if (el) {
        current = extract(el, 3);
        if (current && (current.model || current.managedId)) break;
      }
    }
    return { sessions, current, net: window.__cggNet || null };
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

  // ---------------- Shadow-DOM 感知选择器 ----------------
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

  function ownText(el) {
    let t = "";
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent;
    return t.replace(/\s+/g, " ").trim();
  }

  const textOf = (el) =>
    el ? ((el.shadowRoot ? el.shadowRoot.textContent : "") + " " + el.textContent).replace(/\s+/g, " ").trim() : "";

  function findIn(root, re) {
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && re.test(ownText(e)) && onScreen(e));
    return hits.length ? hits[hits.length - 1] : null;
  }

  function findFirstIn(root, re) {
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && re.test(ownText(e)) && onScreen(e));
    return hits.length ? hits[0] : null;
  }

  const find = (re) => findIn(document, re);

  async function waitFind(re, ms = 5000, root = document) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(220)) {
      const el = findIn(root, re);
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

  const clickable = (el) =>
    (el?.closest &&
      el.closest("button, md-text-button, md-filled-button, md-outlined-button, md-icon-button, mwc-button, [role=button], [role=menuitem]")) ||
    el;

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

  // ---------------- Colab 状态与型号识别（兼容 2026 顶栏 + 经典底栏 + MAIN 桥接） ----------------
  function connText() {
    const b = document.querySelector("colab-connect-button");
    if (!b) return "";
    const aria = deepAll("[aria-label], [title]", b)
      .map((e) => (e.getAttribute("aria-label") || "") + " " + (e.getAttribute("title") || ""))
      .join(" ");
    return (textOf(b) + " " + aria).replace(/\s+/g, " ").trim();
  }

  function connBtnVisibleText() {
    const b = document.querySelector("colab-connect-button");
    return b ? textOf(b) : "";
  }

  function connState() {
    const vis = connBtnVisibleText();
    const full = connText();
    if (!vis && !full) return "unknown";
    if (/重新连接|Reconnect|点击即可连接|Click to connect|连接到新的运行时|Connect to a new runtime/i.test(full) && !/磁盘|Disk|RAM.*磁盘|RAM.*Disk/i.test(vis)) {
      return "disconnected";
    }
    if (/正在|连接中|Connecting|Allocating|分配|初始化|Initializing/i.test(vis)) return "connecting";
    if (/磁盘|Disk|已连接到|Connected to/i.test(full) && !/^(连接|Connect)\b/i.test(vis)) return "connected";
    if (/连接|Connect/i.test(vis)) return "disconnected";
    return "unknown";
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

  function assignedGpu() {
    if (connState() !== "connected") return "";

    // 1. 优先读取 MAIN 世界真实运行时组件状态
    const bridge = inspectBridge();
    if (bridge?.current) {
      if (bridge.current.model) return normalizeModel(bridge.current.model);
      const idMatch = (bridge.current.managedId || "").match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
      if (idMatch) return normalizeModel(idMatch[1].toUpperCase());
    }

    // 2. 读取 2026 新版右上角 colab-connect-button 连接态文本 / aria-label
    const ct = connText();
    const mTop = ct.match(KNOWN_GPU_RE);
    if (mTop) return normalizeModel(mTop[1]);

    // 3. 读取经典底部状态栏按钮（兼容 "A100（Python 3）"、"T4 高 RAM（Python 3）" 等中英文格式）
    for (const el of deepAll("button, [role=button]")) {
      if (el.closest?.("#cgg-root")) continue;
      const m = textOf(el).match(/^(.+?)\s*[（(]Python\s*3[）)]$/i);
      if (m) {
        const norm = normalizeModel(m[1]);
        if (norm) return norm;
      }
    }

    // 4. 读取右侧资源监控面板（若已打开）
    const usage = document.querySelector("colab-usage-display");
    if (usage) {
      const mUsage = textOf(usage).match(KNOWN_GPU_RE);
      if (mUsage) return normalizeModel(mUsage[1]);
    }

    if (/Google Compute Engine|Python\s*3/i.test(ct)) return "CPU";
    return "";
  }

  async function waitAssignedGpu(ms = 6000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) {
      const g = assignedGpu();
      if (g) return g;
    }
    return "";
  }

  const TARGET_MATCH = {
    H100: /H100/i,
    G4: /\bG4\b|RTX\s*PRO\s*6000/i,
    A100: /A100/i,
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
      if (internalDialogOpen && el.closest?.("colab-sessions-dialog")) continue;
      if (el.tagName === "COLAB-SESSIONS-DIALOG" && internalDialogOpen) continue;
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
    const text = textOf(d).slice(0, 220);
    if (!text) return null;
    // 忽略我们自己正在操作的「更改运行时类型」或「管理会话」窗口
    if (/^(更改运行时类型|Change runtime type|正在进行的会话|Active sessions)/i.test(text)) return null;

    if (/captcha|机器人|robot|人机验证|verify you are human/i.test(text)) {
      return { kind: "captcha", text: text.slice(0, 120), el: d };
    }
    if (/太多有效会话|有效会话过多|too many active sessions|terminate other sessions|管理有效会话/i.test(text)) {
      return { kind: "too_many_sessions", text: text.slice(0, 120), el: d };
    }
    if (/计算单元不足|没有计算单元|out of compute units|insufficient compute units|购买更多计算单元/i.test(text)) {
      return { kind: "quota", text: text.slice(0, 120), el: d };
    }
    // 注意：Colab 标准无库存弹窗含「无法连接到 GPU 后端 + 由于用量限制」，必须优先识别为 unavailable 而非账户封限！
    if (/无法连接到\s*GPU|无法连接.*后端|cannot connect to gpu|can't connect to gpu|不可用|unavailable|not available|没有可用的|out of capacity|暂缺/i.test(text)) {
      return { kind: "unavailable", text: text.slice(0, 120), el: d };
    }
    if (/使用限制|用量限制|usage limit|配额|quota exceeded/i.test(text)) {
      return { kind: "quota", text: text.slice(0, 120), el: d };
    }
    if (/没有活动|inactivity|已断开连接|disconnected/i.test(text)) {
      return { kind: "idle_disconnect", text: text.slice(0, 120), el: d };
    }
    return { kind: "unknown", text: text.slice(0, 120), el: d };
  }

  function dismissSafe(dlg) {
    if (!dlg) return false;
    // 严格优先点击「取消 / 关闭」，绝不在「是否改连无 GPU 运行时？」弹窗上误点「确定 / OK」
    const cancelBtn =
      findFirstIn(dlg, /^(取消|关闭|不|否|Cancel|Close|Dismiss|No)$/i) ||
      findIn(dlg, /^(取消|关闭|Cancel|Close|Dismiss)$/i);
    if (cancelBtn) {
      fire(clickable(cancelBtn));
      return true;
    }
    const dlgText = textOf(dlg);
    if (/没有\s*GPU|不带\s*GPU|不使用\s*GPU|without\s+(a\s+)?gpu/i.test(dlgText)) {
      pressEscape();
      return true;
    }
    const okBtn = findIn(dlg, /^(知道了|确定|好|OK|Got it)$/i);
    if (okBtn) {
      fire(clickable(okBtn));
      return true;
    }
    pressEscape();
    return false;
  }

  // ---------------- Colab 菜单动作与「号内现有卡检测」 ----------------
  async function openRuntimeMenuItem(re) {
    const menu = find(/^(代码执行程序|Runtime|运行时)$/);
    if (!menu) return "未找到顶部「代码执行程序 / Runtime」菜单";
    fire(menu);
    const item = await waitFind(re, 3200);
    if (!item) {
      pressEscape();
      return "菜单中未找到目标项";
    }
    const target = clickable(item);
    if (target.disabled || target.getAttribute?.("aria-disabled") === "true") {
      pressEscape();
      return "菜单项当前不可用(disabled)";
    }
    fire(target);
    return "ok";
  }

  // 探测浏览器到 Colab 后端接口（clients6.google.com）是否连通：代理/梯子规则漏配时这里会断开，
  // 导致分配请求与会话列表全部失败，界面却看似正常。no-cors 请求网络正常时返回 opaque 响应，连接被断时抛 TypeError。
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

  // 打开「管理会话」检查同账号是否已经占着高配 GPU
  async function checkAccountSessions() {
    if (!(await backendReachable())) return { ok: false, error: NET_DOWN_MSG, sessions: [] };
    internalDialogOpen = true;
    try {
      const r = await openRuntimeMenuItem(/^(管理会话|Manage sessions)$/i);
      if (r !== "ok") return { ok: false, error: r, sessions: [] };

      let dlg = null;
      for (const end = Date.now() + 4000; Date.now() < end; await sleep(200)) {
        dlg = document.querySelector("colab-sessions-dialog");
        if (dlg && onScreen(dlg, 80, 40)) break;
      }
      await sleep(900); // 等待 ListAssignments 填充会话行

      let sessions = inspectBridge()?.sessions || [];
      if (!sessions.length && dlg?.shadowRoot) {
        dlg.shadowRoot.querySelectorAll("colab-session").forEach((cs) => {
          const title = cs.shadowRoot?.querySelector(".session-title")?.textContent?.trim() || "未知笔记本";
          const accel = cs.querySelector(".accel-column")?.textContent?.trim() || "";
          sessions.push({ title, model: "", accel, shape: "", managedId: "", isCurrent: false });
        });
      }

      if (dlg) {
        const closeBtn = findIn(dlg, /^(关闭|取消|Close|Cancel|Done)$/i);
        if (closeBtn) fire(clickable(closeBtn));
        else pressEscape();
      } else {
        pressEscape();
      }
      await sleep(500);
      return { ok: true, sessions };
    } finally {
      internalDialogOpen = false;
    }
  }

  const TYPE_OPT_RE = {
    H100: /^H100(\s*GPU)?$/i,
    G4: /^(G4(\s*GPU)?|RTX\s*PRO\s*6000.*)$/i,
    A100: /^A100(\s*GPU)?$/i,
  };

  async function setRuntimeType(type) {
    // 若当前处于未连接状态，且顶栏连接按钮已经明确指向该卡型，可直接省去弹窗切换
    if (connState() === "disconnected") {
      const btnVis = connBtnVisibleText();
      if (
        (type === "H100" && /\bH100\b/i.test(btnVis)) ||
        (type === "G4" && /\bG4\b/i.test(btnVis)) ||
        (type === "A100" && /\bA100\b/i.test(btnVis))
      ) {
        return { status: "ok", skippedDialog: true };
      }
    }

    const r = await openRuntimeMenuItem(/^(更改运行时类型|Change runtime type)$/i);
    if (r !== "ok") return { status: "error", msg: r };

    const opt = await waitFind(TYPE_OPT_RE[type], 5500);
    if (!opt) {
      pressEscape();
      await sleep(300);
      return { status: "locked", msg: `当前账号未显示「${type}」选项` };
    }

    const dlg = dialogOf(opt) || document;
    let radio = null;
    for (let p = opt, i = 0; p && i < 6; i++, p = parentOf(p)) {
      const cand = p.matches?.("md-radio, mwc-radio, [role=radio], input[type=radio]")
        ? p
        : p.querySelector?.("md-radio, mwc-radio, [role=radio], input[type=radio]");
      if (cand) {
        radio = cand;
        break;
      }
    }

    if (radio && (radio.disabled || radio.getAttribute("aria-disabled") === "true")) {
      const cancelBtn = findIn(dlg, /^(取消|Cancel)$/i);
      if (cancelBtn) fire(clickable(cancelBtn));
      else pressEscape();
      await sleep(300);
      return { status: "locked", msg: `当前账号未解锁「${type}」权限` };
    }

    fire(opt);
    if (radio && !radio.checked && radio.getAttribute("aria-checked") !== "true") {
      fire(radio);
      radio.click?.();
    }

    // 若「高 RAM / High-RAM」开关可用且未开启，顺手打开
    const hrLabel = findIn(dlg, /^(高\s*RAM|High-RAM)$/i);
    if (hrLabel) {
      const p = parentOf(hrLabel);
      const sw = p?.querySelector?.("md-switch, [role=switch], input[type=checkbox]");
      if (sw && !sw.disabled && sw.getAttribute("aria-disabled") !== "true") {
        const on = sw.selected === true || sw.checked === true || sw.getAttribute("aria-checked") === "true";
        if (!on) fire(sw);
      }
    }

    await sleep(400);
    const saveBtn = findIn(dlg, /^(保存|Save)$/i);
    if (!saveBtn) {
      pressEscape();
      return { status: "error", msg: "弹窗中未找到「保存 / Save」按钮" };
    }
    fire(clickable(saveBtn));
    await sleep(900);

    // 若切换时存在本插件发起的旧连接，Colab 可能弹出「更改运行时类型将终止当前会话」确认框
    if (S.weConnected) {
      const confirmDlg = activeDialogs()[0];
      if (confirmDlg && /终止|断开|terminate|disconnect/i.test(textOf(confirmDlg))) {
        const ok = findIn(confirmDlg, /^(确定|是|好|OK|Yes)$/i);
        if (ok) fire(clickable(ok));
        await sleep(900);
      }
    }
    await sleep(600);
    return { status: "ok" };
  }

  function clickConnect() {
    const b = document.querySelector("colab-connect-button");
    if (!b) return false;
    const inner = b.shadowRoot && b.shadowRoot.querySelector("#connect, colab-toolbar-button, button, [role=button]");
    fire(inner || b);
    return true;
  }

  async function disconnectAndDelete() {
    const r = await openRuntimeMenuItem(/^(断开连接并删除运行时|Disconnect and delete runtime)$/i);
    if (r !== "ok") return r;
    const yes = await waitFind(/^(是|确定|Yes|OK)$/i, 4000);
    if (yes) fire(clickable(yes));
    await sleep(2200);
    return "ok";
  }

  // ---------------- 核心抢卡与看护状态机 ----------------
  function setTabProtection(protect) {
    sendExtMsg({ type: "protectTab", discardable: !protect });
  }

  function pauseGrab(reason, sticky = true) {
    S.running = false;
    S.watching = false;
    S.nextAt = 0;
    saveSession();
    setTabProtection(false);
    setTitle("⏸暂停");
    addLog(`⏸ 已暂停：${reason}`);
    notify("Colab 抢卡已暂停", reason, sticky, 440);
  }

  function stopAll(reason = "已手动停止") {
    S.running = false;
    S.watching = false;
    S.nextAt = 0;
    saveSession();
    setTabProtection(false);
    document.title = baseTitle();
    addLog(`⏹ ${reason}`);
  }

  function onGrabSuccess(gpu) {
    S.running = false;
    S.nextAt = 0;
    S.grabbedGpu = gpu;
    S.grabbedAt = Date.now();
    S.idleReminded = false;
    S.watching = Boolean(prefs.idleWatch);
    saveSession();
    setTabProtection(true);

    setTitle(`✅${gpu}`);
    addLog(`🎉 第 ${S.attempt} 次尝试成功抢到 ${gpu}！（已连接并开始计费）`);
    notify(`🎉 抢到 ${gpu}！`, "Colab 高配运行时已连接。若跑后台服务可点面板「复制防闲置代码」。", true, 880);
    sendExtMsg({ type: "grabbed", gpu });
  }

  function scheduleNext(reloadPage) {
    const ms = prefs.intervalMin * 60000 * (0.8 + Math.random() * 0.4); // ±20% 随机抖动
    S.nextAt = Date.now() + ms;
    saveSession();
    setTitle("💤等待中");
    const canReload = Boolean(reloadPage && IS_EXT);
    addLog(`本轮暂无库存，等待 ${(ms / 60000).toFixed(1)} 分钟后开启下一轮${canReload ? "（即将干净刷新）" : ""}…`);
    if (canReload) setTimeout(() => location.reload(), 1500);
  }

  // 单卡连接监测：返回 "grabbed" | "paused" | "stopped" | "next_card"
  async function trySingleCard(type) {
    if (!S.running) return "stopped";
    if (!unlimited() && S.attempt >= prefs.maxAttempts) {
      S.running = false;
      saveSession();
      document.title = baseTitle();
      addLog(`已达最大尝试次数 (${prefs.maxAttempts})，停止抢卡`);
      notify("Colab 抢卡结束", `已尝试 ${S.attempt} 次仍未抢到目标卡，建议稍后再试。`, false);
      return "stopped";
    }

    const b0 = blocker();
    if (b0) {
      if (b0.kind === "captcha" || b0.kind === "quota") {
        pauseGrab(b0.text);
        return "paused";
      }
      if (b0.kind === "too_many_sessions") {
        dismissSafe(b0.el);
        pauseGrab("账号已有其它活跃会话占满配额，请先在「代码执行程序 → 管理会话」释放后再抢");
        return "paused";
      }
      if (b0.kind === "unknown") {
        pauseGrab(`发现未识别弹窗：${b0.text}`);
        return "paused";
      }
      dismissSafe(b0.el);
      await sleep(700);
    }

    if (connState() === "connected") {
      const gpu = await waitAssignedGpu(5000);
      if (matchesTarget(gpu, prefs.rotation)) {
        onGrabSuccess(gpu);
        return "grabbed";
      }
      if (!S.weConnected) {
        pauseGrab(`当前页面已连接 ${gpu || "非目标运行时"}，为保护现有任务不会自动删除，请先手动断开`);
        return "paused";
      }
      addLog(`释放上次降级分配的 ${gpu || "非目标卡"}…`);
      await disconnectAndDelete();
      S.weConnected = false;
      saveSession();
    }

    S.attempt++;
    S.nextAt = 0;
    saveSession();
    setTitle(`⏳#${S.attempt} ${type}`);
    addLog(`第 ${attemptLabel()} 次（第 ${S.round} 轮）：尝试连接 ${type}…`);

    const sw = await setRuntimeType(type);
    if (sw.status === "locked") {
      S.attempt--;
      if (!S.lockedTypes.includes(type)) S.lockedTypes.push(type);
      saveSession();
      addLog(`⚠️ ${sw.msg}，已自动跳过 ${type}`);
      return "next_card";
    }
    if (sw.status !== "ok") {
      pauseGrab(`切换到 ${type} 失败：${sw.msg}`);
      return "paused";
    }

    if (connState() !== "connecting" && connState() !== "connected") {
      if (!clickConnect()) {
        pauseGrab("未找到右上角「连接 / Connect」按钮");
        return "paused";
      }
    }
    S.weConnected = true;
    S.stats[type] = (S.stats[type] || 0) + 1;
    saveSession();

    const start = Date.now();
    let sawConnecting = connState() === "connecting";

    while (S.running && Date.now() - start < prefs.waitSec * 1000) {
      await sleep(2000);
      const st = connState();
      if (st === "connecting") sawConnecting = true;

      const b = blocker();
      if (b) {
        if (b.kind === "captcha" || b.kind === "quota") {
          pauseGrab(b.text);
          return "paused";
        }
        if (b.kind === "too_many_sessions") {
          dismissSafe(b.el);
          pauseGrab("Colab 提示有效会话过多（同账号已有其它高配卡在线），请先去「管理会话」检查");
          return "paused";
        }
        if (b.kind === "unavailable") {
          dismissSafe(b.el);
          addLog(`${type} 当前无可用库存`);
          await sleep(800);
          return "next_card";
        }
        if (b.kind === "unknown") {
          pauseGrab(`出现未知弹窗：${b.text}`);
          return "paused";
        }
        dismissSafe(b.el);
      }

      if (st === "connected") {
        const gpu = await waitAssignedGpu(6000);
        if (matchesTarget(gpu, prefs.rotation)) {
          onGrabSuccess(gpu);
          return "grabbed";
        }
        addLog(`${type} 被降级为 ${gpu || "CPU/非目标卡"}，立即断开释放避免扣费…`);
        await disconnectAndDelete();
        S.weConnected = false;
        saveSession();
        return "next_card";
      }

      // 0 延迟捕获后端 CreateAssignment 400 (AssignFailure [4])
      const fail = inspectBridge()?.net?.lastAssignFail;
      if (fail && fail.at >= start) {
        const ui = inspectBridge()?.net?.userInfo;
        const codeText = fail.code != null ? `AssignFailure [${fail.code}]` : `HTTP ${fail.status}`;
        if (fail.code === 4 && ui && (ui.activeCount > 0 || ui.burnRate >= 8)) {
          addLog(`⚠️ ${type} 返回 ${codeText}，且账号正消耗 ${ui.burnRate} CU/h，正在复检号内活跃卡…`);
          const chk = await checkAccountSessions();
          const high = chk.ok && chk.sessions.find((s) => !s.isCurrent && matchesTarget(normalizeModel(s.model) || s.managedId, ["H100", "G4", "A100"]));
          if (high) {
            const lbl = `${normalizeModel(high.model) || high.accel}${high.shape === "hm" ? " 高RAM" : ""}`;
            pauseGrab(`后端返回 ${codeText}：号内「${high.title || "未知笔记本"}」正占着 ${lbl}，请先释放后再抢`);
            return "paused";
          }
        }
        addLog(`${type} 后端返回 ${codeText}（暂无可用库存），立即切换下一步`);
        return "next_card";
      }

      // 快速回落判定：已进入「连接中」后又直接跳回「未连接」，说明后端已拒单，不必傻等 55 秒
      if (sawConnecting && Date.now() - start > 6000 && st === "disconnected") {
        await sleep(1200);
        const bAfter = blocker();
        if (!bAfter && connState() === "disconnected") {
          addLog(`${type} 分配未成功（已回退至未连接）`);
          return "next_card";
        }
      }
    }

    if (!S.running) return "stopped";
    if (!sawConnecting && !(await backendReachable())) {
      S.attempt--;
      saveSession();
      addLog(`⚠️ ${type} 未发出有效分配：${NET_DOWN_MSG}（本次不计入尝试次数）`);
      return "next_card";
    }
    addLog(`${type} 在 ${prefs.waitSec} 秒内未完成分配，切换下一步`);
    return "next_card";
  }

  // 执行整轮抢卡：同轮内依次尝试所有已勾选且已解锁的目标卡型
  async function runGrabRound() {
    if (!S.running) return;

    if (!(await waitReady(30000))) {
      return pauseGrab("Colab 页面 30 秒内未就绪（未找到菜单或连接按钮），请刷新页面重试");
    }

    // 首轮启动前（或页面恢复后检测到账号仍有活跃会话消耗时）：自动核查「管理会话」
    const liveUi = inspectBridge()?.net?.userInfo;
    const needPreCheck = prefs.preCheckAccount && (!S.preChecked || (liveUi && liveUi.activeCount > 0));
    if (needPreCheck) {
      addLog("🔎 正在检测账号「管理会话」中是否已有活跃卡…");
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
        const otherHigh = res.sessions.find((s) => {
          if (s.isCurrent) return false;
          const m = normalizeModel(s.model);
          return matchesTarget(m, ["H100", "G4", "A100"]) || (!m && /GPU/i.test(s.accel) && matchesTarget(s.managedId, ["H100", "G4", "A100"]));
        });
        if (otherHigh) {
          const label = `${normalizeModel(otherHigh.model) || otherHigh.accel}${otherHigh.shape === "hm" ? " 高RAM" : ""}`;
          return pauseGrab(
            `检测到号内已有活跃高配卡：「${otherHigh.title || "未知笔记本"}」(${label})！同账号最多同时持有 1 张高配卡，请直接使用或先去「管理会话」释放后再抢`
          );
        }
        const summary = res.sessions
          .map((s) => `${s.title || "未知笔记本"}(${normalizeModel(s.model) || s.accel || "CPU"})`)
          .join("、");
        addLog(`ℹ️ 号内现有会话：${summary}（无高配卡冲突，继续开抢）`);
      } else if (res.ok) {
        addLog("✅ 号内检测通过：当前无其它活跃 GPU 会话，开始抢卡！");
      }
    }

    const candidates = prefs.rotation.filter((t) => !S.lockedTypes.includes(t));
    if (!candidates.length) {
      return pauseGrab(`所选目标卡型（${prefs.rotation.join("/")}）在当前账号均未解锁，请检查订阅权限`);
    }

    S.round = (S.round || 0) + 1;
    saveSession();

    for (let i = 0; i < candidates.length; i++) {
      if (!S.running) return;
      const type = candidates[i];
      const outcome = await trySingleCard(type);
      if (outcome === "grabbed" || outcome === "paused" || outcome === "stopped") return;

      // 同轮还有下一张候选卡时，短暂间隔 3.5 秒直接连试下一张！
      const remaining = prefs.rotation.slice(prefs.rotation.indexOf(type) + 1).filter((t) => !S.lockedTypes.includes(t));
      if (S.running && remaining.length > 0) {
        addLog(`↻ 3.5 秒后继续同轮顺位尝试 ${remaining[0]}…`);
        await sleep(3500);
      }
    }

    if (!S.running) return;
    const unlockedAfter = prefs.rotation.filter((t) => !S.lockedTypes.includes(t));
    if (!unlockedAfter.length) {
      return pauseGrab(`所选目标卡型（${prefs.rotation.join("/")}）在当前账号均未解锁`);
    }
    scheduleNext(true);
  }

  // 防闲置看护（实时计时、20 分钟空闲提醒、意外掉线告警）
  let lastWatchCheck = 0;
  function watchTick() {
    if (!S.watching) return;
    const now = Date.now();
    if (now - lastWatchCheck < 15000) return;
    lastWatchCheck = now;

    const mins = Math.max(1, Math.floor((now - S.grabbedAt) / 60000));
    const b = blocker();
    if (b && b.kind === "idle_disconnect") {
      S.watching = false;
      saveSession();
      setTitle("⚠️已断开");
      addLog(`⚠️ 运行时因闲置已断开！（此前共连接约 ${mins} 分钟）`);
      notify("⚠️ Colab 运行时已断开", `此前抢到的 ${S.grabbedGpu} 已因闲置被回收。`, true, 440);
      return;
    }

    const st = connState();
    if (st === "disconnected") {
      S.watching = false;
      saveSession();
      setTitle("⚠️已断开");
      addLog(`⚠️ ${S.grabbedGpu} 已断开连接（共在线约 ${mins} 分钟）`);
      notify("⚠️ Colab 已断开连接", `${S.grabbedGpu} 当前已断开，已停止计费。`, false, 440);
      return;
    }

    setTitle(`✅${S.grabbedGpu} (${mins}m)`);
    if (!S.idleReminded && mins >= 20 && !anyCellBusy()) {
      S.idleReminded = true;
      saveSession();
      addLog(`💡 已在线 ${mins} 分钟且无单元格运行，注意防闲置回收或及时断开停费`);
      notify(
        `💡 ${S.grabbedGpu} 已空闲连接 ${mins} 分钟`,
        "若跑后台服务，建议点面板「复制防闲置代码」粘到单元格运行；若不用了记得断开连接并删除运行时。",
        false
      );
    }
  }

  let loopBusy = false;
  let viewCache = { at: 0, conn: "unknown", gpu: "" };
  function cachedView() {
    if (Date.now() - viewCache.at > 3000) viewCache = { at: Date.now(), conn: connState(), gpu: assignedGpu() };
    return viewCache;
  }

  async function waitReady(ms) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(800)) {
      if (document.querySelector("colab-connect-button") && find(/^(代码执行程序|Runtime|运行时)$/)) return true;
    }
    return false;
  }

  async function manualAccountCheck() {
    if (loopBusy) return;
    loopBusy = true;
    try {
      addLog("🔎 正在打开「管理会话」检查账号内活跃卡…");
      const res = await checkAccountSessions();
      if (!res.ok) {
        addLog(`❌ 检查失败：${res.error}`);
        return;
      }
      if (!res.sessions.length) {
        addLog("✅ 号内当前没有任何活跃运行时会话（0 张卡在线），可放心开抢！");
        return;
      }
      const lines = res.sessions.map((s, idx) => {
        const m = normalizeModel(s.model) || s.accel || "CPU";
        const ram = s.shape === "hm" ? " · 高RAM" : "";
        const cur = s.isCurrent ? " [当前页]" : "";
        return `  ${idx + 1}. ${s.title || "未知笔记本"} — ${m}${ram}${cur}`;
      });
      addLog(`🔎 检测到号内有 ${res.sessions.length} 个活跃会话：\n${lines.join("\n")}`);
    } finally {
      loopBusy = false;
    }
  }

  function selfCheck() {
    const menu = Boolean(find(/^(代码执行程序|Runtime|运行时)$/));
    const btn = Boolean(document.querySelector("colab-connect-button"));
    const st = connState();
    const gpu = assignedGpu();
    const b = blocker();
    const bridgeOk = Boolean(inspectBridge());
    backendReachable().then((ok) => addLog(`${ok ? "✅" : "❌"} Colab 后端连通性：${ok ? "正常" : NET_DOWN_MSG}`));
    const lines = [
      `${menu ? "✅" : "❌"} 顶部「代码执行程序 / Runtime」菜单`,
      `${btn ? "✅" : "❌"} 右上角连接按钮（文字：${connBtnVisibleText().slice(0, 32) || "无"}）`,
      `${st !== "unknown" ? "✅" : "❌"} 连接状态：${st}`,
      `${st !== "connected" || gpu ? "✅" : "❌"} 当前连接型号：${gpu || (st === "connected" ? "未识别" : "未连接")}`,
      `${bridgeOk ? "✅" : "⚠️"} MAIN 状态桥：${IS_EXT ? "扩展模式" : "独立注入模式"}`,
      `${b ? "⚠️" : "✅"} 弹窗检测：${b ? b.kind + " - " + b.text.slice(0, 40) : "无异常弹窗"}`,
    ];
    addLog("🔍 自检结果 (v1.2.0)：\n" + lines.join("\n"));
  }

  window.__cggTimerId = setInterval(async () => {
    render();
    watchTick();
    if (S.running && !loopBusy && S.nextAt > 0 && Date.now() >= S.nextAt) {
      loopBusy = true;
      try {
        await runGrabRound();
      } finally {
        loopBusy = false;
      }
    }
  }, 1000);

  // ---------------- 中文悬浮窗 UI (v1.2.0) ----------------
  const root = document.createElement("div");
  root.id = "cgg-root";
  root.dataset.ver = "1.2.0";
  root.style.cssText =
    "position:fixed;left:18px;bottom:18px;z-index:2147483647;width:316px;background:#ffffff;color:#1f2328;" +
    "border:1px solid #d0d7de;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.16);" +
    "font:12.5px/1.45 system-ui,-apple-system,'Microsoft YaHei',sans-serif;user-select:none;";
  root.innerHTML = `
    <div id="cgg-hdr" style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;background:#f6f8fa;border-bottom:1px solid #eaeef2;border-radius:12px 12px 0 0;cursor:move;">
      <strong style="font-size:13px;">⚡ Colab GPU 抢卡助手 <span style="font-weight:400;font-size:11px;color:#57606a;">v1.2</span></strong>
      <div>
        <span id="cgg-min" title="折叠 / 展开" style="cursor:pointer;padding:2px 6px;color:#57606a;font-weight:bold;">—</span>
      </div>
    </div>
    <div id="cgg-body" style="padding:10px 12px;">
      <div style="margin-bottom:6px;font-weight:600;color:#24292f;">目标卡型（同轮顺位连试）</div>
      <div style="display:flex;gap:12px;margin-bottom:8px;">
        <label style="cursor:pointer;"><input type="checkbox" data-t="H100"> H100</label>
        <label style="cursor:pointer;"><input type="checkbox" data-t="G4"> G4 (96G)</label>
        <label style="cursor:pointer;"><input type="checkbox" data-t="A100"> A100</label>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:8px;">
        <label style="flex:1;display:flex;justify-content:space-between;align-items:center;">
          <span>轮次间隔(分≥2)</span>
          <input id="cgg-int" type="number" min="2" max="60" style="width:46px;padding:2px 4px;border:1px solid #d0d7de;border-radius:4px;">
        </label>
        <label style="flex:1;display:flex;justify-content:space-between;align-items:center;">
          <span>最多次数(0=∞)</span>
          <input id="cgg-max" type="number" min="0" max="999" style="width:46px;padding:2px 4px;border:1px solid #d0d7de;border-radius:4px;">
        </label>
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:5px;cursor:pointer;color:#444;">
        <input id="cgg-precheck" type="checkbox">
        <span>开抢前自动检测号内是否已有卡</span>
      </label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:9px;cursor:pointer;color:#444;">
        <input id="cgg-watch" type="checkbox">
        <span>抢到后开启防闲置看护与计时提醒</span>
      </label>
      <div style="display:flex;gap:8px;margin-bottom:7px;">
        <button id="cgg-start" style="flex:1;padding:7px 0;border:0;border-radius:6px;background:#1a73e8;color:#fff;font-weight:600;cursor:pointer;">开始抢卡</button>
        <button id="cgg-stop" style="flex:1;padding:7px 0;border:1px solid #d0d7de;border-radius:6px;background:#f6f8fa;color:#24292f;cursor:pointer;">停止</button>
      </div>
      <div style="display:flex;gap:5px;margin-bottom:8px;">
        <button id="cgg-acct" title="打开管理会话检查本账号是否已占有 GPU" style="flex:2;padding:5px 0;border:1px dashed #8c959f;border-radius:6px;background:#fff;color:#1a73e8;font-size:11.5px;cursor:pointer;">
          🔎 查号内卡
        </button>
        <button id="cgg-copy" style="flex:2.2;padding:5px 0;border:1px dashed #8c959f;border-radius:6px;background:#fff;color:#0969da;font-size:11.5px;cursor:pointer;">
          📋 防闲置代码
        </button>
        <button id="cgg-check" title="检查插件能否识别当前 Colab 页面" style="flex:1.5;padding:5px 0;border:1px dashed #8c959f;border-radius:6px;background:#fff;color:#57606a;font-size:11.5px;cursor:pointer;">
          🔍 自检
        </button>
      </div>
      <div id="cgg-status" style="padding:6px 8px;background:#f3f6fb;border-radius:6px;font-size:12px;word-break:break-all;"></div>
      <div id="cgg-cu" style="margin-top:4px;font-size:11px;color:#0969da;display:none;"></div>
      <div id="cgg-stats" style="margin-top:3px;font-size:11px;color:#57606a;"></div>
      <div id="cgg-log" style="margin-top:6px;max-height:130px;overflow:auto;font:11px/1.4 Consolas,monospace;color:#57606a;white-space:pre-wrap;user-select:text;"></div>
      <div style="margin-top:6px;font-size:11px;color:#8c959f;">💡 挂机时把此标签页拖成独立窗口，避免浏览器后台节流。</div>
    </div>
  `;
  document.body.appendChild(root);

  const $ = (sel) => root.querySelector(sel);

  (() => {
    const hdr = $("#cgg-hdr");
    let dx = 0, dy = 0, dragging = false;
    hdr.addEventListener("mousedown", (e) => {
      if (e.target.id === "cgg-min") return;
      dragging = true;
      const r = root.getBoundingClientRect();
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      root.style.left = Math.max(0, Math.min(innerWidth - 120, e.clientX - dx)) + "px";
      root.style.top = Math.max(0, Math.min(innerHeight - 48, e.clientY - dy)) + "px";
      root.style.bottom = "auto";
    });
    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  })();

  $("#cgg-min").onclick = () => {
    const body = $("#cgg-body");
    const hidden = body.style.display === "none";
    body.style.display = hidden ? "" : "none";
    $("#cgg-min").textContent = hidden ? "—" : "□";
  };

  function syncPrefsToUi() {
    root.querySelectorAll("input[data-t]").forEach((c) => {
      c.checked = prefs.rotation.includes(c.dataset.t);
    });
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    $("#cgg-precheck").checked = prefs.preCheckAccount !== false;
    $("#cgg-watch").checked = Boolean(prefs.idleWatch);
  }

  function readPrefsFromUi() {
    const rotation = [...root.querySelectorAll("input[data-t]")].filter((c) => c.checked).map((c) => c.dataset.t);
    prefs = {
      ...prefs,
      rotation,
      intervalMin: Math.max(2, Number($("#cgg-int").value) || 3),
      maxAttempts: Math.min(999, Math.max(0, Math.floor(Number($("#cgg-max").value)) || 0)),
      preCheckAccount: $("#cgg-precheck").checked,
      idleWatch: $("#cgg-watch").checked,
    };
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    savePrefsStorage(prefs);
    return rotation;
  }

  let lastLogText = "";
  function render() {
    const stMap = { connected: "已连接", connecting: "连接中", disconnected: "未连接", unknown: "加载中" };
    const view = cachedView();
    const gpu = view.gpu;
    let badge = "⚪ 空闲";
    if (S.running || S.watching) {
      setTabProtection(true);
    }
    if (S.running) {
      const waitSec = S.nextAt > Date.now() ? ` · ${Math.ceil((S.nextAt - Date.now()) / 1000)}秒后下一轮` : "";
      badge = `🟢 抢卡中 #${attemptLabel()}${waitSec}`;
    } else if (S.watching) {
      const mins = Math.max(0, Math.floor((Date.now() - S.grabbedAt) / 60000));
      badge = `🛡️ 看护中 (${S.grabbedGpu} · 已连 ${mins}分)`;
    }
    $("#cgg-status").textContent = `${badge} ｜ 运行时：${stMap[view.conn]}${gpu ? " (" + gpu + ")" : ""}`;
    const ui = inspectBridge()?.net?.userInfo;
    const cuEl = $("#cgg-cu");
    if (ui && ui.cu != null) {
      cuEl.style.display = "";
      cuEl.textContent = `💳 余额：${ui.cu.toFixed(1)} CU ｜ 速率：${ui.burnRate}/h ｜ 活跃会话：${ui.activeCount}`;
    } else {
      cuEl.style.display = "none";
    }
    const stats = Object.entries(S.stats || {})
      .map(([k, v]) => `${k}×${v}`)
      .join("  ");
    $("#cgg-stats").textContent = stats ? `累计尝试：${stats}` : "";
    const logText = S.log.join("\n");
    if (logText !== lastLogText) {
      $("#cgg-log").textContent = logText;
      lastLogText = logText;
    }
  }

  $("#cgg-start").onclick = async () => {
    if (S.running || loopBusy) return;
    const rotation = readPrefsFromUi();
    if (!rotation.length) {
      alert("请至少勾选一种目标 GPU 卡型（H100 / G4 / A100）。");
      return;
    }
    if (!IS_EXT && typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
    S.running = true;
    S.watching = false;
    S.round = 0;
    S.attempt = 0;
    S.nextAt = 0;
    S.weConnected = false;
    S.preChecked = false;
    S.lockedTypes = [];
    S.stats = {};
    saveSession();
    setTabProtection(true);
    addLog(
      `🚀 启动抢卡：${rotation.join(" → ")}（同轮连试，轮间约 ${prefs.intervalMin} 分钟，${
        unlimited() ? "不限次数直至抢到" : "最多 " + prefs.maxAttempts + " 次"
      }）`
    );
    loopBusy = true;
    try {
      await runGrabRound();
    } finally {
      loopBusy = false;
    }
  };

  $("#cgg-stop").onclick = () => stopAll("已手动停止");
  $("#cgg-acct").onclick = () => manualAccountCheck();
  $("#cgg-check").onclick = () => selfCheck();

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
      } else if (msg.type === "remoteStop" && S.running) {
        stopAll(msg.reason || "其它标签页已抢到卡");
      }
    });
  }

  loadPrefsStorage((saved) => {
    if (saved) prefs = { ...PREF_DEFAULTS, ...saved };
    syncPrefsToUi();
    render();
    if (S.running || S.watching) {
      setTabProtection(true);
    }
    if (S.running) {
      if (!S.nextAt || S.nextAt < Date.now() + 3000) S.nextAt = Date.now() + 4000;
      saveSession();
      addLog("页面刷新就绪，按倒计时准备下一轮连试…");
    }
  });
})();
