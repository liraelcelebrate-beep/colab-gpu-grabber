// GPU 抢卡助手 (for Google Colab) v1.0 - 页面悬浮窗脚本
// 特点：免装油猴、无需粘贴守卫代码；打开 Colab 点「开始抢卡」即可自动轮换 H100 / G4 / A100。
(() => {
  "use strict";
  if (window.top !== window || window.__colabGpuGrabberV1) return;
  window.__colabGpuGrabberV1 = true;

  const SESSION_KEY = "cgg_tab_state_v1";
  const PREF_DEFAULTS = {
    rotation: ["H100", "G4", "A100"],
    intervalMin: 5,
    maxAttempts: 30,
    waitSec: 75,
    idleWatch: true,
  };
  const STATE_DEFAULTS = {
    running: false,
    watching: false,
    grabbedGpu: "",
    grabbedAt: 0,
    idleReminded: false,
    attempt: 0,
    nextAt: 0,
    weConnected: false,
    stats: {},
    statusText: "空闲",
    log: [],
  };

  const KEEPALIVE_SNIPPET = `# 前台状态心跳监控（每 60 秒打印一次显卡状态，防止后台任务被判闲置回收）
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
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 标题前缀统一用「｜」分隔，每次动态剥离，避免 Colab 自己改标题后前缀叠加或残留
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
      return { ...STATE_DEFAULTS, ...JSON.parse(sessionStorage.getItem(SESSION_KEY) || "{}") };
    } catch {
      return { ...STATE_DEFAULTS };
    }
  }

  function saveSession() {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(S));
    } catch {}
  }

  function addLog(msg) {
    S.statusText = msg;
    S.log.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
    S.log = S.log.slice(0, 50);
    saveSession();
    render();
    console.log("[Colab抢卡助手]", msg);
  }

  function notify(title, message, sticky = false, beepFreq = 0) {
    chrome.runtime.sendMessage({ type: "notify", title, message, sticky }).catch(() => {});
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
        setTimeout(() => { osc.stop(); ac.close(); }, 550);
      } catch {}
    }
  }

  // ---------------- Shadow-DOM 感知选择器 ----------------
  function deepAll(sel, root = document, out = []) {
    if (root.nodeType === 1 && root.shadowRoot) deepAll(sel, root.shadowRoot, out);
    root.querySelectorAll(sel).forEach((e) => out.push(e));
    root.querySelectorAll("*").forEach((e) => e.shadowRoot && deepAll(sel, e.shadowRoot, out));
    return out;
  }

  const parentOf = (el) => el.parentElement || (el.getRootNode() && el.getRootNode().host) || null;

  function onScreen(el, minW = 4, minH = 4) {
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
    ((el.shadowRoot ? el.shadowRoot.textContent : "") + " " + el.textContent).replace(/\s+/g, " ").trim();

  function findIn(root, re) {
    const hits = deepAll("*", root).filter((e) => !e.closest?.("#cgg-root") && re.test(ownText(e)) && onScreen(e));
    return hits.length ? hits[hits.length - 1] : null;
  }

  const find = (re) => findIn(document, re);

  async function waitFind(re, ms = 5000, root = document) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const el = findIn(root, re);
      if (el) return el;
    }
    return null;
  }

  function fire(el) {
    const r = el.getBoundingClientRect();
    const o = {
      bubbles: true, composed: true, cancelable: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, o));
    }
  }

  const clickable = (el) =>
    (el.closest && el.closest("button, md-text-button, md-filled-button, mwc-button, [role=button], [role=menuitem]")) || el;

  const pressEscape = () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));

  function dialogOf(el) {
    for (let p = el, i = 0; p && i < 40; i++, p = parentOf(p)) {
      if (p.matches && p.matches("md-dialog, mwc-dialog, paper-dialog, colab-dialog, dialog, [role=dialog]")) return p;
    }
    return null;
  }

  // ---------------- Colab 状态识别 ----------------
  function connText() {
    const b = document.querySelector("colab-connect-button");
    return b ? textOf(b) : "";
  }

  function connState() {
    const t = connText();
    if (!t) return "unknown";
    if (/重新连接|Reconnect|点击即可连接|Click to connect/i.test(t)) return "disconnected";
    if (/正在|连接中|Connecting|Allocating|分配|初始化|Initializing/i.test(t)) return "connecting";
    if (/磁盘|Disk/i.test(t)) return "connected";
    if (/连接|Connect/i.test(t)) return "disconnected";
    return "unknown";
  }

  // 读取底部状态栏型号（如 "A100（Python 3）" 或 "G4 (Python 3)"）
  function assignedGpu() {
    for (const el of deepAll("button, [role=button]")) {
      if (el.closest?.("#cgg-root")) continue;
      const m = textOf(el).match(/^([A-Za-z0-9.\-_ ]+?)\s*[（(]Python\s*3[）)]$/i);
      if (m) return m[1].trim();
    }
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

  // 严格安全检测：遇到真实验证码或配额弹窗一律暂停，绝不自动点击
  function blocker() {
    if (
      deepAll('iframe[src*="recaptcha"][src*="bframe"], iframe[title*="challenge" i], iframe[title*="验证"]')
        .some((f) => onScreen(f, 150, 150))
    ) {
      return { kind: "captcha", text: "检测到人机验证（reCAPTCHA），请手动完成验证" };
    }
    const d = deepAll("mwc-dialog[open], md-dialog[open], paper-dialog[aria-hidden='false'], colab-dialog, dialog[open]")
      .filter((e) => onScreen(e, 20, 20))[0];
    if (!d) return null;
    const text = textOf(d).slice(0, 140);
    if (/captcha|机器人|robot/i.test(text)) return { kind: "captcha", text, el: d };
    if (/使用限制|用量限制|usage limit|配额|quota/i.test(text)) return { kind: "quota", text, el: d };
    if (/不可用|unavailable|not available|无法连接|cannot connect|can't connect/i.test(text)) {
      return { kind: "unavailable", text, el: d };
    }
    if (/没有活动|inactivity|已断开连接|disconnected/i.test(text)) return { kind: "idle_disconnect", text, el: d };
    return { kind: "unknown", text, el: d };
  }

  function dismissSafe(dlg) {
    // 只允许点击安全的“关闭/取消/确定”，绝不点击“不使用 GPU 连接”
    const b = findIn(dlg, /^(关闭|取消|确定|知道了|Close|Cancel|OK|Dismiss)$/i);
    if (b) {
      fire(clickable(b));
      return true;
    }
    return false;
  }

  // ---------------- Colab 菜单动作 ----------------
  async function openRuntimeMenuItem(re) {
    const menu = find(/^(代码执行程序|Runtime|运行时)$/);
    if (!menu) return "未找到顶部「代码执行程序 / Runtime」菜单";
    fire(menu);
    const item = await waitFind(re, 3000);
    if (!item) {
      pressEscape();
      return "菜单中未找到目标项";
    }
    fire(clickable(item));
    return "ok";
  }

  const TYPE_OPT_RE = {
    H100: /^H100(\s*GPU)?$/i,
    G4: /^G4(\s*GPU)?$/i,
    A100: /^A100(\s*GPU)?$/i,
  };

  async function setRuntimeType(type) {
    const r = await openRuntimeMenuItem(/^(更改运行时类型|Change runtime type)$/);
    if (r !== "ok") return r;
    const opt = await waitFind(TYPE_OPT_RE[type], 6000);
    if (!opt) {
      pressEscape();
      return `未找到「${type}」选项（请确认账号已解锁高配 GPU）`;
    }
    fire(opt);
    for (let p = opt, i = 0; p && i < 5; i++, p = parentOf(p)) {
      const radio = p.matches?.("md-radio, mwc-radio, [role=radio], input[type=radio]")
        ? p
        : p.querySelector?.("md-radio, mwc-radio, [role=radio], input[type=radio]");
      if (radio) {
        if (!radio.checked && radio.getAttribute("aria-checked") !== "true") fire(radio);
        break;
      }
    }
    await sleep(500);
    const dlg = dialogOf(opt) || document;
    const saveBtn = findIn(dlg, /^(保存|Save)$/);
    if (!saveBtn) {
      pressEscape();
      return "弹窗中未找到「保存」按钮";
    }
    fire(clickable(saveBtn));
    await sleep(1500);
    return "ok";
  }

  function clickConnect() {
    const b = document.querySelector("colab-connect-button");
    if (!b) return false;
    const inner = b.shadowRoot && b.shadowRoot.querySelector("#connect, colab-toolbar-button, button, [role=button]");
    fire(inner || b);
    return true;
  }

  async function disconnectAndDelete() {
    const r = await openRuntimeMenuItem(/^(断开连接并删除运行时|Disconnect and delete runtime)$/);
    if (r !== "ok") return r;
    const yes = await waitFind(/^(是|确定|Yes|OK)$/i, 4000);
    if (yes) fire(clickable(yes));
    await sleep(2200);
    return "ok";
  }

  // ---------------- 核心抢卡与看护循环 ----------------
  function setTabProtection(protect) {
    chrome.runtime.sendMessage({ type: "protectTab", discardable: !protect }).catch(() => {});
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
    addLog(`🎉 第 ${S.attempt} 次成功抢到 ${gpu}！（已开始计费）`);
    notify(`🎉 抢到 ${gpu}！`, "Colab 运行时已连接并开始计费。若跑后台任务可点面板「复制保活代码」。", true, 880);
    chrome.runtime.sendMessage({ type: "grabbed", gpu }).catch(() => {});
  }

  function scheduleNext(reloadPage) {
    const ms = prefs.intervalMin * 60000 * (0.8 + Math.random() * 0.4); // ±20% 抖动
    S.nextAt = Date.now() + ms;
    saveSession();
    setTitle("💤等待中");
    addLog(`等待 ${(ms / 60000).toFixed(1)} 分钟后进行下一次尝试…`);
    if (reloadPage) setTimeout(() => location.reload(), 1500);
  }

  async function runOneAttempt() {
    if (!S.running) return;
    if (!unlimited() && S.attempt >= prefs.maxAttempts) {
      S.running = false;
      saveSession();
      document.title = baseTitle();
      addLog(`已达最大次数 (${prefs.maxAttempts})，停止抢卡`);
      notify("Colab 抢卡结束", `已尝试 ${S.attempt} 次仍未抢到目标卡，建议换个时段再试。`, false);
      return;
    }

    S.attempt++;
    S.nextAt = 0;
    saveSession();
    const rot = prefs.rotation;
    const type = rot[(S.attempt - 1) % rot.length];

    // 刷新后 Colab 页面可能还没渲染完，先等菜单和连接按钮就绪，避免误判「找不到菜单」
    if (!(await waitReady(30000))) {
      S.attempt--;
      saveSession();
      return pauseGrab("Colab 页面 30 秒内未加载完成（找不到菜单或连接按钮），请刷新后重试");
    }

    const b0 = blocker();
    if (b0) {
      if (b0.kind === "captcha" || b0.kind === "quota") return pauseGrab(b0.text);
      if (b0.kind === "unknown") return pauseGrab(`发现未识别弹窗：${b0.text}`);
      dismissSafe(b0.el);
      await sleep(800);
    }

    if (connState() === "connected") {
      const gpu = await waitAssignedGpu(4000);
      if (matchesTarget(gpu, rot)) return onGrabSuccess(gpu);
      if (!S.weConnected) {
        // 不是本插件连上的运行时（可能有你的任务），绝不自动删除
        S.attempt--;
        saveSession();
        return pauseGrab(`当前已连接 ${gpu || "非目标运行时"}，为保护你的任务不会自动删除，请先手动断开再开始`);
      }
      addLog(`当前连接为插件分到的 ${gpu || "非目标卡"}，正在释放…`);
      await disconnectAndDelete();
      S.weConnected = false;
      saveSession();
    }

    setTitle(`⏳#${S.attempt} ${type}`);
    addLog(`第 ${attemptLabel()} 次：切换并尝试连接 ${type}…`);
    const sw = await setRuntimeType(type);
    if (sw !== "ok") return pauseGrab(`切换到 ${type} 失败：${sw}`);
    if (!clickConnect()) return pauseGrab("未找到右上角「连接」按钮");
    S.weConnected = true;
    S.stats[type] = (S.stats[type] || 0) + 1;
    saveSession();

    const start = Date.now();
    while (S.running && Date.now() - start < prefs.waitSec * 1000) {
      await sleep(3000);
      const b = blocker();
      if (b) {
        if (b.kind === "captcha" || b.kind === "quota") return pauseGrab(b.text);
        if (b.kind === "unavailable") {
          dismissSafe(b.el);
          addLog(`${type} 暂无可用库存`);
          return scheduleNext(true);
        }
        if (b.kind === "unknown") return pauseGrab(`出现弹窗：${b.text}`);
        dismissSafe(b.el);
      }

      if (connState() === "connected") {
        const gpu = await waitAssignedGpu(6000);
        if (matchesTarget(gpu, rot)) return onGrabSuccess(gpu);
        addLog(`被降级到 ${gpu || "非目标卡"}，立即断开释放避免扣费…`);
        await disconnectAndDelete();
        S.weConnected = false;
        saveSession();
        return scheduleNext(true);
      }
    }

    if (!S.running) return;
    addLog(`${type} 在 ${prefs.waitSec} 秒内未完成分配，中断后台重试`);
    scheduleNext(true);
  }

  // 防闲置看护（不伪造点击、不碰弹窗；负责实时计时、闲置预警、掉线告警）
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
        "若跑后台服务，建议点面板「复制保活代码」粘到单元格运行；若不用了记得断开连接并删除运行时。",
        false
      );
    }
  }

  let loopBusy = false;
  // 渲染用的 Colab 状态每 3 秒扫描一次并缓存，避免每秒全量遍历大笔记本 DOM 造成卡顿
  let viewCache = { at: 0, conn: "unknown", gpu: "" };
  function cachedView() {
    if (Date.now() - viewCache.at > 3000) viewCache = { at: Date.now(), conn: connState(), gpu: assignedGpu() };
    return viewCache;
  }

  async function waitReady(ms) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) {
      if (document.querySelector("colab-connect-button") && find(/^(代码执行程序|Runtime|运行时)$/)) return true;
    }
    return false;
  }

  function selfCheck() {
    const menu = Boolean(find(/^(代码执行程序|Runtime|运行时)$/));
    const btn = Boolean(document.querySelector("colab-connect-button"));
    const st = connState();
    const gpu = assignedGpu();
    const b = blocker();
    const lines = [
      `${menu ? "✅" : "❌"} 顶部「代码执行程序」菜单`,
      `${btn ? "✅" : "❌"} 右上角连接按钮`,
      `${st !== "unknown" ? "✅" : "❌"} 连接状态：${st}（按钮文字：${connText().slice(0, 40) || "无"}）`,
      `${st !== "connected" || gpu ? "✅" : "❌"} 状态栏显卡型号：${gpu || (st === "connected" ? "读取失败" : "未连接时不显示")}`,
      `${b ? "⚠️" : "✅"} 弹窗检测：${b ? b.kind + " - " + b.text.slice(0, 40) : "无"}`,
    ];
    addLog("🔍 自检结果：\n" + lines.join("\n"));
  }

  setInterval(async () => {
    render();
    watchTick();
    if (S.running && !loopBusy && S.nextAt > 0 && Date.now() >= S.nextAt) {
      loopBusy = true;
      try {
        await runOneAttempt();
      } finally {
        loopBusy = false;
      }
    }
  }, 1000);

  // ---------------- 中文悬浮窗 UI ----------------
  const root = document.createElement("div");
  root.id = "cgg-root";
  root.style.cssText =
    "position:fixed;left:18px;bottom:18px;z-index:2147483647;width:305px;background:#ffffff;color:#1f2328;" +
    "border:1px solid #d0d7de;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.16);" +
    "font:12.5px/1.45 system-ui,-apple-system,'Microsoft YaHei',sans-serif;user-select:none;";
  root.innerHTML = `
    <div id="cgg-hdr" style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;background:#f6f8fa;border-bottom:1px solid #eaeef2;border-radius:12px 12px 0 0;cursor:move;">
      <strong style="font-size:13px;">⚡ Colab GPU 抢卡助手</strong>
      <div>
        <span id="cgg-min" title="折叠 / 展开" style="cursor:pointer;padding:2px 6px;color:#57606a;font-weight:bold;">—</span>
      </div>
    </div>
    <div id="cgg-body" style="padding:10px 12px;">
      <div style="margin-bottom:6px;font-weight:600;color:#24292f;">目标卡型（按顺序轮换）</div>
      <div style="display:flex;gap:12px;margin-bottom:8px;">
        <label style="cursor:pointer;"><input type="checkbox" data-t="H100"> H100</label>
        <label style="cursor:pointer;"><input type="checkbox" data-t="G4"> G4 (96G)</label>
        <label style="cursor:pointer;"><input type="checkbox" data-t="A100"> A100</label>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:8px;">
        <label style="flex:1;display:flex;justify-content:space-between;align-items:center;">
          <span>间隔(分≥2)</span>
          <input id="cgg-int" type="number" min="2" max="60" style="width:48px;padding:2px 4px;border:1px solid #d0d7de;border-radius:4px;">
        </label>
        <label style="flex:1;display:flex;justify-content:space-between;align-items:center;">
          <span>最多次数(0=不限)</span>
          <input id="cgg-max" type="number" min="0" max="999" style="width:48px;padding:2px 4px;border:1px solid #d0d7de;border-radius:4px;">
        </label>
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:9px;cursor:pointer;color:#444;">
        <input id="cgg-watch" type="checkbox">
        <span>抢到后开启防闲置看护与计时提醒</span>
      </label>
      <div style="display:flex;gap:8px;margin-bottom:7px;">
        <button id="cgg-start" style="flex:1;padding:7px 0;border:0;border-radius:6px;background:#1a73e8;color:#fff;font-weight:600;cursor:pointer;">开始抢卡</button>
        <button id="cgg-stop" style="flex:1;padding:7px 0;border:1px solid #d0d7de;border-radius:6px;background:#f6f8fa;color:#24292f;cursor:pointer;">停止</button>
      </div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <button id="cgg-copy" style="flex:3;padding:5px 0;border:1px dashed #8c959f;border-radius:6px;background:#fff;color:#0969da;font-size:12px;cursor:pointer;">
          📋 复制防闲置代码
        </button>
        <button id="cgg-check" title="检查插件能否识别当前 Colab 页面" style="flex:2;padding:5px 0;border:1px dashed #8c959f;border-radius:6px;background:#fff;color:#57606a;font-size:12px;cursor:pointer;">
          🔍 页面自检
        </button>
      </div>
      <div id="cgg-status" style="padding:6px 8px;background:#f3f6fb;border-radius:6px;font-size:12px;word-break:break-all;"></div>
      <div id="cgg-stats" style="margin-top:4px;font-size:11px;color:#57606a;"></div>
      <div id="cgg-log" style="margin-top:6px;max-height:125px;overflow:auto;font:11px/1.4 Consolas,monospace;color:#57606a;white-space:pre-wrap;user-select:text;"></div>
      <div style="margin-top:6px;font-size:11px;color:#8c959f;">💡 挂机时把此标签页拖成独立窗口，避免 Chrome 省电模式冻结后台标签。</div>
    </div>
  `;
  document.body.appendChild(root);

  const $ = (sel) => root.querySelector(sel);

  // 拖动面板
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
    window.addEventListener("mouseup", () => { dragging = false; });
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
    $("#cgg-watch").checked = Boolean(prefs.idleWatch);
  }

  function readPrefsFromUi() {
    const rotation = [...root.querySelectorAll("input[data-t]")].filter((c) => c.checked).map((c) => c.dataset.t);
    prefs = {
      ...prefs,
      rotation,
      intervalMin: Math.max(2, Number($("#cgg-int").value) || 5),
      maxAttempts: Math.min(999, Math.max(0, Math.floor(Number($("#cgg-max").value)) || 0)),
      idleWatch: $("#cgg-watch").checked,
    };
    $("#cgg-int").value = prefs.intervalMin;
    $("#cgg-max").value = prefs.maxAttempts;
    chrome.storage.local.set({ cgg_prefs: prefs });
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
      const waitSec = S.nextAt > Date.now() ? ` · ${Math.ceil((S.nextAt - Date.now()) / 1000)}秒后重试` : "";
      badge = `🟢 抢卡中 #${attemptLabel()}${waitSec}`;
    } else if (S.watching) {
      const mins = Math.max(0, Math.floor((Date.now() - S.grabbedAt) / 60000));
      badge = `🛡️ 看护中 (${S.grabbedGpu} · 已连 ${mins}分)`;
    }
    $("#cgg-status").textContent = `${badge} ｜ 运行时：${stMap[view.conn]}${gpu ? " (" + gpu + ")" : ""}`;
    const stats = Object.entries(S.stats || {}).map(([k, v]) => `${k}×${v}`).join("  ");
    $("#cgg-stats").textContent = stats ? `本轮已尝试：${stats}` : "";
    const logText = S.log.join("\n");
    if (logText !== lastLogText) {
      // 只在日志变化时重绘，避免每秒重置滚动位置和文字选择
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
    S.running = true;
    S.watching = false;
    S.attempt = 0;
    S.nextAt = 0;
    S.weConnected = false;
    S.stats = {};
    saveSession();
    setTabProtection(true);
    addLog(`开始抢卡：${rotation.join(" → ")}（间隔约 ${prefs.intervalMin} 分钟，${unlimited() ? "不限次数" : "最多 " + prefs.maxAttempts + " 次"}）`);
    loopBusy = true;
    try {
      await runOneAttempt();
    } finally {
      loopBusy = false;
    }
  };

  $("#cgg-stop").onclick = () => stopAll("已手动停止");
  $("#cgg-check").onclick = () => selfCheck();

  $("#cgg-copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(KEEPALIVE_SNIPPET);
      const btn = $("#cgg-copy");
      const old = btn.textContent;
      btn.textContent = "✅ 已复制！粘贴到空白代码格运行即可";
      setTimeout(() => { btn.textContent = old; }, 2500);
    } catch {
      prompt("请手动复制以下 Python 防闲置监控代码：", KEEPALIVE_SNIPPET);
    }
  };

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "togglePanel") {
      const hidden = root.style.display === "none";
      root.style.display = hidden ? "" : "none";
    } else if (msg.type === "remoteStop" && S.running) {
      stopAll(msg.reason || "其它标签页已抢到卡");
    }
  });

  chrome.storage.local.get(["cgg_prefs"], (res) => {
    if (res && res.cgg_prefs) prefs = { ...PREF_DEFAULTS, ...res.cgg_prefs };
    syncPrefsToUi();
    render();
    if (S.running || S.watching) {
      setTabProtection(true);
    }
    if (S.running) {
      if (!S.nextAt || S.nextAt < Date.now() + 3000) S.nextAt = Date.now() + 4000;
      saveSession();
      addLog("页面刷新完成，继续等待下一轮尝试…");
    }
  });
})();
