# ⚡ Colab GPU 抢卡助手 | Colab GPU Grabber

<a href="https://linux.do/"><img src="https://shorturl.at/ggSqS" /></a>

> ### **[📥 点击直接下载安装包 (colab-gpu-grabber-v1.2.0.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v1.2.0/colab-gpu-grabber-v1.2.0.zip)** · **[Direct Download (.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v1.2.0/colab-gpu-grabber-v1.2.0.zip)**
> 下载解压后，在 Chrome 打开 `chrome://extensions` → 开启「开发者模式」→ 点「加载已解压的扩展程序」选中解压后的文件夹即可使用！

[中文说明](#-中文说明) · [English](#-english) · [Releases](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases)

![GPU 抢卡助手界面预览](assets/panel-preview.png)

---

## 🇨🇳 中文说明

独立的 **Chrome / Edge 浏览器扩展（Manifest V3）**——**无需安装 Tampermonkey（油猴），也无需在笔记本里粘贴任何守卫代码**。打开 Google Colab，点击左下角悬浮面板的 **「开始抢卡」** 即可自动蹲守高配 GPU。

### ✨ 核心功能
- **一键开抢，零代码侵入**：自动在 Colab 左下角注入可拖动、可折叠的中文悬浮面板，无需改动笔记本单元格；同时支持扩展模式与独立控制台注入双模运行。
- **实时计算单元监控 + 极速捕获 `AssignFailure [4]`（v1.2 新增）**：通过 Manifest V3 原生 `MAIN` 世界只读旁路观测器（不改请求、零额外权限），面板实时展示账号剩余计算单元（CU）、当前消耗速率与活跃会话数；一旦后端返回 `AssignFailure [4]` 零延迟切换或自动揪出同账号占额的 `A100 / H100 / G4`，不再盲等超时。
- **开抢前自动「查号内现有卡」与后端连通性检测**：自动核查「管理会话」及 `colab.clients6.google.com` 连通性，防代理断连误判与同账号冲突空转；内置 **「🔎 查号内卡」** 一键检测按钮。
- **同轮顺位连试 + 智能跳过未解锁卡型（v1.1 升级）**：勾选 **`H100 → G4 (RTX PRO 6000 96GB) → A100`** 时，同一轮内若 `H100` 缺货仅隔 3.5 秒立即顺位尝试 `G4`、`A100`，整轮全部无货才进入冷却；遇到当前账号未解锁的卡型自动跳过不卡死，并顺手自动开启可用的「高 RAM」开关。
- **2026 新版 Colab 多源判卡 + 降级自动释放（防白扣费）**：多层读取真实分配型号（`MAIN` 运行时组件 + 右上角连接状态栏 + 底部状态栏），杜绝误删已抢到的目标卡；若被自动降级到 L4 / T4 / CPU，立即执行「断开连接并删除运行时」；严格优先点击无货弹窗的「取消/关闭」，绝不误触「不带 GPU 连接」。
- **抢到即停 + 多重提醒**：抢到目标卡后立即停止轮询，触发**桌面通知 + 提示音 + 标签页标题提示**，并自动通知其它正在抢卡的 Colab 标签页停止。
- **抢到后防闲置看护**：
  - 实时在标题栏与面板显示在线时长（方便掌握计费时间）；
  - 空闲满 20 分钟无单元格运行时发出防回收提醒，意外掉线立即告警；
  - 内置 **「📋 复制 Python 防闲置监控代码」** 按钮，跑后台服务（如 API 服务）时粘贴运行即可保持前台心跳输出。
- **防 Chrome 内存休眠保护**：抢卡与看护期间自动调用 `chrome.tabs.update({ autoDiscardable: false })`，防止 Chrome「内存节省程序（Memory Saver）」把后台挂机的 Colab 标签页冻结丢弃。
- **安全克制与任务保护**：重试间隔下限 ≥ 2 分钟（默认 5 分钟，带 ±20% 随机抖动；最多次数填 `0` 为持续抢到为止）；仅自动释放本扩展连上的降级运行时，绝不误删你原本正在使用的会话；内置 **「🔍 页面自检」** 按钮，遇到 **人机验证（reCAPTCHA）、配额限制或未知弹窗立即暂停**并通知你手动处理。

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
1. 点击上方 **[📥 直接下载 colab-gpu-grabber-v1.2.0.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v1.2.0/colab-gpu-grabber-v1.2.0.zip)** 并解压到本地。
2. Chrome 地址栏打开 `chrome://extensions`（Edge 打开 `edge://extensions`），开启右上角 **开发者模式**。
3. 点击左上角 **加载已解压的扩展程序**，选择解压出来的 `colab-gpu-grabber` 文件夹。

### 🚀 使用方法
1. 打开任意 Google Colab 笔记本（https://colab.research.google.com/ ）。
2. 在左下角 **⚡ Colab GPU 抢卡助手** 面板中勾选目标卡型（`H100` / `G4` / `A100`），设置重试间隔与最多次数。
3. 点击 **开始抢卡** 即可挂机等待（也可点击浏览器工具栏扩展图标随时显示/隐藏面板）。

### ⚠️ 注意事项
- `H100` / `G4` / `A100` 需要账号本身具备 **Colab Pro / Pro+** 订阅或可用计算单元。
- **长时间后台挂机建议**：扩展已自动禁止 Chrome 丢弃抢卡标签页；为避免浏览器对纯后台标签定时器降频，挂机时建议将该 Colab 标签页**单独拖成独立窗口**（垫在其它窗口后方即可，勿点最小化），或在 `chrome://settings/performance` 中将 `colab.research.google.com` 加入常驻活动白名单。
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
- **Live Compute Units Telemetry & Zero-Wait `AssignFailure [4]` Detection (New in v1.2)**: Passively observes Colab's `GetUserInfo` / `CreateAssignment` responses via a read-only `MAIN`-world bridge (no extra permissions) to display live CU balance, burn rate, and active session count in the panel, instantly catching `AssignFailure [4]` without waiting for timeouts.
- **Pre-Grab Active Session & Backend Connectivity Check**: Automatically checks *Runtime → Manage sessions* and `colab.clients6.google.com` reachability before grabbing to prevent wasted loops when your account already holds a high-end GPU or your proxy drops backend RPCs. Includes a one-click **🔎 Check Account** button.
- **In-Round Burst Rotation & Smart Tier Skip (Upgraded in v1.1)**: Immediately cascades across **`H100 → G4 (RTX PRO 6000 96GB) → A100`** within the same round (3.5s switch) before entering cooldown, automatically skips locked tiers without halting, and enables High-RAM when available.
- **2026 Colab Multi-Source GPU Detection & Auto-Release on Downgrade**: Reads the assigned accelerator across Colab's live runtime object, 2026 top connect bar, and status bar. If downgraded to L4/T4/CPU, immediately disconnects and deletes the runtime (and strictly dismisses "Connect without GPU?" prompts via Cancel/Close).
- **Stop & Notify on Success**: Plays an audio chime, sends a system desktop notification, updates the tab title, and stops any other grabbing tabs automatically.
- **Post-Grab Idle Watch**:
  - Tracks live connected minutes in the tab title and panel;
  - Alerts you if the runtime sits idle for 20+ minutes or gets disconnected;
  - Includes a one-click **Copy Python Keepalive Monitor** button for foreground status logging when running background servers.
- **Memory-Saver Protection**: Automatically sets `autoDiscardable: false` on active grabbing/watching tabs so Chrome's Memory Saver won't discard your Colab session in the background (for multi-hour runs, pulling the tab into its own non-minimized window also avoids background timer throttling).
- **Safe & Polite by Design**: Enforces a ≥ 2-minute minimum retry interval with ±20% random jitter (`0` max attempts = unlimited), only auto-releases runtimes initiated by the extension itself, includes a **🔍 Self-check** diagnostic button, and **immediately pauses on any CAPTCHA, quota dialog, or unexpected prompt** without clicking through them.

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
1. Download **[colab-gpu-grabber-v1.2.0.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v1.2.0/colab-gpu-grabber-v1.2.0.zip)** and extract it.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted `colab-gpu-grabber` folder.

### 🚀 Usage
1. Open any notebook on https://colab.research.google.com/.
2. In the bottom-left **⚡ Colab GPU 抢卡助手** panel, select your target GPUs (`H100` / `G4` / `A100`), adjust the interval and max attempts, and click **开始抢卡 (Start)**.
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
