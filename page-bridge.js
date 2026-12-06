// Colab GPU 抢卡助手 - MAIN 世界只读状态桥与防降级守卫 (page-bridge.js) v2.0.2
// 职责：
// 1) 只读旁路观测 GetUserInfo / ListAssignments / CreateAssignment / GetAssignment / /api/colab/resources；
// 2) 直接读取 kernel.getCurrentSession() / kernel.runtime 获取 100% 准确的真实 GPU 型号，杜绝新卡刚连接时误判为 CPU；
// 3) 在抢卡或冷却期间，精准拦截 Colab 前端自动回退发起的非目标 GetAssignment / CreateAssignment 降级请求；
// 4) 提供无弹窗的 kernel 会话查询、快速释放与状态复位接口。
(() => {
  "use strict";
  const VER = "2.0.2";
  if (window.__cggMainBridgeVer === VER) return;
  window.__cggMainBridgeV11 = true;
  window.__cggMainBridgeVer = VER;

  const net = (window.__cggNet = window.__cggNet || {});
  net.userInfo = net.userInfo ?? null;
  net.assignments = net.assignments ?? null;
  net.lastAssignFail = net.lastAssignFail ?? null;
  net.lastAssignOk = net.lastAssignOk ?? null;
  net.lastResources = net.lastResources ?? null;
  net.blockedCount = Number(net.blockedCount || 0);
  net.lastBlocked = net.lastBlocked ?? null;

  const guard = (window.__cggGuard = window.__cggGuard || {});
  guard.mode = guard.mode || "off"; // "off" | "grab" | "cooldown"
  guard.allowedModel = guard.allowedModel || "";
  guard.allowedShape = Number(guard.allowedShape || 0);
  guard.at = Number(guard.at || 0);

  function safeParseColabJson(text) {
    if (!text) return null;
    const cleaned = text.replace(/^\)\]\}'\s*\n?/, "").trim();
    if (!cleaned.startsWith("[") && !cleaned.startsWith("{")) return null;
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }

  function inspectAssignmentBody(body) {
    if (typeof body !== "string" || !body.trim().startsWith("[")) return null;
    try {
      const d = JSON.parse(body);
      if (!Array.isArray(d) || d.length < 7) return null;
      return {
        variant: Number(d[5] || 0),
        model: String(d[6] || "").toUpperCase(),
        shape: Number(d[7] || 0),
      };
    } catch {
      return null;
    }
  }

  function shouldBlockRpc(url, body) {
    if (!url || !/RuntimeService\/(?:CreateAssignment|GetAssignment)/.test(url)) return null;
    const g = window.__cggGuard;
    if (!g || g.mode === "off") return null;
    if (g.at && Date.now() - g.at > 600000) return null;
    const info = inspectAssignmentBody(body);
    if (!info) return null;

    if (g.mode === "cooldown") {
      return `冷却期阻止后台重试 (${info.model || "variant:" + info.variant})`;
    }
    if (g.mode === "grab" && g.allowedModel) {
      const wantModel = String(g.allowedModel).toUpperCase();
      if (info.variant !== 1 || info.model !== wantModel) {
        return `拦截降级回退请求 (${info.model || "TPU/CPU"} != 目标 ${wantModel})`;
      }
      if (g.allowedShape && info.shape && info.shape !== g.allowedShape) {
        return `拦截规格不符请求 (${info.model} shape=${info.shape} != ${g.allowedShape})`;
      }
    }
    return null;
  }

  function observeRpc(url, status, bodyText) {
    if (!url || typeof url !== "string") return;
    try {
      if (url.includes("UserInfoService/GetUserInfo") && status === 200) {
        const d = safeParseColabJson(bodyText);
        if (Array.isArray(d)) {
          const gpuGroup = Array.isArray(d[2]) ? d[2].find((g) => Array.isArray(g) && g[0] === 1 && Array.isArray(x_g(g))) : null;
          function x_g(g) { return g[1]; }
          net.userInfo = {
            cu: typeof d[1] === "number" ? d[1] : null,
            unlockedGpus: gpuGroup ? gpuGroup[1].map(String) : [],
            burnRate: typeof d[4] === "number" ? d[4] : 0,
            activeCount: typeof d[5] === "number" ? d[5] : 0,
            at: Date.now(),
          };
        }
      } else if (url.includes("RuntimeService/ListAssignments") && status === 200) {
        const d = safeParseColabJson(bodyText);
        const list = Array.isArray(d) && Array.isArray(d[0]) ? d[0] : [];
        net.assignments = list
          .filter((a) => Array.isArray(a) && typeof a[0] === "string")
          .map((a) => ({
            managedId: String(a[0]),
            model: String(a[3] || ""),
            shape: /-hm-/i.test(String(a[0])) || a[2] === 2 ? "hm" : "s",
          }));
      } else if (/RuntimeService\/(?:CreateAssignment|GetAssignment)/.test(url)) {
        if (url.includes("CreateAssignment") && status >= 400) {
          const codeMatch = bodyText && bodyText.match(/AssignFailure[^\d]*(\d+)/i);
          net.lastAssignFail = {
            status,
            code: codeMatch ? Number(codeMatch[1]) : null,
            snippet: String(bodyText || "").slice(0, 160),
            at: Date.now(),
          };
        } else if (status === 200) {
          const d = safeParseColabJson(bodyText);
          if (Array.isArray(d) && typeof d[0] === "string") {
            net.lastAssignOk = {
              managedId: String(d[0]),
              variant: Number(d[1] || 0),
              shape: Number(d[2] || 0) === 2 ? "hm" : "s",
              model: String(d[3] || ""),
              at: Date.now(),
            };
          } else {
            const idMatch = bodyText && bodyText.match(/(?:gpu|tpu)-[a-z0-9-]+/i);
            if (idMatch) {
              net.lastAssignOk = { managedId: idMatch[0], model: "", shape: "", at: Date.now() };
            }
          }
        }
      } else if (url.includes("/api/colab/resources") && status === 200) {
        const d = safeParseColabJson(bodyText);
        if (d && Array.isArray(d.gpus)) {
          net.lastResources = {
            gpuNames: d.gpus.map((g) => String(g?.name || "")).filter(Boolean),
            at: Date.now(),
          };
        }
      }
    } catch {}
  }

  if (!window.__cggOrigFetch && typeof window.fetch === "function") {
    window.__cggOrigFetch = window.fetch;
  }
  if (!window.__cggOrigXhrOpen) {
    window.__cggOrigXhrOpen = XMLHttpRequest.prototype.open;
    window.__cggOrigXhrSend = XMLHttpRequest.prototype.send;
  }

  const OBSERVE_RE = /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment|GetAssignment)|\/api\/colab\/resources/;

  if (typeof window.__cggOrigFetch === "function") {
    const origFetch = window.__cggOrigFetch;
    window.fetch = function (...args) {
      const req = args[0];
      const url = typeof req === "string" ? req : req?.url || "";
      const init = args[1] || {};
      const reason = shouldBlockRpc(url, init.body);
      if (reason) {
        net.blockedCount = Number(net.blockedCount || 0) + 1;
        net.lastBlocked = { reason, at: Date.now() };
        return Promise.reject(new DOMException(reason, "AbortError"));
      }
      const p = origFetch.apply(this, args);
      if (url && OBSERVE_RE.test(url)) {
        p.then((res) => {
          try {
            res.clone().text().then((txt) => observeRpc(url, res.status, txt)).catch(() => {});
          } catch {}
        }).catch(() => {});
      }
      return p;
    };
  }

  const origOpen = window.__cggOrigXhrOpen;
  const origSend = window.__cggOrigXhrSend;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__cggUrl = typeof url === "string" ? url : "";
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body, ...rest) {
    const reason = shouldBlockRpc(this.__cggUrl, body);
    if (reason) {
      net.blockedCount = Number(net.blockedCount || 0) + 1;
      net.lastBlocked = { reason, at: Date.now() };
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
      this.addEventListener("load", () => {
        try {
          observeRpc(this.__cggUrl, this.status, typeof this.responseText === "string" ? this.responseText : "");
        } catch {}
      });
    }
    return origSend.call(this, body, ...rest);
  };

  function extractModelFromObj(root, maxDepth = 4, seen = new WeakSet()) {
    if (!root || typeof root !== "object" || seen.has(root) || maxDepth < 0) return null;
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

    if (typeof root.tunnelUrl === "string" && /\/tun\/m\/([a-z0-9-]+)/i.test(root.tunnelUrl)) {
      const mId = root.tunnelUrl.match(/\/tun\/m\/([a-z0-9-]+)/i)[1];
      return {
        model: String(root.acceleratorModel || ""),
        accel: String(root.accelerator || ""),
        shape: "",
        managedId: mId,
      };
    }

    for (const key of ["endpoint", "session", "currentSession", "kernel", "assignment", "runtime", "notebookSettings"]) {
      try {
        if (root[key] && typeof root[key] === "object") {
          const hit = extractModelFromObj(root[key], maxDepth - 1, seen);
          if (hit) return hit;
        }
      } catch {}
    }
    return null;
  }

  function getKernel() {
    const btn = document.querySelector("colab-connect-button");
    return btn?.notebook?.getKernel?.() || null;
  }

  function mapSessionObj(s, curSession) {
    const tun = s?.tunnelEndpoint || {};
    const accelObj = s?.accelerator && typeof s.accelerator === "object" ? s.accelerator : {};
    const isCur = Boolean(
      curSession &&
        ((s.equals && s.equals(curSession)) ||
          (tun.managedId && curSession.tunnelEndpoint?.managedId === tun.managedId) ||
          (s.sessionId && curSession.sessionId === s.sessionId))
    );
    return {
      title: String(s?.title || ""),
      model: String(tun.acceleratorModel || accelObj.model || ""),
      accel: String(tun.accelerator || accelObj.display_name || accelObj.name || ""),
      shape: String(tun.shape || ""),
      managedId: String(tun.managedId || ""),
      isCurrent: isCur,
    };
  }

  function inspectColabState() {
    const sessions = [];
    const dlg = document.querySelector("colab-sessions-dialog");
    if (dlg && dlg.shadowRoot) {
      dlg.shadowRoot.querySelectorAll("colab-session").forEach((cs) => {
        try {
          const s = cs.session || cs._session || {};
          const item = mapSessionObj(s, null);
          item.isCurrent = Boolean(cs.isCurrentSession);
          sessions.push(item);
        } catch {}
      });
    }

    const btn = document.querySelector("colab-connect-button");
    const k = getKernel();
    let current = null;

    // 1. 最可靠来源：直接读取 kernel.getEndpoint() / getCurrentSession() 与 runtime
    try {
      const ep = k?.getEndpoint?.();
      if (ep) current = extractModelFromObj(ep, 1);
      if (!current || (!current.model && !current.managedId)) {
        const curSess = k?.getCurrentSession?.();
        if (curSess) current = extractModelFromObj(curSess, 2);
      }
      if ((!current || (!current.model && !current.managedId)) && k?.runtime) {
        current = extractModelFromObj(k.runtime, 2);
      }
      if ((!current || (!current.model && !current.managedId)) && btn?.runtime) {
        current = extractModelFromObj(btn.runtime, 2);
      }
    } catch {}

    // 2. 回退读取 DOM 组件树上的 tunnelEndpoint
    if (!current || (!current.model && !current.managedId)) {
      for (const sel of ["colab-connect-button", "colab-sessions-dialog", "colab-usage-display", "colab-status-bar"]) {
        const el = document.querySelector(sel);
        if (el) {
          current = extractModelFromObj(el, 4);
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
      net,
      guard,
    };
  }

  window.__cggInspectFn = inspectColabState;

  if (!window.__cggBridgeListenersV202Ep) {
    window.__cggBridgeListenersV202Ep = true;

    document.addEventListener("cgg:inspect", () => {
      try {
        const fn = window.__cggInspectFn || inspectColabState;
        document.documentElement.setAttribute("data-cgg-bridge", JSON.stringify(fn()));
      } catch {}
    });

    document.addEventListener("cgg:set-guard", () => {
      try {
        const raw = document.documentElement.getAttribute("data-cgg-guard");
        if (raw) {
          const next = JSON.parse(raw);
          guard.mode = next.mode || "off";
          guard.allowedModel = next.allowedModel || "";
          guard.allowedShape = Number(next.allowedShape || 0);
          guard.at = Date.now();
        }
      } catch {}
    });

    document.addEventListener("cgg:action", async () => {
      let out = { ok: false, error: "unknown" };
      try {
        const raw = document.documentElement.getAttribute("data-cgg-action");
        const req = JSON.parse(raw || "{}");
        const k = getKernel();
        if (req.cmd === "listSessions") {
          if (!k || typeof k.listNotebookSessions !== "function") {
            out = { ok: false, error: "no_kernel_api" };
          } else {
            const list = await k.listNotebookSessions();
            const cur = typeof k.getCurrentSession === "function" ? k.getCurrentSession() : null;
            out = {
              ok: true,
              sessions: Array.isArray(list) ? list.map((s) => mapSessionObj(s, cur)) : [],
            };
          }
        } else if (req.cmd === "unassignCurrent") {
          if (!k || typeof k.unassignCurrentVm !== "function") {
            out = { ok: false, error: "no_kernel_api" };
          } else {
            await k.unassignCurrentVm({ skipConfirm: true });
            try { k.disconnect?.(true); } catch {}
            try { k.setState?.("connect"); } catch {}
            out = { ok: true };
          }
        } else if (req.cmd === "abortConnecting") {
          if (k) {
            try { k.disconnect?.(true); } catch {}
            try { k.setState?.("connect"); } catch {}
          }
          out = { ok: true, kernelState: k?.getState ? String(k.getState()) : "" };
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
})();
