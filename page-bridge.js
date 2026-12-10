// GPU 抢卡助手 - 第三代 MAIN 世界状态桥、五层防误删硬锁与笔记本一键执行引擎 (page-bridge.js) v3.0.0
// 多重防误删保障（Fail-Closed 架构）+ Gen 3 自动化能力：
// 1) 旁路实时采集 GetUserInfo / ListAssignments / CreateAssignment / GetAssignment / /api/colab/resources；
// 2) 直接读取 kernel.getEndpoint() / getCurrentSession() / runtime 获取真实硬件型号，杜绝未渲染完误判为 CPU；
// 3) 自动释放前缀哨兵（unassignCurrent）：多源交叉核验，遇到任何 H100/G4/A100 或未证实低配卡直接硬阻断删除；
// 4) 网络层（fetch + XHR）对 RuntimeService/DeleteAssignment 实施单次令牌与高配卡 ID 硬拦截；
// 5) Gen 3 新增：一键自动运行笔记本（全部运行 / 首格代码 / 自动注入防闲置保活）与用户授权定时安全关卡（scheduledShutdown）。
(() => {
  "use strict";
  const VER = "3.0.0";
  if (window.__cggMainBridgeVer === VER) return;
  window.__cggMainBridgeV11 = true;
  window.__cggMainBridgeVer = VER;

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
  guard.mode = guard.mode || "off"; // "off" | "grab" | "cooldown"
  guard.allowedModel = guard.allowedModel || "";
  guard.allowedShape = Number(guard.allowedShape || 0);
  guard.at = Number(guard.at || 0);

  let allowDeleteToken = null; // { managedId: string, expiresAt: number }

  const HIGH_TIER_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100)\b|gpu-(?:h100|g4|a100)-/i;
  const KNOWN_GPU_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100|L4|T4|V100|P100|v6e-\d+|v5e-\d+)\b/i;

  function normModel(raw) {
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
    const idM = s.match(/^(?:gpu|tpu)-([a-z0-9]+)-/i);
    if (idM) return normModel(idM[1]);
    return s;
  }

  function isHighTier(raw) {
    if (!raw) return false;
    return /^(H100|G4|A100)$/i.test(normModel(raw)) || HIGH_TIER_RE.test(String(raw));
  }

  function isSafeLowTier(raw) {
    return /^(L4|T4|V100|P100|CPU|v\de\s*TPU|v\de-\d+.*)$/i.test(normModel(raw));
  }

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

  function extractDeleteManagedId(body) {
    if (typeof body !== "string") return "";
    try {
      const d = JSON.parse(body.trim());
      if (Array.isArray(d) && typeof d[0] === "string") return d[0];
    } catch {}
    const m = body.match(/((?:gpu|tpu|cpu)-[a-z0-9-]+)/i);
    return m ? m[1] : "";
  }

  function shouldBlockRpc(url, body) {
    if (!url) return null;
    const g = window.__cggGuard;
    const guardActive = Boolean(g && g.mode !== "off" && (!g.at || Date.now() - g.at <= 600000));

    // 网络层删除硬闸门：仅在自动抢卡/冷却期间生效（空闲/手动操作不干扰），严禁删除高配卡或未持单次令牌的删除
    if (/RuntimeService\/DeleteAssignment/.test(url)) {
      if (!guardActive) return null;
      const targetId = extractDeleteManagedId(body);
      if (targetId && isHighTier(targetId)) {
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
          const gpuGroup = Array.isArray(d[2]) ? d[2].find((g) => Array.isArray(g) && g[0] === 1 && Array.isArray(g[1])) : null;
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
          .map((a) => {
            const managedId = String(a[0]);
            const model = normModel(String(a[3] || "")) || normModel(managedId);
            return {
              managedId,
              model,
              shape: /-hm-/i.test(managedId) || a[2] === 2 ? "hm" : "s",
            };
          });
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
          let entry = null;
          const row = Array.isArray(d) ? (Array.isArray(d[0]) ? d[0] : d) : null;
          if (row && typeof row[0] === "string") {
            const managedId = String(row[0]);
            const model = normModel(String(row[3] || "")) || normModel(managedId);
            entry = {
              managedId,
              variant: Number(row[1] || 0),
              shape: /-hm-/i.test(managedId) || Number(row[2] || 0) === 2 ? "hm" : "s",
              model,
              at: Date.now(),
            };
          } else {
            const idMatch = bodyText && bodyText.match(/(?:gpu|tpu)-[a-z0-9-]+/i);
            if (idMatch) {
              entry = {
                managedId: idMatch[0],
                model: normModel(idMatch[0]),
                shape: /-hm-/i.test(idMatch[0]) ? "hm" : "s",
                at: Date.now(),
              };
            }
          }
          if (entry) {
            net.lastAssignOk = entry;
            if (isHighTier(entry.model) || isHighTier(entry.managedId)) {
              net.lastHighTierAssign = { ...entry };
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

  const OBSERVE_RE =
    /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment|GetAssignment)|\/api\/colab\/resources/;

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
      (tun.acceleratorModel ||
        tun.managedId ||
        (typeof tun.accelerator === "string" && /^(CPU|GPU|TPU)$/i.test(tun.accelerator)))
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

  function mapSessionObj(s, curSession, curEndpoint) {
    const tun = s?.tunnelEndpoint || {};
    const accelObj = s?.accelerator && typeof s.accelerator === "object" ? s.accelerator : {};
    const epId = curEndpoint?.managedId || curSession?.tunnelEndpoint?.managedId || "";
    const isCur = Boolean(
      (epId && tun.managedId && epId === tun.managedId) ||
        (curSession &&
          ((s.equals && s.equals(curSession)) ||
            (s.sessionId && curSession.sessionId === s.sessionId)))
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
          const item = mapSessionObj(s, null, null);
          item.isCurrent = Boolean(cs.isCurrentSession);
          sessions.push(item);
        } catch {}
      });
    }

    const btn = document.querySelector("colab-connect-button");
    const k = getKernel();
    let current = null;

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

  async function preflightVerifySafeDelete(k, expectedLowTier, protectedModels = []) {
    const signals = [];
    let curManagedId = "";

    let ep = null;
    try {
      ep = k?.getEndpoint?.() || null;
    } catch {}
    const epParsed = ep ? extractModelFromObj(ep, 1) : null;
    if (epParsed) {
      if (epParsed.managedId) curManagedId = epParsed.managedId;
      if (epParsed.model || epParsed.managedId) {
        signals.push({ src: "endpoint", model: normModel(epParsed.model || epParsed.managedId), id: epParsed.managedId });
      }
    }

    if (typeof k?.listNotebookSessions === "function") {
      try {
        const list = await k.listNotebookSessions();
        const curSess = typeof k.getCurrentSession === "function" ? k.getCurrentSession() : null;
        const mapped = (Array.isArray(list) ? list : []).map((s) => mapSessionObj(s, curSess, epParsed));
        const cur = mapped.find((s) => s.isCurrent) || (mapped.length === 1 ? mapped[0] : null);
        if (cur) {
          if (cur.managedId && !curManagedId) curManagedId = cur.managedId;
          const m = normModel(cur.model) || normModel(cur.managedId) || (/^CPU$/i.test(cur.accel) ? "CPU" : "");
          signals.push({ src: "listSessions", model: m, id: cur.managedId, accel: cur.accel });
        }
      } catch {}
    }

    if (curManagedId && Array.isArray(net.assignments)) {
      const hit = net.assignments.find((a) => a.managedId === curManagedId);
      if (hit && hit.model) signals.push({ src: "assignments", model: normModel(hit.model), id: hit.managedId });
    }

    if (net.lastResources && Date.now() - net.lastResources.at < 25000) {
      if (Array.isArray(net.lastResources.gpuNames) && net.lastResources.gpuNames.length) {
        signals.push({ src: "resources", model: normModel(net.lastResources.gpuNames[0]) });
      }
    }

    if (net.lastAssignOk && Date.now() - net.lastAssignOk.at < 60000) {
      if (!curManagedId || !net.lastAssignOk.managedId || curManagedId === net.lastAssignOk.managedId) {
        signals.push({
          src: "lastAssignOk",
          model: normModel(net.lastAssignOk.model || net.lastAssignOk.managedId),
          id: net.lastAssignOk.managedId || "",
        });
      }
    }

    if (net.lastHighTierAssign && Date.now() - net.lastHighTierAssign.at < 45000) {
      if (!curManagedId || !net.lastHighTierAssign.managedId || curManagedId === net.lastHighTierAssign.managedId) {
        signals.push({
          src: "highTierAssign",
          model: normModel(net.lastHighTierAssign.model || net.lastHighTierAssign.managedId),
          id: net.lastHighTierAssign.managedId || "",
        });
      }
    }

    try {
      const barTxt = document.querySelector("colab-status-bar")?.innerText || document.querySelector("colab-status-bar")?.textContent || "";
      const bm = barTxt.match(KNOWN_GPU_RE);
      if (bm) signals.push({ src: "statusBar", model: normModel(bm[1]) });
    } catch {}

    // 硬规则 1：任何渠道一旦出现 H100 / G4 / A100 或用户本次已勾选的目标卡型（如 L4/T4），立刻熔断拦截
    const protectedSet = new Set(
      (Array.isArray(protectedModels) ? protectedModels : []).map((m) => normModel(m)).filter(Boolean)
    );
    const highHit = signals.find(
      (s) => isHighTier(s.model) || isHighTier(s.id) || (s.model && protectedSet.has(normModel(s.model)))
    );
    if (highHit) {
      return {
        allow: false,
        blocked: true,
        actualModel: normModel(highHit.model || highHit.id),
        managedId: curManagedId || highHit.id || "",
        reason: `硬件拦截 [${highHit.src}]：当前为受保护目标卡 ${normModel(highHit.model || highHit.id)}，严禁自动删除`,
      };
    }

    // 硬规则 2：若没有任何来源确认为低配卡，默认拒绝删除（Fail-Closed）
    const lowHit = signals.find((s) => isSafeLowTier(s.model));
    if (!lowHit) {
      return {
        allow: false,
        blocked: true,
        actualModel: "",
        managedId: curManagedId,
        reason: `硬件拦截：未获得权威低配卡确认 (expected=${expectedLowTier || "?"})，拒绝盲删`,
      };
    }

    // 硬规则 3：若多个权威来源互相矛盾，拒绝删除
    const distinctModels = [...new Set(signals.map((s) => s.model).filter(Boolean))];
    if (distinctModels.some((m) => isHighTier(m))) {
      const hm = distinctModels.find((m) => isHighTier(m));
      return {
        allow: false,
        blocked: true,
        actualModel: hm,
        managedId: curManagedId,
        reason: `硬件拦截：信号存在高配卡 ${hm}，禁止删除`,
      };
    }

    return {
      allow: true,
      blocked: false,
      actualModel: lowHit.model,
      managedId: curManagedId || "*",
    };
  }

  function getNotebook() {
    return (
      window.colab?.global?.notebook ||
      document.querySelector("colab-connect-button")?.notebook ||
      null
    );
  }

  function isCodeCell(c) {
    if (!c) return false;
    if (typeof c.isCode === "function") return Boolean(c.isCode());
    if (typeof c.getType === "function") return c.getType() === "code";
    return c.model?.type === "code" || c.getModel?.()?.type === "code";
  }

  async function execNotebookAction(mode, keepaliveCode) {
    const nb = getNotebook();
    const cells = (typeof nb?.getCells === "function" ? nb.getCells() : []) || [];
    const codeCells = cells.filter(isCodeCell);

    const runSingleCell = (cell) => {
      if (!cell) return false;
      if (typeof nb?.runCell === "function") {
        nb.runCell(cell);
        return true;
      }
      if (typeof cell.run === "function") {
        cell.run();
        return true;
      }
      const el = cell.element_ || cell.element || null;
      const btn = el?.querySelector?.("colab-run-button");
      if (btn) {
        (btn.shadowRoot?.querySelector("button") || btn).click();
        return true;
      }
      return false;
    };

    if (mode === "all") {
      if (typeof nb?.runAll === "function") {
        nb.runAll();
        return { ok: true, mode: "all", count: codeCells.length || 1, via: "nb.runAll" };
      }
      const menuRunAll = document.querySelector("#runtime-run-all");
      if (menuRunAll) {
        menuRunAll.click();
        return { ok: true, mode: "all", count: codeCells.length || 1, via: "menu" };
      }
      let ran = 0;
      for (const c of codeCells) {
        if (runSingleCell(c)) ran++;
      }
      return ran > 0 ? { ok: true, mode: "all", count: ran, via: "cells" } : { ok: false, error: "no_runnable_cells" };
    }

    if (mode === "first") {
      if (!codeCells.length) return { ok: false, error: "no_code_cell" };
      const ok = runSingleCell(codeCells[0]);
      return ok ? { ok: true, mode: "first", count: 1 } : { ok: false, error: "run_first_failed" };
    }

    if (mode === "keepalive") {
      const snippet = String(keepaliveCode || "").trim();
      if (!snippet) return { ok: false, error: "empty_keepalive" };
      let target = codeCells.find((c) => {
        try {
          const txt = typeof c.getText === "function" ? c.getText() : "";
          return txt.includes("[CGG-AUTO-KEEPALIVE]");
        } catch {
          return false;
        }
      });
      if (!target && nb) {
        try {
          if (typeof nb.insertCell === "function") {
            target = nb.insertCell(0, { type: "code" });
          } else if (typeof nb.addCell === "function") {
            target = nb.addCell("code", 0);
          }
        } catch {}
        if (!target) {
          document.querySelector("#toolbar-add-code")?.click();
          await new Promise((r) => setTimeout(r, 450));
          const updated = (nb?.getCells?.() || []).filter(isCodeCell);
          target = nb?.getFocusedCell?.() || updated[0] || null;
        }
        if (target) {
          if (typeof target.setText === "function") {
            target.setText(snippet);
          } else {
            const ed = window.monaco?.editor?.getEditors?.()?.find((e) => e.hasTextFocus?.() || e.hasWidgetFocus?.());
            ed?.getModel?.()?.setValue?.(snippet);
          }
        }
      }
      if (!target) return { ok: false, error: "cannot_create_keepalive_cell" };
      const ok = runSingleCell(target);
      return ok ? { ok: true, mode: "keepalive", count: 1 } : { ok: false, error: "run_keepalive_failed" };
    }

    return { ok: false, error: "unknown_mode" };
  }

  window.__cggInspectFn = inspectColabState;
  window.__cggVerifySafeDeleteFn = preflightVerifySafeDelete;

  if (!window.__cggBridgeListenersV300) {
    window.__cggBridgeListenersV300 = true;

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
            let ep = null;
            try { ep = k.getEndpoint?.() || null; } catch {}
            out = {
              ok: true,
              sessions: Array.isArray(list) ? list.map((s) => mapSessionObj(s, cur, ep)) : [],
            };
          }
        } else if (req.cmd === "unassignCurrent") {
          if (!k || typeof k.unassignCurrentVm !== "function") {
            out = { ok: false, error: "no_kernel_api" };
          } else {
            const verifyFn = window.__cggVerifySafeDeleteFn || preflightVerifySafeDelete;
            const check = await verifyFn(k, req.expectedLowTier || "", req.protectedModels || []);
            if (!check.allow) {
              net.deleteBlockedCount = Number(net.deleteBlockedCount || 0) + 1;
              net.lastDeleteBlocked = { reason: check.reason, managedId: check.managedId || "", at: Date.now() };
              out = {
                ok: false,
                blocked: true,
                actualModel: check.actualModel || "",
                reason: check.reason,
              };
            } else {
              allowDeleteToken = { managedId: check.managedId || "*", expiresAt: Date.now() + 8000 };
              try {
                await k.unassignCurrentVm({ skipConfirm: true });
                try { k.disconnect?.(true); } catch {}
                try { k.setState?.("connect"); } catch {}
                out = { ok: true, releasedModel: check.actualModel, managedId: check.managedId };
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
          const nb = getNotebook();
          const cells = (nb?.getCells?.() || []).filter(isCodeCell);
          const busy = cells.some((c) => Boolean(c.isRunning?.() || c.isExecuting?.()));
          out = { ok: true, busy, codeCells: cells.length };
        } else if (req.cmd === "runNotebook") {
          out = await execNotebookAction(String(req.mode || "all"), req.keepaliveCode || "");
        } else if (req.cmd === "scheduledShutdown" && req.confirmScheduled === true) {
          // 仅由用户显式设定的「定时自动关卡停费」到点触发：先中断运行中单元格，再签发单次令牌安全释放当前实例
          try {
            getNotebook()?.interruptExecution?.();
          } catch {}
          if (!k || typeof k.unassignCurrentVm !== "function") {
            out = { ok: false, error: "no_kernel_api" };
          } else {
            let curId = "";
            try {
              curId = String(k.getEndpoint?.()?.managedId || "");
            } catch {}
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
})();
