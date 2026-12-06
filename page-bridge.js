// Colab GPU 抢卡助手 - MAIN 世界只读状态桥 (page-bridge.js) v1.2.0
// 职责：
// 1) 在不申请额外权限、不修改任何请求/响应的前提下，只读旁路观测 Colab 后端响应（计算单元、消耗速率、AssignFailure 400、活跃会话）；
// 2) 读取 Colab Web Components 上的真实型号与「管理会话」列表，供 content.js 精准判卡与零延迟无货判定。
(() => {
  "use strict";
  if (window.__cggMainBridgeVer === "1.2.0") return;
  window.__cggMainBridgeV11 = true;
  window.__cggMainBridgeVer = "1.2.0";

  const net = (window.__cggNet = window.__cggNet || {
    userInfo: null,
    assignments: null,
    lastAssignFail: null,
    lastAssignOk: null,
  });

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
          .map((a) => ({
            managedId: String(a[0]),
            model: String(a[3] || ""),
            shape: /-hm-/i.test(String(a[0])) || a[2] === 2 ? "hm" : "s",
          }));
      } else if (url.includes("RuntimeService/CreateAssignment")) {
        if (status >= 400) {
          const codeMatch = bodyText && bodyText.match(/AssignFailure[^\d]*(\d+)/i);
          net.lastAssignFail = {
            status,
            code: codeMatch ? Number(codeMatch[1]) : null,
            snippet: String(bodyText || "").slice(0, 160),
            at: Date.now(),
          };
        } else if (status === 200) {
          const idMatch = bodyText && bodyText.match(/(?:gpu|tpu)-[a-z0-9-]+/i);
          net.lastAssignOk = {
            managedId: idMatch ? idMatch[0] : "",
            at: Date.now(),
          };
        }
      }
    } catch {}
  }

  // 只读旁路包装 fetch 与 XHR（绝不修改参数或返回值）
  if (!window.__cggRpcHooked) {
    window.__cggRpcHooked = true;
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (...args) {
        const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
        const p = origFetch.apply(this, args);
        if (url && /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment)/.test(url)) {
          p.then((res) => {
            try {
              res.clone().text().then((txt) => observeRpc(url, res.status, txt)).catch(() => {});
            } catch {}
          }).catch(() => {});
        }
        return p;
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__cggUrl = typeof url === "string" ? url : "";
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
      if (this.__cggUrl && /UserInfoService\/GetUserInfo|RuntimeService\/(?:ListAssignments|CreateAssignment)/.test(this.__cggUrl)) {
        this.addEventListener("load", () => {
          try {
            observeRpc(this.__cggUrl, this.status, typeof this.responseText === "string" ? this.responseText : "");
          } catch {}
        });
      }
      return origSend.apply(this, args);
    };
  }

  function extractModelFromObj(root, maxDepth = 3, seen = new WeakSet()) {
    if (!root || typeof root !== "object" || seen.has(root) || maxDepth < 0) return null;
    seen.add(root);

    const tun = root.tunnelEndpoint;
    if (tun && typeof tun === "object") {
      const m = tun.acceleratorModel || "";
      const id = tun.managedId || "";
      if (m || id) {
        return {
          model: String(m),
          accel: String(tun.accelerator || ""),
          shape: String(tun.shape || ""),
          managedId: String(id),
        };
      }
    }

    for (const key of ["session", "currentSession", "kernel", "assignment", "runtime", "notebookSettings"]) {
      try {
        if (root[key] && typeof root[key] === "object") {
          const hit = extractModelFromObj(root[key], maxDepth - 1, seen);
          if (hit) return hit;
        }
      } catch {}
    }
    return null;
  }

  function inspectColabState() {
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
        current = extractModelFromObj(el, 3);
        if (current && (current.model || current.managedId)) break;
      }
    }

    return { sessions, current, net };
  }

  document.addEventListener("cgg:inspect", () => {
    try {
      document.documentElement.setAttribute("data-cgg-bridge", JSON.stringify(inspectColabState()));
    } catch {}
  });
})();
