// GPU 抢卡助手 (for Google Colab) v3.0.0 [GEN 3 · 第三代全自动工作站]
// v3.0.0 核心跨代升级：
// 1) ⚡ 一键极速启动引擎：单键应用最优高配策略开抢，并在命中目标 GPU 后自动拉起笔记本任务（全部运行 / 首格部署 / 自动注入防闲置保活）；
// 2) ⏰ 双向智能定时中心：支持「预约时刻/倒计时自动开抢」与「按运行时长/指定时刻自动安全关卡停费（含 60s 防误关预警与一键取消）」，配合 MV3 chrome.alarms 精准唤醒；
// 3) 🎨 第三代模块化工作站 UI：全新深邃流光顶栏、实时双倒计时徽章、紧凑分区卡片与纯手动按需触发机制；
// 4) 🛡️ 完整继承五层 Fail-Closed 硬件防误删硬锁、防 L4/T4 静默降级、Web Worker 防节流与 Screen WakeLock 防休眠。
(() => {
  "use strict";
  const CURRENT_VER = "3.0.0";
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
  const oldRoot = document.getElementById("cgg-root");
  if (oldRoot) oldRoot.remove();
  window.__colabGpuGrabberV1 = true;
  window.__colabGpuGrabberVer = CURRENT_VER;

  const IS_EXT = typeof chrome !== "undefined" && Boolean(chrome?.runtime?.id);
  const SESSION_KEY = "cgg_tab_state_v1";
  const LOCAL_PREF_KEY = "cgg_prefs_v1";
  const VM_BIRTH_KEY = "cgg_vm_birth_v1";
  const GITHUB_LATEST_API = "https://api.github.com/repos/liraelcelebrate-beep/colab-gpu-grabber/releases/latest";

  // 独立注入模式（如未先单独加载 page-bridge.js）自动补齐与 page-bridge v2.2.0 等价的硬件守卫
  if (!IS_EXT && window.__cggMainBridgeVer !== CURRENT_VER) {
    window.__cggMainBridgeV11 = true;
    window.__cggMainBridgeVer = CURRENT_VER;
    const net = (window.__cggNet = window.__cggNet || {});
    net.userInfo = net.userInfo ?? null;
    net.assignments = net.assignments ?? null;
    net.lastAssignFail = net.lastAssignFail ?? null;
    net.lastAssignOk = net.lastAssignOk ?? null;
    net.lastHighTierAssign = net.lastHighTierAssign ?? null;
    net.lastResources = net.lastResources ?? null;
    net.blockedCount = Number(net.blockedCount || 0);
    net.lastBlocked = net.lastBlocked ?? null;
    net.deleteBlockedCount = Number(net.deleteBlockedCount || 0);
    net.lastDeleteBlocked = net.lastDeleteBlocked ?? null;

    const guard = (window.__cggGuard = window.__cggGuard || {});
    guard.mode = guard.mode || "off";
    guard.allowedModel = guard.allowedModel || "";
    guard.allowedShape = Number(guard.allowedShape || 0);
    guard.at = Number(guard.at || 0);

    let allowDeleteToken = null;
    const FB_HIGH_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100)\b|gpu-(?:h100|g4|a100)-/i;
    const FB_KNOWN_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100|L4|T4|V100|P100|v6e-\d+|v5e-\d+)\b/i;
    const fbNorm = (raw) => {
      if (!raw) return "";
      const s = String(raw).trim();
      if (/H100|^gpu-h100-/i.test(s)) return "H100";
      if (/\bG4\b|RTX\s*PRO\s*6000|^gpu-g4-/i.test(s)) return "G4";
      if (/A100|^gpu-a100-/i.test(s)) return "A100";
      if (/\bL4\b|^gpu-l4-/i.test(s)) return "L4";
      if (/\bT4\b|^gpu-t4-/i.test(s)) return "T4";
      if (/V100|^gpu-v100-/i.test(s)) return "V100";
      if (/P100|^gpu-p100-/i.test(s)) return "P100";
      if (/v6e/i.test(s)) return "v6e TPU";
      if (/v5e/i.test(s)) return "v5e TPU";
      if (/^CPU$|^cpu-/i.test(s)) return "CPU";
      const m = s.match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
      return m ? fbNorm(m[1]) : s;
    };
    const fbIsHigh = (raw) => Boolean(raw) && (/^(H100|G4|A100)$/i.test(fbNorm(raw)) || FB_HIGH_RE.test(String(raw)));
    const fbIsLow = (raw) => /^(L4|T4|V100|P100|CPU|v\de\s*TPU|v\de-\d+.*)$/i.test(fbNorm(raw));

    const parseColab = (txt) => {
      if (!txt) return null;
      const c = txt.replace(/^\)\]\}'\s*\n?/, "").trim();
      if (!c.startsWith("[") && !c.startsWith("{")) return null;
      try { return JSON.parse(c); } catch { return null; }
    };
    const extractDeleteId = (body) => {
      if (typeof body !== "string") return "";
      try {
        const d = JSON.parse(body.trim());
        if (Array.isArray(d) && typeof d[0] === "string") return d[0];
      } catch {}
      const m = body.match(/((?:gpu|tpu|cpu)-[a-z0-9-]+)/i);
      return m ? m[1] : "";
    };
    const shouldBlock = (url, body) => {
      if (!url) return null;
      const g = window.__cggGuard;
      const guardActive = Boolean(g && g.mode !== "off" && (!g.at || Date.now() - g.at <= 600000));
      if (/RuntimeService\/DeleteAssignment/.test(url)) {
        if (!guardActive) return null;
        const targetId = extractDeleteId(body);
        if (targetId && fbIsHigh(targetId)) {
          const msg = `网络层拦截 DeleteAssignment：严禁自动删除高配卡 (${targetId})`;
          net.deleteBlockedCount = Number(net.deleteBlockedCount || 0) + 1;
          net.lastDeleteBlocked = { reason: msg, managedId: targetId, at: Date.now() };
          return msg;
        }
        const tokValid = Boolean(
          allowDeleteToken &&
            allowDeleteToken.expiresAt > Date.now() &&
            (!targetId || allowDeleteToken.managedId === targetId || allowDeleteToken.managedId === "*")
        );
        if (!tokValid) {
          const msg = `网络层拦截未授权自动删除 (${targetId || "unknown"})`;
          net.deleteBlockedCount = Number(net.deleteBlockedCount || 0) + 1;
          net.lastDeleteBlocked = { reason: msg, managedId: targetId, at: Date.now() };
          return msg;
        }
        return null;
      }
      if (!/RuntimeService\/(?:CreateAssignment|GetAssignment)/.test(url)) return null;
      if (!guardActive) return null;
      if (typeof body !== "string" || !body.trim().startsWith("[")) return null;
      try {
        const d = JSON.parse(body);
        if (!Array.isArray(d) || d.length < 7) return null;
        const variant = Number(d[5] || 0);
        const model = String(d[6] || "").toUpperCase();
        const shape = Number(d[7] || 0);
        if (g.mode === "cooldown") return `冷却期阻止后台重试 (${model || "variant:" + variant})`;
        if (g.mode === "grab" && g.allowedModel) {
          const want = String(g.allowedModel).toUpperCase();
          if (variant !== 1 || model !== want) return `拦截降级回退请求 (${model || "TPU/CPU"} != ${want})`;
          if (g.allowedShape && shape && shape !== g.allowedShape) return `拦截规格不符 (${model} shape=${shape})`;
        }
      } catch {}
      return null;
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
            .map((a) => {
              const managedId = String(a[0]);
              return { managedId, model: fbNorm(String(a[3] || "")) || fbNorm(managedId), shape: /-hm-/i.test(managedId) || a[2] === 2 ? "hm" : "s" };
            });
        } else if (/RuntimeService\/(?:CreateAssignment|GetAssignment)/.test(url)) {
          if (url.includes("CreateAssignment") && status >= 400) {
            const m = body && body.match(/AssignFailure[^\d]*(\d+)/i);
            net.lastAssignFail = { status, code: m ? Number(m[1]) : null, snippet: String(body || "").slice(0, 160), at: Date.now() };
          } else if (status === 200) {
            const d = parseColab(body);
            const row = Array.isArray(d) ? (Array.isArray(d[0]) ? d[0] : d) : null;
            let entry = null;
            if (row && typeof row[0] === "string") {
              const managedId = String(row[0]);
              entry = {
                managedId,
                variant: Number(row[1] || 0),
                shape: /-hm-/i.test(managedId) || Number(row[2] || 0) === 2 ? "hm" : "s",
                model: fbNorm(String(row[3] || "")) || fbNorm(managedId),
                at: Date.now(),
              };
            } else {
              const idMatch = body && body.match(/(?:gpu|tpu)-[a-z0-9-]+/i);
              if (idMatch) entry = { managedId: idMatch[0], model: fbNorm(idMatch[0]), shape: /-hm-/i.test(idMatch[0]) ? "hm" : "s", at: Date.now() };
            }
            if (entry) {
              net.lastAssignOk = entry;
              if (fbIsHigh(entry.model) || fbIsHigh(entry.managedId)) net.lastHighTierAssign = { ...entry };
            }
          }
        } else if (url.includes("/api/colab/resources") && status === 200) {
          const d = parseColab(body);
          if (d && Array.isArray(d.gpus)) {
            net.lastResources = { gpuNames: d.gpus.map((g) => String(g?.name || "")).filter(Boolean), at: Date.now() };
          }
        }
      } catch {}
    };
    if (!window.__cggOrigFetch && typeof window.fetch === "function") window.__cggOrigFetch = window.fetch;
    if (!window.__cggOrigXhrOpen) {
      window.__cggOrigXhrOpen = XMLHttpRequest.prototype.open;
      window.__cggOrigXhrSend = XMLHttpRequest.prototype.send;
    }
    const OBSERVE_RE = /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment|GetAssignment)|\/api\/colab\/resources/;
    if (typeof window.__cggOrigFetch === "function") {
      const oFetch = window.__cggOrigFetch;
      window.fetch = function (...args) {
        const req = args[0];
        const u = typeof req === "string" ? req : req?.url || "";
        const init = args[1] || {};
        const r = shouldBlock(u, init.body);
        if (r) {
          net.blockedCount = Number(net.blockedCount || 0) + 1;
          net.lastBlocked = { reason: r, at: Date.now() };
          return Promise.reject(new DOMException(r, "AbortError"));
        }
        const p = oFetch.apply(this, args);
        if (u && OBSERVE_RE.test(u)) {
          p.then((res) => { try { res.clone().text().then((t) => observe(u, res.status, t)).catch(() => {}); } catch {} }).catch(() => {});
        }
        return p;
      };
    }
    const oOpen = window.__cggOrigXhrOpen;
    const oSend = window.__cggOrigXhrSend;
    XMLHttpRequest.prototype.open = function (m, u, ...rest) {
      this.__cggUrl = typeof u === "string" ? u : "";
      return oOpen.call(this, m, u, ...rest);
    };
    XMLHttpRequest.prototype.send = function (body, ...rest) {
      const r = shouldBlock(this.__cggUrl, body);
      if (r) {
        net.blockedCount = Number(net.blockedCount || 0) + 1;
        net.lastBlocked = { reason: r, at: Date.now() };
        const self = this;
        try {
          Object.defineProperty(self, "readyState", { configurable: true, get: () => 4 });
          Object.defineProperty(self, "status", { configurable: true, get: () => 0 });
          Object.defineProperty(self, "statusText", { configurable: true, get: () => "" });
          Object.defineProperty(self, "responseText", { configurable: true, get: () => "" });
          Object.defineProperty(self, "response", { configurable: true, get: () => "" });
        } catch {}
        setTimeout(() => {
          try { self.dispatchEvent(new Event("readystatechange")); } catch {}
          try { self.dispatchEvent(new ProgressEvent("error")); } catch {}
          try { self.dispatchEvent(new ProgressEvent("loadend")); } catch {}
        }, 0);
        return;
      }
      if (this.__cggUrl && OBSERVE_RE.test(this.__cggUrl)) {
        this.addEventListener("load", () => { try { observe(this.__cggUrl, this.status, typeof this.responseText === "string" ? this.responseText : ""); } catch {} });
      }
      return oSend.call(this, body, ...rest);
    };
    if (!window.__cggBridgeListenersV300) {
      window.__cggBridgeListenersV300 = true;
      document.addEventListener("cgg:set-guard", () => {
        try {
          const next = JSON.parse(document.documentElement.getAttribute("data-cgg-guard") || "{}");
          guard.mode = next.mode || "off";
          guard.allowedModel = next.allowedModel || "";
          guard.allowedShape = Number(next.allowedShape || 0);
          guard.at = Date.now();
        } catch {}
      });
      document.addEventListener("cgg:action", async () => {
        let out = { ok: false, error: "unknown" };
        try {
          const req = JSON.parse(document.documentElement.getAttribute("data-cgg-action") || "{}");
          const k = document.querySelector("colab-connect-button")?.notebook?.getKernel?.() || null;
          if (req.cmd === "listSessions") {
            if (!k?.listNotebookSessions) out = { ok: false, error: "no_kernel_api" };
            else {
              const list = await k.listNotebookSessions();
              const cur = k.getCurrentSession ? k.getCurrentSession() : null;
              let ep = null;
              try { ep = k.getEndpoint?.() || null; } catch {}
              out = {
                ok: true,
                sessions: (Array.isArray(list) ? list : []).map((s) => {
                  const tun = s?.tunnelEndpoint || {};
                  const acc = s?.accelerator && typeof s.accelerator === "object" ? s.accelerator : {};
                  const epId = ep?.managedId || cur?.tunnelEndpoint?.managedId || "";
                  return {
                    title: String(s?.title || ""),
                    model: String(tun.acceleratorModel || acc.model || ""),
                    accel: String(tun.accelerator || acc.display_name || acc.name || ""),
                    shape: String(tun.shape || ""),
                    managedId: String(tun.managedId || ""),
                    isCurrent: Boolean((epId && tun.managedId && epId === tun.managedId) || (cur && ((s.equals && s.equals(cur)) || (s.sessionId && cur.sessionId === s.sessionId)))),
                  };
                }),
              };
            }
          } else if (req.cmd === "unassignCurrent") {
            if (!k?.unassignCurrentVm) out = { ok: false, error: "no_kernel_api" };
            else {
              const signals = [];
              let curId = "";
              let ep = null;
              try { ep = k.getEndpoint?.() || null; } catch {}
              if (ep && (ep.acceleratorModel || ep.managedId)) {
                curId = String(ep.managedId || "");
                signals.push({ src: "endpoint", model: fbNorm(ep.acceleratorModel || curId), id: curId });
              }
              if (typeof k.listNotebookSessions === "function") {
                try {
                  const list = await k.listNotebookSessions();
                  const cur = k.getCurrentSession ? k.getCurrentSession() : null;
                  const rows = (Array.isArray(list) ? list : []).map((s) => ({
                    tun: s?.tunnelEndpoint || {},
                    isCur: Boolean((curId && s?.tunnelEndpoint?.managedId === curId) || (cur && s.equals?.(cur))),
                  }));
                  const hit = rows.find((r) => r.isCur) || (rows.length === 1 ? rows[0] : null);
                  if (hit) {
                    const mId = String(hit.tun.managedId || "");
                    if (mId && !curId) curId = mId;
                    signals.push({ src: "listSessions", model: fbNorm(hit.tun.acceleratorModel || mId || hit.tun.accelerator), id: mId });
                  }
                } catch {}
              }
              if (net.lastResources && Date.now() - net.lastResources.at < 25000 && net.lastResources.gpuNames?.length) {
                signals.push({ src: "resources", model: fbNorm(net.lastResources.gpuNames[0]) });
              }
              if (net.lastAssignOk && Date.now() - net.lastAssignOk.at < 60000 && (!curId || !net.lastAssignOk.managedId || curId === net.lastAssignOk.managedId)) {
                signals.push({ src: "lastAssignOk", model: fbNorm(net.lastAssignOk.model || net.lastAssignOk.managedId), id: net.lastAssignOk.managedId || "" });
              }
              if (net.lastHighTierAssign && Date.now() - net.lastHighTierAssign.at < 45000 && (!curId || !net.lastHighTierAssign.managedId || curId === net.lastHighTierAssign.managedId)) {
                signals.push({ src: "highTierAssign", model: fbNorm(net.lastHighTierAssign.model || net.lastHighTierAssign.managedId), id: net.lastHighTierAssign.managedId || "" });
              }
              try {
                const bm = (document.querySelector("colab-status-bar")?.innerText || "").match(FB_KNOWN_RE);
                if (bm) signals.push({ src: "statusBar", model: fbNorm(bm[1]) });
              } catch {}
              const protSet = new Set((Array.isArray(req.protectedModels) ? req.protectedModels : []).map((m) => fbNorm(m)).filter(Boolean));
              const highHit = signals.find((s) => fbIsHigh(s.model) || fbIsHigh(s.id) || (s.model && protSet.has(fbNorm(s.model))));
              const lowHit = signals.find((s) => fbIsLow(s.model));
              if (highHit || !lowHit) {
                const reason = highHit
                  ? `硬件拦截 [${highHit.src}]：当前为受保护目标卡 ${fbNorm(highHit.model || highHit.id)}，严禁自动删除`
                  : "硬件拦截：未获得权威低配卡确认，拒绝盲删";
                net.deleteBlockedCount = Number(net.deleteBlockedCount || 0) + 1;
                net.lastDeleteBlocked = { reason, managedId: curId || "", at: Date.now() };
                out = { ok: false, blocked: true, actualModel: highHit ? fbNorm(highHit.model || highHit.id) : "", reason };
              } else {
                allowDeleteToken = { managedId: curId || "*", expiresAt: Date.now() + 8000 };
                try {
                  await k.unassignCurrentVm({ skipConfirm: true });
                  try { k.disconnect?.(true); } catch {}
                  try { k.setState?.("connect"); } catch {}
                  out = { ok: true, releasedModel: lowHit.model, managedId: curId };
                } finally {
                  allowDeleteToken = null;
                }
              }
            }
          } else if (req.cmd === "abortConnecting") {
            if (k) {
              try { k.disconnect?.(true); } catch {}
              try { k.setState?.("connect"); } catch {}
            }
            out = { ok: true, kernelState: k?.getState ? String(k.getState()) : "" };
          } else if (req.cmd === "notebookBusy") {
            const nb = window.colab?.global?.notebook || document.querySelector("colab-connect-button")?.notebook || null;
            const cells = (nb?.getCells?.() || []).filter((c) => (typeof c?.isCode === "function" ? c.isCode() : c?.getType?.() === "code"));
            const busy = cells.some((c) => Boolean(c.isRunning?.() || c.isExecuting?.()));
            out = { ok: true, busy, codeCells: cells.length };
          } else if (req.cmd === "runNotebook") {
            const nb = window.colab?.global?.notebook || document.querySelector("colab-connect-button")?.notebook || null;
            const cells = (nb?.getCells?.() || []).filter((c) => (typeof c?.isCode === "function" ? c.isCode() : c?.getType?.() === "code"));
            const runCell = (c) => {
              if (!c) return false;
              if (typeof nb?.runCell === "function") { nb.runCell(c); return true; }
              if (typeof c.run === "function") { c.run(); return true; }
              const btn = (c.element_ || c.element)?.querySelector?.("colab-run-button");
              if (btn) { (btn.shadowRoot?.querySelector("button") || btn).click(); return true; }
              return false;
            };
            const mode = String(req.mode || "all");
            if (mode === "all") {
              if (typeof nb?.runAll === "function") { nb.runAll(); out = { ok: true, mode: "all", count: cells.length || 1 }; }
              else if (document.querySelector("#runtime-run-all")) { document.querySelector("#runtime-run-all").click(); out = { ok: true, mode: "all", count: cells.length || 1 }; }
              else { let ran = 0; for (const c of cells) if (runCell(c)) ran++; out = ran ? { ok: true, mode: "all", count: ran } : { ok: false, error: "no_runnable_cells" }; }
            } else if (mode === "first") {
              out = cells.length && runCell(cells[0]) ? { ok: true, mode: "first", count: 1 } : { ok: false, error: "no_code_cell" };
            } else if (mode === "keepalive") {
              const snippet = String(req.keepaliveCode || "").trim();
              let target = cells.find((c) => String(c.getText?.() || "").includes("[CGG-AUTO-KEEPALIVE]"));
              if (!target && nb) {
                try { target = nb.insertCell?.(0, { type: "code" }) || nb.addCell?.("code", 0); } catch {}
                if (target && typeof target.setText === "function") target.setText(snippet);
              }
              out = target && runCell(target) ? { ok: true, mode: "keepalive", count: 1 } : { ok: false, error: "keepalive_inject_failed" };
            }
          } else if (req.cmd === "scheduledShutdown" && req.confirmScheduled === true) {
            try { (window.colab?.global?.notebook)?.interruptExecution?.(); } catch {}
            if (!k?.unassignCurrentVm) out = { ok: false, error: "no_kernel_api" };
            else {
              let curId = "";
              try { curId = String(k.getEndpoint?.()?.managedId || ""); } catch {}
              guard.mode = "off";
              allowDeleteToken = { managedId: curId || "*", expiresAt: Date.now() + 10000 };
              try {
                await k.unassignCurrentVm({ skipConfirm: true });
                try { k.disconnect?.(true); } catch {}
                try { k.setState?.("connect"); } catch {}
                out = { ok: true, releasedManagedId: curId };
              } finally {
                allowDeleteToken = null;
              }
            }
          }
        } catch (e) {
          out = { ok: false, error: e?.message || String(e) };
        }
        try {
          document.documentElement.setAttribute("data-cgg-action-res", JSON.stringify(out));
          document.dispatchEvent(new CustomEvent("cgg:action-done"));
        } catch {}
      });
    }
  }

  const PREF_DEFAULTS = {
    rotation: ["H100", "G4", "A100"], // 默认只勾 H100/G4/A100；L4/T4 可按需手动勾选
    a100Shape: "both", // "both" | "s" | "hm"
    intervalMin: 0.5,
    maxAttempts: 0,
    waitSec: 55,
    autoRunMode: "none", // "none" | "all" | "first" | "keepalive"
    schedStartEnabled: false,
    schedStartTime: "07:30",
    autoStopEnabled: false,
    autoStopMode: "duration", // "duration" | "clock"
    autoStopHours: 3,
    autoStopClock: "01:00",
    idleWatch: false,
    preCheckAccount: true,
    focusOnGrab: true,
    autoRegrab24h: false,
  };

  const STATE_DEFAULTS = {
    running: false,
    watching: false,
    scheduledStartAt: 0,
    autoStopAt: 0,
    autoStopWarned: false,
    autoRunTriggeredFor: "",
    grabbedGpu: "",
    grabbedManagedId: "",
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
    S.log = S.log.slice(0, 80);
    saveSession();
    render();
    console.log("[GPU抢卡助手 Gen3 v3.0]", msg);
  }

  function sendExtMsg(payload) {
    if (IS_EXT && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(payload).catch(() => {});
    }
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

  const BTN_SEL = "button, md-text-button, md-filled-button, md-outlined-button, md-icon-button, mwc-button, [role=button], [role=menuitem]";

  function matchControlText(el, re) {
    if (re.test(ownText(el))) return true;
    if (el.matches?.(BTN_SEL)) {
      const t = textOf(el);
      if (t && t.length <= 40 && re.test(t)) return true;
    }
    return false;
  }

  function findIn(root, re) {
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && matchControlText(e, re) && onScreen(e));
    return hits.length ? hits[hits.length - 1] : null;
  }

  function findFirstIn(root, re) {
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && matchControlText(e, re) && onScreen(e));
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
    if (/^(更改运行时类型|Change runtime type|正在进行的会话|Active sessions)/i.test(text)) return null;

    if (/captcha|机器人|robot|人机验证|verify you are human/i.test(text)) {
      return { kind: "captcha", text: text.slice(0, 120), el: d };
    }
    // 无害的 Colab 浏览器通知提示框，直接归类为可安全点「不」关闭，不暂停抢卡
    if (/启用浏览器通知|browser notifications|在“设置”中启用/i.test(text)) {
      return { kind: "benign_notice", text: text.slice(0, 120), el: d };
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

  // ---------------- Colab 菜单动作与无弹窗会话核查 ----------------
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
      const r = await openRuntimeMenuItem(/^(管理会话|Manage sessions)$/i);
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

  async function setRuntimeType(type, desiredShape = "hm") {
    // 仅当当前未连接且顶栏连接按钮已经精确匹配目标型号与内存规格时，才跳过打开弹窗
    if (connState() === "disconnected") {
      const btnVis = connBtnVisibleText();
      const hasHighRam = /\b高\s*RAM\b|High-RAM/i.test(btnVis);
      if (
        (type === "H100" && /\bH100\b/i.test(btnVis)) ||
        (type === "G4" && /\bG4\b/i.test(btnVis)) ||
        (type === "A100" && /\bA100\b/i.test(btnVis) && hasHighRam === (desiredShape === "hm")) ||
        (type === "L4" && /\bL4\b/i.test(btnVis) && hasHighRam) ||
        (type === "T4" && /\bT4\b/i.test(btnVis) && hasHighRam)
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
      dismissSafe(dlg);
      await sleep(300);
      return { status: "locked", msg: `当前账号未解锁「${type}」权限` };
    }

    fire(opt);
    if (radio && !radio.checked && radio.getAttribute("aria-checked") !== "true") {
      fire(radio);
    }
    await sleep(220);

    // A100 按策略精确切换「高 RAM」，L4 / T4 若账号已解锁高内存开关也优先开启（H100 / G4 固定高内存为 disabled）
    if (type === "A100" || type === "L4" || type === "T4") {
      const sw =
        deepAll("md-switch, [role=switch]", dlg).find((e) => !e.closest?.("#cgg-root")) ||
        (() => {
          const hrLabel = findIn(dlg, /^(高\s*RAM|High-RAM)$/i);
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

    await sleep(250);
    const saveBtn =
      dlg.querySelector?.('md-filled-button[value="ok"], [dialogaction="ok"]') ||
      findIn(dlg, /^(保存|Save)$/i);
    if (!saveBtn) {
      dismissSafe(dlg);
      return { status: "error", msg: "弹窗中未找到「保存 / Save」按钮" };
    }
    const saveTarget = clickable(saveBtn);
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

  async function disconnectAndDelete(expectedLowTier = "") {
    if (connState() === "disconnected") return { ok: true };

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

    const direct = await bridgeAction("unassignCurrent", { expectedLowTier, protectedModels: prefs.rotation }, 8000);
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

    // 仅当 kernel API 不可用且 UI 明确显示为低配卡且无任何高配信号时，才允许回退菜单删除
    const recheckGpu = assignedGpu(false);
    if (direct.error === "no_kernel_api" && canAutoRelease(recheckGpu) && !detectAnyProtectedSignal()) {
      const r = await openRuntimeMenuItem(/^(断开连接并删除运行时|Disconnect and delete runtime)$/i);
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
    const had = S.autoStopAt > 0;
    S.autoStopAt = 0;
    S.autoStopWarned = false;
    sendExtMsg({ type: "clearAlarms", kind: "stop" });
    sendExtMsg({ type: "clearAlarms", kind: "stop_warn" });
    saveSession();
    const warnBox = document.getElementById("cgg-stop-warn-box");
    if (warnBox) warnBox.style.display = "none";
    if (had && logIt) {
      addLog("🛑 已取消当前定时自动关卡计划（实例继续保留运行）");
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
        notify(
          "🛑 已按定时计划自动关卡停费",
          `到达预设关卡时间 (${new Date(targetAt || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})，GPU 实例已安全释放，不再消耗计算单元。`,
          true,
          [523, 392]
        );
      } else {
        addLog(`⚠️ [定时关卡] 自动释放返回异常 (${res?.error || "未知"})，请手动检查「断开连接并删除运行时」`);
        notify("⚠️ 定时关卡需手动确认", "自动释放接口未返回成功，请检查 Colab 页面会话状态。", true, 440);
      }
    } finally {
      shuttingDownBusy = false;
      render();
    }
  }

  async function triggerAutoRunNotebook(mode, sourceLabel = "抢到自动执行") {
    const m = String(mode || "none");
    if (m === "none") return;
    const modeNames = {
      all: "全部运行 (Run All Cells)",
      first: "运行第 1 个代码单元格",
      keepalive: "自动注入并运行防闲置保活单元格",
    };
    addLog(`🚀 [${sourceLabel}] 正在等待内核就绪并触发「${modeNames[m] || m}」…`);
    await sleep(2400);
    const b = blocker();
    if (b && b.kind === "benign_notice") {
      dismissSafe(b.el);
      await sleep(350);
    }
    const res = await bridgeAction("runNotebook", { mode: m, keepaliveCode: KEEPALIVE_SNIPPET }, 9000);
    if (res?.ok) {
      addLog(`✅ [${sourceLabel}] 已成功启动「${modeNames[m] || m}」！`);
    } else {
      addLog(`⚠️ [${sourceLabel}] 触发未成功 (${res?.error || "未找到可执行代码格"})，可手动点击单元格运行`);
    }
  }

  function onGrabSuccess(gpu) {
    setGuard("off");
    S.running = false;
    S.scheduledStartAt = 0;
    S.nextAt = 0;
    S.grabbedGpu = gpu;
    S.grabbedManagedId = "";
    S.grabbedAt = Date.now();
    S.idleReminded = false;
    S.watching = Boolean(prefs.idleWatch || prefs.autoRegrab24h);
    const curId = syncVmBirthTime();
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
    const ms = prefs.intervalMin * 60000 * (0.8 + Math.random() * 0.4); // ±20% 随机抖动
    S.nextAt = Date.now() + ms;
    saveSession();
    setTitle("💤等待中");
    const canReload = Boolean(reloadPage && IS_EXT);
    addLog(`本轮暂无库存，等待 ${(ms / 60000).toFixed(1)} 分钟后开启下一轮${canReload ? "（即将干净刷新）" : ""}…`);
    if (canReload) setTimeout(() => location.reload(), 1500);
  }

  // 清除页面上的无害或积压确认弹窗（绝不自动点验证码或配额框）
  async function handlePopup(b) {
    if (!b) return "none";
    if (b.kind === "captcha" || b.kind === "quota") {
      pauseGrab(b.text);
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

  // 构建本轮尝试队列（例如 A100 选择双试时自动拆为「标准RAM → 高RAM」）
  function buildRoundTasks() {
    const tasks = [];
    for (const type of prefs.rotation) {
      if (S.lockedTypes.includes(type)) continue;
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

  // 单卡连接监测：返回 "grabbed" | "paused" | "stopped" | "next_card"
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
          onGrabSuccess(gpu);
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

        if (fail.code === 4 && ui && (ui.activeCount > 0 || ui.burnRate >= 8)) {
          addLog(`⚠️ ${label} 返回 ${codeText}，且账号正消耗 ${ui.burnRate} CU/h，正在复检号内活跃卡…`);
          const chk = await checkAccountSessions();
          if (chk.ok && chk.sessions.length) {
            const high = chk.sessions.find((s) => matchesTarget(normalizeModel(s.model) || s.managedId, ["H100", "G4", "A100"]));
            if (high) {
              if (high.isCurrent) {
                onGrabSuccess(normalizeModel(high.model));
                return "grabbed";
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
          onGrabSuccess(lateGpu);
          return "grabbed";
        }
        if (isProtectedHighTier(lateGpu) || !canAutoRelease(lateGpu)) {
          pauseGrab(`超时前检测到连接 ${lateGpu || "未知GPU"}，已暂停保护`);
          return "paused";
        }
      }
    }
    await abortColabLoopToCooldown();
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

    if (!(await waitReady(30000))) {
      return pauseGrab("Colab 页面 30 秒内未就绪（未找到菜单或连接按钮），请刷新页面重试");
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

    const tasks = buildRoundTasks();
    if (!tasks.length) {
      return pauseGrab(`所选目标卡型（${prefs.rotation.join("/")}）在当前账号均未解锁，请检查订阅权限`);
    }

    S.round = (S.round || 0) + 1;
    saveSession();

    for (let i = 0; i < tasks.length; i++) {
      if (!S.running) return;
      const task = tasks[i];
      const outcome = await trySingleCard(task);
      if (outcome === "grabbed" || outcome === "paused" || outcome === "stopped") return;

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
    scheduleNext(false); // v2.0 已内置 MAIN 世界防降级守卫，无需频繁刷新清掉已注入脚本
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
          onGrabSuccess(gpu);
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

  // 防闲置看护 + 24 小时到期自动续抢下一张
  const AUTO_REGRAB_24H_THRESHOLD_MS = 23 * 3600 * 1000; // 满 23h+ 断开或明确弹出最大时长提示时判定为 24h 到期回收
  let lastWatchCheck = 0;
  function watchTick() {
    if (!S.watching) return;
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
      const prevGpu = S.grabbedGpu || "GPU";
      const is24hExpiry = Boolean((b && b.kind === "max_lifetime") || onlineMs >= AUTO_REGRAB_24H_THRESHOLD_MS);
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
        S.nextAt = Date.now() + 2500;
        saveSession();
        setTabProtection(true);
        setTitle("♻️24h续抢");
        addLog(`♻️ ${prevGpu} 已满 24 小时到期回收（累计在线 ${hrs} 小时），自动为您续抢下一张卡！`);
        notify(
          `♻️ ${prevGpu} 24h 到期，正在自动续抢`,
          `前一张卡已运行约 ${hrs} 小时到期回收，已自动开启下一轮抢卡，抢到后将再次弹窗置顶提醒您。`,
          false,
          [660, 880]
        );
        return;
      }

      S.watching = false;
      saveSession();
      setTabProtection(false);
      setTitle("⚠️已断开");
      if (b && b.kind === "idle_disconnect") {
        addLog(`⚠️ ${prevGpu} 因闲置已断开！（在线约 ${mins} 分钟，未满 24h 不自动续抢）`);
        notify("⚠️ Colab 运行时因闲置断开", `此前抢到的 ${prevGpu} 已因闲置回收（未满 24h 未触发自动续抢）。`, true, 440);
      } else {
        addLog(`⚠️ ${prevGpu} 已断开连接（共在线约 ${mins} 分钟，已停止计费）`);
        notify("⚠️ Colab 已断开连接", `${prevGpu} 当前已断开并停止计费。`, false, 440);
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
    for (const end = Date.now() + ms; Date.now() < end; await sleep(800)) {
      if (document.querySelector("colab-connect-button") && find(/^(代码执行程序|Runtime|运行时)$/)) return true;
    }
    return false;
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
    const menu = Boolean(find(/^(代码执行程序|Runtime|运行时)$/));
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
        ? `定时关卡(${formatCountdown(S.autoStopAt - Date.now())})`
        : prefs.autoStopEnabled
          ? "抢到后生效"
          : "关闭";
    const lines = [
      `${menu ? "✅" : "❌"} 顶部「代码执行程序 / Runtime」菜单`,
      `${btn ? "✅" : "❌"} 右上角连接按钮（状态：${st}）`,
      `${st !== "connected" || gpu ? "✅" : "❌"} 当前连接型号：${gpu || (st === "connected" ? "未识别" : "未连接")}`,
      `${br ? "✅" : "⚠️"} MAIN 五层硬锁守卫：已就绪（拦降级 ${br?.net?.blockedCount || 0} 次 ｜ 拦误删 ${delBlk} 次）`,
      `🚀 Gen3 一键执行=${autoRunNames[prefs.autoRunMode || "none"]} ｜ ⏰ ${schedInfo} ｜ 🛑 ${stopInfo}`,
      `⚡ 防节流引擎：计时=${timerMode === "worker" ? "Worker独立线程" : "标准"} ｜ 防休眠=${wakeSentinel ? "已锁定" : "激活后锁定"}`,
      `🔔 抢到强提醒=${prefs.focusOnGrab ? "弹窗置顶+响铃" : "标准通知"} ｜ 24h续抢=${prefs.autoRegrab24h ? "已开启" : "关闭"}`,
      `${b ? "⚠️" : "✅"} 弹窗检测：${b ? b.kind + " - " + b.text.slice(0, 40) : "无异常弹窗"}`,
    ];
    addLog(`🔍 自检结果 (Gen 3 · v${CURRENT_VER})：\n` + lines.join("\n"));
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
      `${prefix} Gen3 v${CURRENT_VER}：${rotation.join(" → ")}（A100:${prefs.a100Shape}，间隔 ${prefs.intervalMin}m，${
        autoMap[prefs.autoRunMode || "none"]
      }${prefs.autoStopEnabled ? "，含定时关卡" : ""}）`
    );
    loopBusy = true;
    try {
      await runGrabRound();
    } finally {
      loopBusy = false;
    }
  }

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

    // 2) 定时自动关卡停费倒计时与 60s 预警检查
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
          if (span) span.textContent = `⚠️ ${Math.ceil(remStop / 1000)} 秒后将定时释放 GPU 停费！`;
        }
        if (!S.autoStopWarned) {
          S.autoStopWarned = true;
          saveSession();
          addLog("⚠️ [定时关卡预警] 距离自动断开并释放 GPU 仅剩 60 秒！如需继续使用请立即点击面板「取消关卡」");
          notify(
            "⚠️ 60 秒后将自动关卡停费！",
            "定时关卡时间即将到达。若仍在跑任务，请点击下方按钮或回面板取消本次关卡。",
            true,
            [660, 440, 660],
            false,
            true
          );
        }
      } else if (warnBox) {
        warnBox.style.display = "none";
      }
    }
  }

  tickHandler = async () => {
    render();
    watchTick();
    await schedulerTick();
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

  // ---------------- 第三代 (Gen 3 · v3.0.0) 模块化工作站悬浮面板 UI ----------------
  const root = document.createElement("div");
  root.id = "cgg-root";
  root.dataset.ver = CURRENT_VER;
  root.dataset.gen = "3";
  root.style.cssText =
    "position:fixed;left:18px;bottom:18px;z-index:2147483647;width:350px;background:#ffffff;color:#1e293b;" +
    "border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 12px 32px rgba(15,23,42,.22);" +
    "font:12px/1.45 system-ui,-apple-system,'Microsoft YaHei',sans-serif;user-select:none;overflow:hidden;";
  root.innerHTML = `
    <div id="cgg-hdr" style="display:flex;justify-content:space-between;align-items:center;padding:10px 13px;background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 58%,#2563eb 100%);color:#ffffff;cursor:move;">
      <div style="display:flex;align-items:center;gap:7px;">
        <strong style="font-size:13.5px;letter-spacing:.2px;">⚡ GPU 抢卡助手</strong>
        <span style="padding:1.5px 7px;border-radius:999px;background:rgba(56,189,248,.22);border:1px solid rgba(125,211,252,.55);color:#e0f2fe;font-size:10.5px;font-weight:700;letter-spacing:.4px;">GEN 3 · v${CURRENT_VER}</span>
      </div>
      <span id="cgg-min" title="折叠 / 展开" style="cursor:pointer;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.12);color:#f8fafc;font-weight:700;">—</span>
    </div>
    <div id="cgg-body" style="padding:10px 12px;background:#ffffff;">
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
      <div style="display:flex;gap:7px;margin-bottom:8px;">
        <button id="cgg-start" style="flex:1.25;padding:6px 0;border:0;border-radius:7px;background:#0f172a;color:#fff;font-weight:600;font-size:12px;cursor:pointer;">▶️ 开始抢卡</button>
        <button id="cgg-stop" style="flex:1;padding:6px 0;border:1px solid #cbd5e1;border-radius:7px;background:#f8fafc;color:#334155;font-weight:600;font-size:12px;cursor:pointer;">⏹ 停止</button>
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
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;font-size:11.5px;">
          <span style="color:#475569;">A100 内存池</span>
          <select id="cgg-a100-shape" style="padding:2px 6px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;font-size:11.5px;">
            <option value="both">标准 + 高RAM 双试 (推荐)</option>
            <option value="s">仅标准 RAM (~9.6 CU/h)</option>
            <option value="hm">仅高 RAM (~13.1 CU/h)</option>
          </select>
        </div>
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
          </select>
          <input id="cgg-autostop-hours" type="number" min="0.2" max="23.5" step="0.5" value="3" style="width:48px;padding:1.5px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
          <input id="cgg-autostop-clock" type="time" value="01:00" style="display:none;padding:1px 4px;border:1px solid #d8b4fe;border-radius:5px;background:#fff;font-size:11.5px;">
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

      <!-- 工具快捷栏 -->
      <div style="display:flex;gap:4px;margin-bottom:7px;">
        <button id="cgg-acct" title="检查本账号是否已占有 GPU" style="flex:1.5;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#1d4ed8;font-size:11px;cursor:pointer;">🔎 查号内卡</button>
        <button id="cgg-copy" title="复制前台防闲置心跳 Python 代码" style="flex:1.5;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#0284c7;font-size:11px;cursor:pointer;">📋 保活代码</button>
        <button id="cgg-check" title="运行第三代全项环境自检" style="flex:1.1;padding:4.5px 0;border:1px dashed #94a3b8;border-radius:6px;background:#fff;color:#475569;font-size:11px;cursor:pointer;">🔍 自检</button>
        <button id="cgg-update" title="手动查询 GitHub 最新 Release（平时零联网）" style="flex:1.5;padding:4.5px 0;border:1px dashed #22c55e;border-radius:6px;background:#fff;color:#15803d;font-size:11px;cursor:pointer;">🔄 检查更新</button>
      </div>

      <!-- 实时遥测状态与日志区 -->
      <div id="cgg-status" style="padding:6px 8px;background:#f1f5f9;border-radius:7px;font-size:11.5px;font-weight:600;color:#0f172a;word-break:break-all;"></div>
      <div id="cgg-sched-bar" style="display:none;margin-top:4px;padding:4px 8px;background:#f3e8ff;border:1px solid #d8b4fe;border-radius:6px;font-size:11px;color:#581c87;justify-content:space-between;align-items:center;"></div>
      <div id="cgg-cu" style="margin-top:4px;font-size:11px;color:#0369a1;font-weight:500;display:none;"></div>
      <div id="cgg-stats" style="margin-top:3px;font-size:11px;color:#64748b;"></div>
      <div id="cgg-log" style="margin-top:6px;max-height:115px;overflow:auto;padding:4px 6px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;font:10.5px/1.42 Consolas,monospace;color:#475569;white-space:pre-wrap;user-select:text;"></div>
      <div style="margin-top:5px;font-size:10.5px;color:#94a3b8;text-align:center;">⚡ Gen 3 全自动版 · 一键启动 · 双向定时 · 五层防误删硬锁</div>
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

  function syncStopInputVisibility() {
    const mode = $("#cgg-autostop-mode").value;
    $("#cgg-autostop-hours").style.display = mode === "clock" ? "none" : "";
    $("#cgg-autostop-clock").style.display = mode === "clock" ? "" : "none";
    $("#cgg-start").textContent = $("#cgg-sched-en").checked ? "⏰ 预约定时开抢" : "▶️ 开始抢卡";
  }

  function syncPrefsToUi() {
    root.querySelectorAll("input[data-t]").forEach((c) => {
      c.checked = prefs.rotation.includes(c.dataset.t);
    });
    $("#cgg-a100-shape").value = prefs.a100Shape || "both";
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    $("#cgg-autorun").value = prefs.autoRunMode || "none";
    $("#cgg-sched-en").checked = Boolean(prefs.schedStartEnabled);
    $("#cgg-sched-time").value = prefs.schedStartTime || "07:30";
    $("#cgg-autostop-en").checked = Boolean(prefs.autoStopEnabled);
    $("#cgg-autostop-mode").value = prefs.autoStopMode || "duration";
    $("#cgg-autostop-hours").value = prefs.autoStopHours ?? 3;
    $("#cgg-autostop-clock").value = prefs.autoStopClock || "01:00";
    $("#cgg-focus-alert").checked = Boolean(prefs.focusOnGrab);
    $("#cgg-regrab-24h").checked = Boolean(prefs.autoRegrab24h);
    $("#cgg-precheck").checked = prefs.preCheckAccount !== false;
    $("#cgg-watch").checked = Boolean(prefs.idleWatch);
    syncStopInputVisibility();
  }

  function readPrefsFromUi() {
    const rotation = [...root.querySelectorAll("input[data-t]")].filter((c) => c.checked).map((c) => c.dataset.t);
    prefs = {
      ...prefs,
      rotation,
      a100Shape: $("#cgg-a100-shape").value || "both",
      intervalMin: Math.max(0.4, Number($("#cgg-int").value) || 0.5),
      maxAttempts: Math.min(999, Math.max(0, Math.floor(Number($("#cgg-max").value)) || 0)),
      autoRunMode: $("#cgg-autorun").value || "none",
      schedStartEnabled: $("#cgg-sched-en").checked,
      schedStartTime: $("#cgg-sched-time").value || "07:30",
      autoStopEnabled: $("#cgg-autostop-en").checked,
      autoStopMode: $("#cgg-autostop-mode").value || "duration",
      autoStopHours: Math.min(23.5, Math.max(0.1, Number($("#cgg-autostop-hours").value) || 3)),
      autoStopClock: $("#cgg-autostop-clock").value || "01:00",
      focusOnGrab: $("#cgg-focus-alert").checked,
      autoRegrab24h: $("#cgg-regrab-24h").checked,
      preCheckAccount: $("#cgg-precheck").checked,
      idleWatch: $("#cgg-watch").checked,
    };
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    $("#cgg-autostop-hours").value = prefs.autoStopHours;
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
    "#cgg-int",
    "#cgg-max",
    "#cgg-autorun",
    "#cgg-sched-en",
    "#cgg-sched-time",
  ].forEach((sel) => {
    $(sel)?.addEventListener("change", () => {
      readPrefsFromUi();
      if (S.grabbedGpu && connState() === "connected") {
        S.watching = Boolean(prefs.idleWatch || prefs.autoRegrab24h);
        saveSession();
      }
    });
  });

  ["#cgg-autostop-en", "#cgg-autostop-mode", "#cgg-autostop-hours", "#cgg-autostop-clock"].forEach((sel) => {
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
    } else if (S.watching) {
      const mins = Math.max(0, Math.floor((now - S.grabbedAt) / 60000));
      badge = `🛡️ 看护中 (${S.grabbedGpu} · ${mins}分)`;
    }
    const gpuLabel = gpu || (view.conn === "connected" && /\(\s*GPU\s*\)|\bGPU\b/i.test(connText()) ? "GPU识别中" : "");
    $("#cgg-status").textContent = `${badge} ｜ 运行时：${stMap[view.conn]}${gpuLabel ? " (" + gpuLabel + ")" : ""}`;

    const schedBar = $("#cgg-sched-bar");
    const schedParts = [];
    if (S.scheduledStartAt > now) {
      const hm = new Date(S.scheduledStartAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      schedParts.push(`⏰ 定时开抢: ${hm} (剩 ${formatCountdown(S.scheduledStartAt - now)})`);
    }
    if (S.autoStopAt > now) {
      const hm = new Date(S.autoStopAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      schedParts.push(`🛑 定时关卡: ${hm} (剩 ${formatCountdown(S.autoStopAt - now)})`);
    }
    if (schedParts.length) {
      schedBar.style.display = "flex";
      schedBar.textContent = schedParts.join(" ｜ ");
    } else {
      schedBar.style.display = "none";
    }

    const br = inspectBridge();
    const ui = br?.net?.userInfo;
    const blkCount = br?.net?.blockedCount || 0;
    const cuEl = $("#cgg-cu");
    if (ui && ui.cu != null) {
      cuEl.style.display = "";
      cuEl.textContent = `💳 ${ui.cu.toFixed(1)} CU ｜ ${ui.burnRate}/h ｜ 会话:${ui.activeCount}${blkCount ? " ｜ 拦降级:" + blkCount : ""}`;
    } else if (blkCount > 0) {
      cuEl.style.display = "";
      cuEl.textContent = `🛡️ 已拦截后台降级回退：${blkCount} 次`;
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
    const origText = "🔄 检查更新";
    btn.textContent = "⏳ 检查中…";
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
