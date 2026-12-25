// GPU 抢卡助手 - 第三代 MAIN 世界状态桥、五层防误删硬锁与笔记本一键执行引擎 (page-bridge.js) v3.2.1
// 多重防误删保障（Fail-Closed 架构）+ Gen 3.2 升级能力：
// 1) 旁路实时采集 GetUserInfo / ListAssignments / CreateAssignment / GetAssignment / /api/colab/resources（含真实 GPU 显存 GiB）；
// 2) 直接读取 kernel.getEndpoint() / getCurrentSession() / runtime 获取真实硬件型号，杜绝未渲染完误判为 CPU；
// 3) 自动释放前缀哨兵（unassignCurrent）：多源交叉核验，遇到任何受保护高配卡或未证实低配卡直接硬阻断删除；
//    受控低显存 A100 (40GB < 60GB) 校验：仅在用户显式勾选「仅收 A100 80GB」且权威显存证实为 40GB 时方放行单次释放令牌；
// 4) 网络层（fetch + XHR）对 RuntimeService/DeleteAssignment 实施单次加密令牌与高配卡 ID 硬拦截；
// 5) Gen 3.2 新增：笔记本硬件元数据读取、后端活跃会话轻量探测（识别标签页 WS 假断连）、单元格输出隧道 URL 扫描与精准 GPU 显存探测。
(() => {
  "use strict";
  const VER = "3.2.1";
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

  let allowDeleteToken = null; // { managedId: string, expiresAt: number, allowLowVramA100?: boolean }

  const HIGH_TIER_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100)\b|gpu-(?:h100|g4|a100)-/i;
  const KNOWN_GPU_RE = /\b(H100|RTX\s*PRO\s*6000|G4|A100|L4|T4|V100|P100|v6e-\d+|v5e-\d+)\b/i;
  const TUNNEL_URL_GLOBAL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi;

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

  function parseNumericMemoryGiB(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n >= 1e9) return Math.round((n / 1073741824) * 10) / 10; // Bytes -> GiB
    if (n >= 1024) return Math.round((n / 1024) * 10) / 10; // MiB -> GiB
    if (n >= 4 && n <= 256) return Math.round(n * 10) / 10; // already GiB
    return 0;
  }

  function extractGpuVramGiB(gpuObj) {
    if (!gpuObj || typeof gpuObj !== "object") return 0;
    const fields = [
      gpuObj.memoryTotalBytes,
      gpuObj.totalMemoryBytes,
      gpuObj.memory_total_bytes,
      gpuObj.memoryLimitBytes,
      gpuObj.memoryLimit,
      gpuObj.memoryTotal,
      gpuObj.vramBytes,
      gpuObj.vram,
    ];
    for (const f of fields) {
      const gib = parseNumericMemoryGiB(f);
      if (gib >= 8) return gib;
    }
    const name = String(gpuObj.name || "");
    const m = name.match(/\b(96|80|48|40|24|22\.5|16|15)\s*GB\b/i);
    if (m) return parseFloat(m[1]);
    return 0;
  }

  function extractVramFromDomText() {
    try {
      const candidates = [
        document.querySelector("colab-usage-display")?.innerText || "",
        document.querySelector("colab-usage-display")?.shadowRoot?.textContent || "",
        document.querySelector("colab-connect-button")?.innerText || "",
        document.querySelector("colab-connect-button")?.shadowRoot?.textContent || "",
        document.querySelector("colab-status-bar")?.innerText || "",
      ];
      for (const raw of candidates) {
        if (!raw) continue;
        // 匹配 "GPU RAM ... / 40.0 GB" 或 "GPU 内存 ... / 80.0 GB"
        const mRam = raw.match(/GPU\s*(?:RAM|内存|显存)[^/\n]{0,30}\/\s*(\d+(?:\.\d+)?)\s*(?:GB|GiB)/i);
        if (mRam) {
          const val = parseFloat(mRam[1]);
          if (val >= 8 && val <= 256) return val;
        }
        const mModel = raw.match(/A100[^0-9]{0,16}(40|80)\s*GB/i);
        if (mModel) return parseFloat(mModel[1]);
      }
    } catch {}
    return 0;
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
      const tokValid = Boolean(
        allowDeleteToken &&
          allowDeleteToken.expiresAt > Date.now() &&
          (!targetId || allowDeleteToken.managedId === targetId || allowDeleteToken.managedId === "*")
      );
      if (targetId && isHighTier(targetId)) {
        // 仅允许经显式核验为 40GB 残血 A100 的单次受控令牌放行，H100/G4/80GB A100 永久硬阻断
        const isAuthorizedLowVramA100 = Boolean(
          tokValid &&
            allowDeleteToken.allowLowVramA100 === true &&
            !/^gpu-(?:h100|g4)-/i.test(targetId) &&
            (allowDeleteToken.managedId === targetId || allowDeleteToken.managedId === "*")
        );
        if (!isAuthorizedLowVramA100) {
          const msg = `网络层拦截 DeleteAssignment：严禁自动删除高配卡 (${targetId})`;
          net.deleteBlockedCount = Number(net.deleteBlockedCount || 0) + 1;
          net.lastDeleteBlocked = { reason: msg, managedId: targetId, at: Date.now() };
          return msg;
        }
        return null;
      }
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
          const snippet = String(bodyText || "").slice(0, 180);
          const isRateLimit =
            status === 429 || /rate.?limit|too.?many.?request|resource_exhausted|quota/i.test(snippet);
          net.lastAssignFail = {
            status,
            code: codeMatch ? Number(codeMatch[1]) : null,
            isRateLimit,
            isBadRequest: status === 400 && !codeMatch,
            isServerErr: status >= 500,
            snippet,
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
          const gpus = d.gpus.map((g) => ({
            name: String(g?.name || ""),
            vramGiB: extractGpuVramGiB(g),
            memoryTotalBytes: Number(g?.memoryTotalBytes || g?.totalMemoryBytes || 0) || 0,
            memoryUsedBytes: Number(g?.memoryUsedBytes || g?.usedMemoryBytes || 0) || 0,
          }));
          const maxVramGiB = gpus.reduce((mx, g) => Math.max(mx, g.vramGiB || 0), 0);
          net.lastResources = {
            gpuNames: gpus.map((g) => g.name).filter(Boolean),
            gpus,
            maxVramGiB,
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

    let notebookMeta = null;
    try {
      const nb = getNotebook();
      const meta =
        (typeof nb?.getMetadata === "function" ? nb.getMetadata() : null) ||
        nb?.model?.metadata ||
        nb?.getModel?.()?.metadata ||
        null;
      if (meta && typeof meta === "object") {
        notebookMeta = {
          accelerator: String(meta.accelerator || ""),
          gpuClass: String(meta.gpuClass || meta.gpu_class || ""),
          machineShape: String(meta.machine_shape || meta.machineShape || ""),
        };
      }
    } catch {}

    return {
      sessions,
      current,
      connectState: btn?.connectState ? String(btn.connectState) : "",
      kernelState,
      notebookMeta,
      net,
      guard,
    };
  }

  function probeGpuVramInfo() {
    const resFresh = net.lastResources && Date.now() - net.lastResources.at < 45000 ? net.lastResources : null;
    const resVram = resFresh ? Number(resFresh.maxVramGiB || 0) : 0;
    const domVram = extractVramFromDomText();
    const gpuName = resFresh?.gpuNames?.[0] || "";
    const vramGiB = resVram > 0 ? resVram : domVram;
    return {
      ok: true,
      vramGiB,
      source: resVram > 0 ? "resources" : domVram > 0 ? "dom" : "unknown",
      gpuName,
      gpus: resFresh?.gpus || [],
      at: resFresh?.at || Date.now(),
    };
  }

  async function preflightVerifySafeDelete(k, expectedLowTier, protectedModels = [], opts = {}) {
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

    // 特殊受控放行路径（仅限用户显式开启「A100 仅收 80GB」且经权威显存证实为 40GB A100，严禁放行 H100/G4/80GB A100）
    if (opts && opts.allowLowVramA100 === true) {
      const hasHigherTier = signals.some((s) => /^(H100|G4)$/i.test(normModel(s.model || s.id)));
      const hasA100 = signals.some((s) => normModel(s.model || s.id) === "A100");
      const vramProbe = probeGpuVramInfo();
      const verifiedVram = vramProbe.vramGiB || Number(opts.observedVramGiB || 0);
      const idSafeNotHigher = !curManagedId || !/^gpu-(?:h100|g4)-/i.test(curManagedId);
      if (!hasHigherTier && hasA100 && idSafeNotHigher && verifiedVram >= 10 && verifiedVram < 60 && vramProbe.vramGiB >= 10 && vramProbe.vramGiB < 60) {
        return {
          allow: true,
          blocked: false,
          allowLowVramA100: true,
          actualModel: `A100(${verifiedVram}GB)`,
          managedId: curManagedId || "*",
        };
      }
      return {
        allow: false,
        blocked: true,
        actualModel: hasHigherTier ? "H100/G4" : hasA100 ? "A100" : "",
        managedId: curManagedId,
        reason: `硬件拦截：未能双重证实为 40GB A100 (vram=${verifiedVram || "?"}GB, id=${curManagedId || "?"})，拒绝释放`,
      };
    }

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

  function scanNotebookTunnelUrls() {
    const urls = [];
    const seen = new Set();
    const pushFromText = (txt) => {
      if (!txt || typeof txt !== "string") return;
      const matches = txt.match(TUNNEL_URL_GLOBAL_RE);
      if (!matches) return;
      for (const raw of matches) {
        const clean = raw.replace(/\/+$/, "");
        if (!seen.has(clean)) {
          seen.add(clean);
          urls.push(clean);
        } else {
          // 保留最后一次出现的顺序（代表最新重连生成的隧道）
          const idx = urls.indexOf(clean);
          if (idx >= 0) {
            urls.splice(idx, 1);
            urls.push(clean);
          }
        }
      }
    };

    try {
      const nb = getNotebook();
      const cells = (typeof nb?.getCells === "function" ? nb.getCells() : []) || [];
      for (const c of cells) {
        if (!isCodeCell(c)) continue;
        try {
          const outputs =
            (typeof c.getOutputs === "function" ? c.getOutputs() : null) ||
            c.model?.outputs ||
            c.getModel?.()?.outputs ||
            [];
          if (Array.isArray(outputs)) {
            for (const o of outputs) {
              if (!o) continue;
              if (typeof o.text === "string") pushFromText(o.text);
              else if (Array.isArray(o.text)) pushFromText(o.text.join(""));
              else if (o.data && typeof o.data === "object") {
                for (const v of Object.values(o.data)) {
                  if (typeof v === "string") pushFromText(v);
                  else if (Array.isArray(v)) pushFromText(v.join(""));
                }
              }
            }
          }
        } catch {}
        try {
          const el = c.element_ || c.element || null;
          if (el) {
            const outEl = el.querySelector?.("colab-output-area, .output_area, .output-content");
            if (outEl) pushFromText(outEl.innerText || outEl.textContent || "");
          }
        } catch {}
      }
    } catch {}

    // 补充扫描 iframe 输出区（同源或可访问输出块）
    try {
      document.querySelectorAll("pre, code, .output-content, .output_text").forEach((el) => {
        if (el.closest?.("#cgg-root")) return;
        pushFromText(el.textContent || "");
      });
    } catch {}

    return { ok: true, urls, latest: urls.length ? urls[urls.length - 1] : "" };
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

  if (!window.__cggBridgeListenersV310) {
    window.__cggBridgeListenersV310 = true;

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
        } else if (req.cmd === "probeGpuVram") {
          out = probeGpuVramInfo();
        } else if (req.cmd === "scanTunnelUrls") {
          out = scanNotebookTunnelUrls();
        } else if (req.cmd === "unassignCurrent") {
          if (!k || typeof k.unassignCurrentVm !== "function") {
            out = { ok: false, error: "no_kernel_api" };
          } else {
            const verifyFn = window.__cggVerifySafeDeleteFn || preflightVerifySafeDelete;
            const check = await verifyFn(k, req.expectedLowTier || "", req.protectedModels || [], {
              allowLowVramA100: req.allowLowVramA100 === true,
              observedVramGiB: Number(req.observedVramGiB || 0),
            });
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
              allowDeleteToken = {
                managedId: check.managedId || "*",
                expiresAt: Date.now() + 8000,
                allowLowVramA100: check.allowLowVramA100 === true,
              };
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
          // 仅由用户显式设定的「定时/空闲自动关卡停费」到点触发：先中断运行中单元格，再签发单次令牌安全释放当前实例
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
