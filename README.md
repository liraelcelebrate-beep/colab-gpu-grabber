# ⚡ Colab GPU 抢卡助手 | Colab GPU Grabber

<a href="https://linux.do/"><img src="https://shorturl.at/ggSqS" /></a>

> ### **[📥 点击直接下载安装包 (colab-gpu-grabber-v2.2.0.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v2.2.0/colab-gpu-grabber-v2.2.0.zip)** · **[Direct Download (.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v2.2.0/colab-gpu-grabber-v2.2.0.zip)**
> 下载解压后，在 Chrome 打开 `chrome://extensions` → 开启「开发者模式」→ 点「加载已解压的扩展程序」选中解压后的文件夹即可使用！

[中文说明](#-中文说明) · [English](#-english) · [Releases](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases)

![GPU 抢卡助手界面预览](assets/panel-preview.png)

---

## 🇨🇳 中文说明

独立的 **Chrome / Edge 浏览器扩展（Manifest V3）**——**无需安装 Tampermonkey（油猴），也无需在笔记本里粘贴任何守卫代码**。打开 Google Colab，点击左下角悬浮面板的 **「开始抢卡」** 即可自动蹲守高配 GPU。

### ✨ 核心功能
- **一键开抢，零代码侵入**：自动在 Colab 左下角注入可拖动、可折叠的中文悬浮面板，无需改动笔记本单元格；同时支持扩展模式与独立控制台注入双模运行。
- **抓到卡立即弹窗置顶强提醒（v2.2.0 新增 · 默认开启）**：命中目标卡瞬间，自动把 Colab 所在的浏览器窗口**直接拉到电脑屏幕最前端激活**，同时触发**系统常驻桌面通知（带“立即切换”按钮）+ 三连升调提示音**，彻底解决抢到卡没注意导致空挂回收的问题（面板可随时开关）。
- **仅限 24 小时到期自动续抢下一张（v2.2.0 新增 · 默认开启）**：跨页面刷新持久化追踪当前实例真实启动时间；当运行满 24 小时被 Colab 强制回收断开时，自动关掉断线提示框并无缝续抢下一张目标卡（中途手动断卡或短时闲置断开绝不误触发重抢）。
- **全卡型覆盖 + 纯手动版本检查更新（v2.2.0 新增）**：在默认勾选 `H100 / G4 (96G) / A100` 基础上，新增可选 **`L4 (24G)`** 与 **`T4 (16G)`** 应急勾选框（勾选即纳入防误删保护）；新增 **「🔄 检查更新」** 按钮（平时零后台联网，仅点击时查询 GitHub 最新 Release 并在面板内提供一键下载）。
- **五层防误删硬锁（v2.1+ · Fail-Closed 架构）**：默认拒绝一切模糊删卡操作——① 全渠道型号识别（`CreateAssignment` / `GetAssignment` + `/api/colab/resources` 硬件名 + `kernel.getEndpoint()` + 底栏状态），出现 `(GPU)` 绝不误判为 `CPU`；② 白名单自动释放（`H100 / G4 / A100` 及已勾选目标卡永久禁止自动删除）；③ `MAIN` 世界 `unassignCurrent` 多源硬件预检哨兵；④ 浏览器网络层 `DeleteAssignment` 单次令牌硬闸门；⑤ 超时压线复核与会话终止弹窗保护。
- **防 `L4 / T4` 后台静默降级拦截 + A100 双内存池策略**：`MAIN` 世界守卫精准拦截未勾选的低配降级回退请求，做到 **0 误连、0 浪费计算单元**；`A100` 支持「**标准 RAM (~9.6 CU/h) + 高 RAM (~13.1 CU/h)**」同轮双试。
- **直连 Kernel 会话探测 + 实时 CU 监控 + `AssignFailure [4]` 捕获**：无需弹出「管理会话」窗口即可静默查清号内占额高配卡；实时显示 CU 余额与消耗速率；兼容 2026 版嵌套 Shadow DOM「RAM/磁盘」连接态识别与 Material Web 3 弹窗清理。
- **Web Worker 防后台节流 + 屏幕防休眠锁**：抢卡与看护期间启用 `Web Worker` 独立线程计时、`Screen WakeLock`（自动阻止电脑休眠断网停抢）、`WebLocks` 与 `autoDiscardable: false` 多重保活；轮间间隔最低支持 **0.4 分钟（默认 0.5 分钟，带 ±20% 随机抖动）**。

### 🏗️ 架构与抢卡状态机

#### 1. 模块通信与跨标签隔离拓扑
```mermaid
flowchart LR
    subgraph EXT["Chrome 扩展 (MV3)"]
        BG["background.js 后台服务"]
        UI["#cgg-root 中文悬浮面板"]
        ENG["content.js 抢卡与看护引擎"]
        GUARD["Blocker 安全熔断器"]
    end

    subgraph STORE["浏览器分层存储"]
        SS["sessionStorage 单标签进度隔离"]
        LS["chrome.storage.local 全局偏好记忆"]
    end

    subgraph COLAB["Google Colab 页面"]
        DOM["Shadow-DOM 菜单 / 连接 / 状态栏"]
        OTHER["其它抢卡标签页"]
    end

    UI -->|"开始 / 停止 / 参数"| ENG
    ENG <-->|"读写当前页进度"| SS
    UI <-->|"记住勾选配置"| LS
    ENG <-->|"穿透切换与读取型号"| DOM
    DOM -->|"弹窗 / reCAPTCHA 检测"| GUARD
    GUARD -->|"异常立即暂停"| ENG
    ENG -->|"命中通知 + 抢到广播"| BG
    BG -->|"remoteStop 自动停抢"| OTHER
```

#### 2. 核心抢卡与防闲置看护流程
```mermaid
flowchart TD
    START(["点击「开始抢卡」"]) --> CHECK_CAP{"达到最大尝试次数?"}
    CHECK_CAP -->|"是"| END_MAX(["停止并弹桌面通知"])
    CHECK_CAP -->|"否"| BLOCKER{"检测验证码 / 配额弹窗?"}

    BLOCKER -->|"发现验证码或限额"| PAUSE(["安全暂停并提醒人工处理"])
    BLOCKER -->|"正常"| SWITCH["轮换切换运行时类型 H100 / G4 / A100"]

    SWITCH --> CONNECT["点击连接并监听 75 秒分配结果"]
    CONNECT --> RESULT{"分配结果判定"}

    RESULT -->|"命中目标 GPU"| SUCCESS["播放提示音 + 桌面通知 + 停止其它抢卡页"]
    SUCCESS --> WATCH["进入防闲置看护: 标题实时计时 + 20分钟空闲预警 + 掉线告警"]

    RESULT -->|"被降级为 L4 / T4"| RELEASE["自动执行「断开连接并删除运行时」防白扣费"]
    RELEASE --> COOLDOWN["写入下次时间至 sessionStorage 并刷新页面"]

    RESULT -->|"无库存弹窗 / 超时"| DISMISS["安全关闭无货提示并打断 Colab 30秒后台重试"]
    DISMISS --> COOLDOWN

    COOLDOWN --> WAIT["等待 间隔分钟数 ±20% 随机抖动"]
    WAIT --> CHECK_CAP
```

### 📦 安装方法（30 秒）
1. 点击上方 **[📥 直接下载 colab-gpu-grabber-v2.2.0.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v2.2.0/colab-gpu-grabber-v2.2.0.zip)** 并解压到本地。
2. Chrome 地址栏打开 `chrome://extensions`（Edge 打开 `edge://extensions`），开启右上角 **开发者模式**。
3. 点击左上角 **加载已解压的扩展程序**，选择解压出来的 `colab-gpu-grabber` 文件夹。

### 🚀 使用方法
1. 打开任意 Google Colab 笔记本（https://colab.research.google.com/ ）。
2. 在左下角 **⚡ Colab GPU 抢卡助手** 面板中勾选目标卡型（默认 `H100` / `G4` / `A100`，应急可额外勾上 `L4` / `T4`），按需开启「抓到弹窗置顶」与「24h 到期自动续抢」，点击 **开始抢卡** 即可挂机等待（也可随时点击 **「🔄 检查更新」** 获取最新版本）。

### ⚠️ 注意事项
- `H100` / `G4` / `A100` 需要账号本身具备 **Colab Pro / Pro+** 订阅或可用计算单元。
- **节点赛区提示（重要）**：Colab 会按你当前网络代理出口 IP 就近分配机房（例如亚太节点通常路由至新加坡 `asia-southeast1`，高配卡池较小；**美国节点**通常路由至美中 `us-central1` 等主力大池，`A100 / G4 / H100` 命中率显著更高）。若长时间遇到 `AssignFailure [4]` 无库存，建议将代理切换至美国节点。
- **长时间挂机建议**：v2.1.1 已内置 `Screen WakeLock` 防系统休眠与 `Web Worker` 独立线程计时；挂机时建议让该 Colab 标签页在独立窗口保持可见（垫在其它窗口后方即可，勿最小化）以确保屏幕防休眠锁持续生效。
- Colab 限制**同一账号同一时间只能持有 1 张高配 GPU**。若同账号其它笔记本已占着 A100/H100/G4，新请求会一直返回 `AssignFailure [4]`，请先在「代码执行程序 → 管理会话」中确认无其它高配会话。
- 用完请务必点击 **代码执行程序 → 断开连接并删除运行时**，仅关闭网页标签不会停止计费。

### 📊 2026 Google Colab GPU 规格与计算单元速查表

| Colab 选项 | 实际显卡型号 | 显存容量 | 最低门槛 | 参考消耗速率 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`H100 GPU`** | NVIDIA H100 (Hopper) | **80 GB** HBM3 | Colab Pro+ / 付费计算单元 | ~16–18+ CU/小时 | 峰值吞吐最快；高峰期最易缺货 |
| **`G4 GPU`** | NVIDIA RTX PRO 6000 (Blackwell) | **96 GB** GDDR7 | Colab Pro+ / 高阶套餐 | ~9–10 CU/小时 | **单卡显存最大（96 GB）**，跑百 B 级量化大模型性价比极高 |
| **`A100 GPU`** | NVIDIA A100 (40GB / 80GB) | **40 GB / 80 GB** | Pro / Pro+ / Pay-As-You-Go | ~9.6–13.1 CU/小时 | 大模型微调、27B–70B 推理主力卡 |
| **`L4 GPU`** | NVIDIA L4 | **22.5 GB** | Pro / Pro+ / Pay-As-You-Go | ~1.5–2.7 CU/小时 | 24G 档甜点卡；高配卡缺货时常见自动降级目标 |
| **`T4 GPU`** | NVIDIA T4 | **16 GB** | 免费版 / Pro | ~1.0–1.3 CU/小时 | 免费版默认卡（免费版无法刷出 H100/A100） |

### ❓ 常见问题（FAQ）

#### 1. 2026 年 Google Colab 怎么自动抢 H100 / G4 / A100 最强显卡？
现在的 Colab 已改为「套餐权限 + 计算单元（Compute Units）」显式选卡机制。对于已开通 Colab Pro / Pro+ 但遇到高峰期缺货的用户，安装 **`colab-gpu-grabber`** 扩展后打开笔记本点击「开始抢卡」，扩展会按 `H100 → G4 → A100` 低频礼貌轮换尝试，一旦分配到目标高配卡即自动停止并弹出系统通知。

#### 2. 为什么选了 A100 / H100 却被自动降级成 L4，白白扣计算单元？
当所选高配 GPU 当前机房无库存时，Colab 有时会自动回退分配 `L4` 并立即开始计费。`colab-gpu-grabber` 会在连接后立即读取状态栏真实型号：若发现是扩展本次连接被降级到了非目标卡，会自动执行「断开连接并删除运行时」，防止无人值守时白烧计算单元。

#### 3. Colab 报错 `Precondition check failed` / `AssignFailure [4]` 怎么办？
常见原因有三点：① 当前时段目标 GPU 库存耗尽；② **同一 Google 账号下已有另一个笔记本正占着 1 张高配卡**（Colab 严格限制单账号同时最多运行 1 张 H100 / G4 / A100，请先打开「代码执行程序 → 管理会话」检查）；③ Colab 前端在无货时默认每 30 秒后台重试，容易触发冷却——本扩展每次失败后会刷新中断后台无效重试，并按 `≥ 2 分钟 ±20% 抖动` 礼貌等待。

#### 4. Colab 免费版还能靠不断重连“刷卡 / 抽卡”拿到 A100 吗？
不能。早年随机抽 V100 / P100 的老教程与 F12 高频点击脚本均已失效，免费版目前锁定在 T4 级别；高频脚本还会触发 reCAPTCHA 人机验证与配额限制。本扩展专为拥有合法计算单元的用户提供低频蹲守与防降级误扣费辅助，遇到验证码或限额弹窗会立即安全暂停。

### ⚖️ 版权、商标与免责声明
- **开源许可（Copyright & License）**：本仓库全部源码、文档与自绘几何图标均为原创，基于 **[MIT License](LICENSE)** 开源——允许任何人免费使用、修改、二次分发，只需保留原许可证声明，不含任何第三方受版权保护的闭源素材或官方图标。
- **商标声明（Trademarks）**：本项目为独立第三方开源扩展，**与 Google LLC、NVIDIA Corporation 无任何隶属、合作或官方背书关系**。文中提及的 `Google Colab`、`Colaboratory`、`Google Chrome`、`NVIDIA`、`H100`、`A100`、`RTX PRO 6000` 等名称均为其各自所有者的注册商标，仅用于说明兼容性（指示性合理使用）。
- **合规与免责（Disclaimer）**：本工具仅面向持有合法 Colab 订阅或计算单元的用户提供低频连接辅助与防误扣费提醒，请严格遵守 [Google Colaboratory 服务条款](https://research.google.com/colaboratory/faq.html)。开发者不对任何因不当配置、高频滥用或平台策略变更导致的会话中断或账号限制承担责任。

---

## 🌐 English

A standalone **Chrome / Edge Extension (Manifest V3)** for Google Colab — **no Tampermonkey required, and no guard cells needed in your notebook**. Open Google Colab and click **开始抢卡 (Start)** in the bottom-left floating panel.

### ✨ Features
- **Zero-Setup Floating Panel**: Automatically injects a draggable, collapsible floating control panel on `colab.research.google.com` (supports both Chrome Extension MV3 mode and standalone script injection).
- **Pop-to-Front Instant Grab Alert (New in v2.2.0 · On by Default)**: Immediately brings your Colab browser window and tab to the front of your screen on grab success, paired with a sticky OS notification (with one-click focus action) and a 3-note ascending chime.
- **24-Hour Expiry Auto-Regrab (New in v2.2.0 · On by Default)**: Persistently tracks true VM uptime across page reloads and automatically grabs your next target GPU **only** when Colab's 24-hour maximum session lifetime expires (manual or short idle disconnects never trigger unwanted re-grabs).
- **Optional `L4 (24G)` / `T4 (16G)` Targets & Manual-Only Update Check (New in v2.2.0)**: Adds optional `L4` and `T4` target checkboxes (protected whenever checked) and a zero-telemetry manual **🔄 Check Update** button that queries GitHub Releases only on click.
- **5-Layer Fail-Closed Anti-False-Delete Hardware Guard (v2.1+)**: Eliminates accidental release of freshly connected `H100 / G4 / A100` (and user-selected) GPUs via multi-source detection, strict auto-release whitelist, `MAIN`-world pre-flight verification before `unassignCurrentVm`, and a network-layer single-use token lock on `RuntimeService/DeleteAssignment`.
- **Zero-Wait Fallback Blocker & A100 Dual-RAM Pool Strategy**: Intercepts unselected background downgrades for **zero wasted CUs** and tests both **Standard-RAM (~9.6 CU/h)** and **High-RAM (~13.1 CU/h)** A100 pools.
- **Direct Kernel Session Inspection, Live CU Telemetry & Unthrottled Worker/WakeLock Engine**: Silently checks account-wide active GPUs, displays live CU balance/burn rate, prevents OS sleep via `Screen WakeLock` and background throttling via `Web Worker` timers (intervals down to **0.4 min**), and pauses safely on any CAPTCHA or quota prompt.

### 🏗️ Architecture & State Machine
```mermaid
flowchart TD
    START(["Click Start in Floating Panel"]) --> CHECK_CAP{"Max attempts reached?"}
    CHECK_CAP -->|"Yes"| END_MAX(["Stop & send desktop notification"])
    CHECK_CAP -->|"No"| BLOCKER{"CAPTCHA or quota dialog?"}

    BLOCKER -->|"Detected"| PAUSE(["Pause immediately for manual action"])
    BLOCKER -->|"Clear"| SWITCH["Rotate runtime type: H100 / G4 / A100"]

    SWITCH --> CONNECT["Click Connect & watch outcome (75s)"]
    CONNECT --> RESULT{"Allocation outcome"}

    RESULT -->|"Target GPU matched"| SUCCESS["Chime + OS Notification + stop other grabbing tabs"]
    SUCCESS --> WATCH["Idle Watch: live billing timer + 20m idle reminder + disconnect alert"]

    RESULT -->|"Downgraded to L4 / T4"| RELEASE["Disconnect and delete runtime (zero wasted CUs)"]
    RELEASE --> COOLDOWN["Save next timestamp to sessionStorage & reload page"]

    RESULT -->|"Unavailable / Timeout"| DISMISS["Dismiss notice safely & abort Colab 30s retry loop"]
    DISMISS --> COOLDOWN

    COOLDOWN --> WAIT["Wait interval ±20% jitter"]
    WAIT --> CHECK_CAP
```

### 📦 Installation
1. Download **[colab-gpu-grabber-v2.2.0.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v2.2.0/colab-gpu-grabber-v2.2.0.zip)** and extract it.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted `colab-gpu-grabber` folder.

### 🚀 Usage
1. Open any notebook on https://colab.research.google.com/.
2. In the bottom-left **⚡ Colab GPU 抢卡助手** panel, select your target GPUs (`H100` / `G4` / `A100`, plus optional `L4` / `T4`), toggle pop-to-front alert and 24h auto-regrab as desired, and click **开始抢卡 (Start)** (or click **🔄 检查更新** anytime to check GitHub Releases manually).
3. Remember to choose **Runtime → Disconnect and delete runtime** when finished — closing the browser tab alone does not stop billing.

### 📊 2026 Google Colab GPU & Compute Unit Reference

| Runtime Option | Hardware Accelerator | VRAM | Tier Required | Est. Burn Rate | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`H100 GPU`** | NVIDIA H100 (Hopper) | **80 GB** HBM3 | Colab Pro+ / Compute Units | ~16–18+ CUs/hr | Fastest compute; highest regional contention |
| **`G4 GPU`** | NVIDIA RTX PRO 6000 (Blackwell) | **96 GB** GDDR7 | Colab Pro+ | ~9–10 CUs/hr | **Largest single-GPU VRAM (96 GB)** at ~half H100 cost |
| **`A100 GPU`** | NVIDIA A100 (40GB / 80GB) | **40 / 80 GB** | Pro / Pro+ / Pay-As-You-Go | ~9.6–13.1 CUs/hr | Reliable workhorse for fine-tuning & LLM inference |
| **`L4 GPU`** | NVIDIA L4 | **22.5 GB** | Pro / Pro+ / Pay-As-You-Go | ~1.5–2.7 CUs/hr | Common fallback when H100/A100 is out of capacity |
| **`T4 GPU`** | NVIDIA T4 | **16 GB** | Free / Pro | ~1.0–1.3 CUs/hr | Standard Free-tier GPU |

### ❓ FAQ

#### How do I automatically get an H100, G4 (96GB), or A100 on Google Colab when out of capacity?
Install the **`colab-gpu-grabber`** Chrome extension, open your Colab notebook, select `H100` / `G4` / `A100` in the bottom-left floating panel, and click Start. It politely rotates across your chosen tiers (≥ 2-minute intervals with random jitter) and notifies you as soon as a target GPU connects.

#### How do I stop Google Colab from downgrading A100/H100 to L4 and burning compute units?
When high-end GPUs are exhausted, Colab often falls back to an `L4` runtime that immediately starts billing compute units. `colab-gpu-grabber` inspects the assigned GPU in Colab's status bar and automatically runs **Disconnect and delete runtime** whenever an extension-initiated connection is downgraded.

#### Why does Google Colab return `Precondition check failed` / `AssignFailure [4]`?
Three main causes: (1) regional capacity exhaustion for that accelerator; (2) **your Google account already has 1 active high-end GPU session** in another notebook (Colab enforces 1 concurrent H100/G4/A100 per account — check *Runtime → Manage sessions*); or (3) temporary rate throttling from Colab's built-in 30-second retry loop, which this extension cleanly aborts via page reload between spaced attempts.

### ⚖️ License, Trademarks & Disclaimer
- **Copyright & Open-Source License**: All source code, documentation, and custom geometric icons in this repository are original works released under the **[MIT License](LICENSE)**. No proprietary code or official brand logos are included.
- **Trademarks & Non-Affiliation**: This is an independent, unofficial open-source project and is **not affiliated with, endorsed by, or sponsored by Google LLC or NVIDIA Corporation**. `Google Colab`, `Colaboratory`, `Google Chrome`, `NVIDIA`, `H100`, `A100`, and `RTX PRO 6000` are trademarks of their respective owners, referenced strictly for nominative compatibility purposes (*"for Google Colab"*).
- **Disclaimer**: Provided *"as is"* without warranty of any kind. Please use responsibly in accordance with Google Colaboratory's Terms of Service.
