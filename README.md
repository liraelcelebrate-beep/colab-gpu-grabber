# ⚡ GPU 抢卡助手 · 第三代 (`v3.2.1`) | GPU Grabber Gen 3.2

<p>
  <img src="https://img.shields.io/badge/Generation-GEN%203.2%20%C2%B7%20v3.2.1-4f46e5?style=flat-square" alt="GEN 3.2 v3.2.1" />
  <img src="https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-2563eb?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/VRAM%20Guard-A100%2080GB%20Filter-0891b2?style=flat-square" alt="A100 80GB Filter" />
  <img src="https://img.shields.io/badge/Push-Webhook%20%7C%20Hot--Pool-ea580c?style=flat-square" alt="Webhook & Hot-Pool" />
  <img src="https://img.shields.io/badge/Safety-5--Layer%20Fail--Closed-dc2626?style=flat-square" alt="5-Layer Fail-Closed" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0f172a?style=flat-square" alt="MIT License" /></a>
</p>

<a href="https://linux.do/"><img src="https://shorturl.at/ggSqS" alt="LINUX DO" /></a>

> 🤝 致谢 **[LINUX DO 社区 (https://linux.do/)](https://linux.do/)** 的交流与支持！

> ### **[📥 点击直接下载最新版安装包 (colab-gpu-grabber-v3.2.1.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v3.2.1/colab-gpu-grabber-v3.2.1.zip)** · **[Direct Download Gen 3.2.1 (.zip)](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v3.2.1/colab-gpu-grabber-v3.2.1.zip)**
> 下载解压后，在 Chrome 打开 `chrome://extensions`（或 Edge 打开 `edge://extensions`）→ 开启右上角「**开发者模式**」→ 点击「**加载已解压的扩展程序**」选中解压后的文件夹即可使用！（老用户直接覆盖解压后在扩展页点一下刷新按钮 `↻` 即可无损升级至 `v3.2.1`）

[中文说明](#-中文说明第三代--v321) · [v3.2.1 升级亮点](#-v321-核心升级亮点gen-32) · [三代演进对比](#-三代架构演进gen-1--gen-2--gen-32) · [English (Gen 3.2)](#-english--generation-32-v321) · [Releases](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases)

![GPU 抢卡助手第三代界面预览](assets/panel-preview.png)

---

## 🇨🇳 中文说明（第三代 · `v3.2.1`）

**第三代（Gen 3.2 · `v3.2.1`）** 将原本的「自动抢卡插件」全面升级为 **「预约开抢 → 动态热池极速顺位命中 → 弹窗强隔离校验 & 显存过滤 → 自动运行笔记本（自动放行 Run Anyway） → 手机 Webhook 推送 → 三模定时/空闲安全关卡停费」全链路无人值守算力工作站**。

独立的 **Chrome / Edge 浏览器扩展（Manifest V3）**——**无需安装 Tampermonkey（油猴），无需手写定时脚本**。打开笔记本页面，左下角即刻浮现第三代靛蓝模块化控制台，点一下 **「⚡ 一键极速启动」** 即可全自动接管从抢卡、部署运行到按时/空闲关卡停费的完整闭环。

### 🔥 `v3.2.1` 核心升级亮点（Gen 3.2）
- **🎯 弹窗强隔离 + 切卡闭环校验（彻底修好 [#2](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/issues/2)）**：点击「更改运行时类型」后先显式锁定目标弹窗子树，所有单选框与按钮查找严格隔离在弹窗内（彻底杜绝被笔记本 Markdown 正文里的 `L4 / T4 / A100` 劫持）；优先按 `label[for]` 与单 radio 容器精准定位 `md-radio`，点击后强校验 `checked / aria-checked === true`，未选中自动补点重试，绝不带着旧卡盲目点保存。
- **🌐 语言无关菜单定位 + 折叠顶栏自恢复 + 短窗口防裁切（彻底修好 [#1](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/issues/1)）**：优先通过 Colab 原生 `#runtime-menu-button` 定位（原生兼容简中 / 繁中 `執行階段` / 英文 / 日韩文与浏览器自动翻译）；顶栏被折叠时自动尝试展开或无缝回退至右上角连接按钮下拉箭头；短屏窗口自动 `scrollIntoView` 防裁切，并细分精准排障提示。
- **🟡 后台标签页 WebSocket 假断连智能识别**：后台久放导致浏览器 WS 假断连、但后端 GPU 仍在计费运行时，面板自动识别并标示「后端卡在线 · 网页假断连（点右上角重连无损恢复）」，绝不误判停机或误触发 24h 续抢。
- **🔥 动态热池智能加权（应对高峰期难抢）**：多卡顺位连抢时，若某卡型连续 12+ 轮 `AssignFailure [4]` 无货，自动降频为**每 3 轮顺带探 1 次**，把主力请求频次与风控额度集中到更有放货波动的热池卡型（可一键开关）。
- **📊 本地 7 天「卡型 × 小时段」放货热力统计**：纯本地 `chrome.storage.local` 统计近 7 天 24 小时放货柱状图、分卡命中率与热门放货时段，直接指导「预约开抢」卡点出击（零联网）。
- **🔔 手机端 Webhook 实时推送（可选 · 默认关闭）**：挂机难抢不用守在电脑前！支持 **Bark / Telegram / 飞书 / 钉钉 / 企业微信 / Server酱 / Discord / ntfy / 自定义 HTTPS Webhook**（后台直连用户自己的地址，零第三方中转，支持密码掩码与一键测试推送），抢到卡、验证码、断连、停卡前 60s 预警实时推手机。
- **🩺 一键「复制脱敏诊断快照」**：点击工具栏 `🩺 诊断` 一键生成脱敏排障 JSON（自动剔除邮箱、Drive 文件 ID、Webhook 与本地 Token），提 Issue 一贴即可秒级定位。
- **🫧 继承 v3.1 全部旗舰能力**：迷你悬浮胶囊可缩小模式 + 紧凑缩放防顶出屏、A100 80GB 显存下限过滤（自动退 40GB）、错误分级指数退避、超时迟到孤儿卡对账、自动放行 `Run anyway`、三模定时/空闲自动关卡停费、鼠标活跃礼让与可选本地网关隧道热同步。

### 🧬 三代架构演进（Gen 1 → Gen 2 → Gen 3.2）

| 维度 | 第一代 (`Gen 1 · v1.x`) | 第二代 (`Gen 2 · v2.x`) | **第三代 (`Gen 3.2 · v3.2.1` 当前旗舰)** |
| :--- | :--- | :--- | :--- |
| **核心定位** | 基础 DOM 自动轮询抢卡器 | `MAIN` 世界底层 RPC 防降级安全抢卡器 | **全自动无人值守算力工作站（动态热池 + 手机推送 + 三模定时 + 闭环切卡）** |
| **切卡与适配** | 简单文本点击，易误点/受语言影响 | Shadow DOM 穿透 + 0.4m 顺位 | **弹窗强隔离 + radio 闭环校验 + `#runtime-menu-button` 多语言 + 折叠顶栏自恢复** |
| **选卡与风控** | 固定间隔死刷，不区分 40G/80G | 0.4m 极速顺位 + 零等待拦 L4/T4 | **动态热池加权 + A100 80G 显存校验 + 错误分级指数退避 + 孤儿卡对账 + 鼠标礼让** |
| **抢后动作** | 仅播放提示音，需人工守在电脑前点运行 | 窗口弹至最前 + 系统常驻通知 + 24h 到期续抢 | **🚀 自动执行 `Run All` / `首格` / `保活格` + 自动放行 Run Anyway + 手机 Webhook 推送 + 隧道热同步** |
| **定时与稳定性** | 无定时，开抢与关卡全靠人工熬夜盯守 | 仅支持被平台 24 小时强制回收后被动续抢 | **⏰ 预约开抢 + 🛑 三模停卡（满时长/指定时刻/任务空闲） + 🟡 WS 假断连识别** |
| **遥测界面** | 初代极简白底单列悬浮框 | 二代紧凑功能开关列表 | **🎨 Gen 3.2 迷你悬浮胶囊 + 7 天时段放货热力图 + CU 可用小时 + 一键脱敏诊断** |

---

### ✨ 第三代核心功能详解

#### 1. ⚡ 一键极速启动 & 抢到自动执行引擎（One-Click Express & Auto-Run）
- **顶部「⚡ 一键极速启动」主按钮**：无需繁琐配置，一键自动载入高配优选策略（未勾选卡型时自动锁定 `H100 + G4 (96G) + A100` 双内存池、`0.4 分钟` 极速顺位轮换、自动开启号内占卡预检），并在抢到目标 GPU 后自动触发预设笔记本任务。
- **四种抢后自动化动作可选**（配备 **「▶️ 立即执行」** 按钮，已连上运行时也能随时一键触发）：
  1. `🚀 自动「全部运行 (Run All)」`：抢到目标卡并完成内核就绪握手后，自动调用底层 Notebook `runAll()`，非常适合大模型推理服务端、内网穿透隧道、微调训练脚本的**全无人值守冷启动**。
  2. `▶️ 自动运行「第 1 个代码格」`：精准触发笔记本首个代码单元格，适合单格启动器或初始化挂载脚本。
  3. `🛡️ 自动注入并运行「防闲置保活格」`：幂等插入/复用带 `# [CGG-AUTO-KEEPALIVE]` 标记的轻量心跳单元格并后台运行，避免空载掉线。
  4. `⏸️ 不自动运行代码（仅弹窗响铃提醒）`：保留纯抢卡模式，命中瞬间自动将浏览器窗口置顶并响铃通知。

#### 2. ⏰ 双向智能定时系统（预约定时开抢 + 定时自动关卡停费）
基于浏览器底层 **`chrome.alarms` 持久化闹钟 + 本地 `Web Worker` 双重高精度计时**，即使标签页处于后台也能准点唤醒：
- **⏰ 预约定时开抢**：
  - 支持指定任意目标时刻（`HH:MM`，若设定时刻已过则自动顺延至次日同一时刻），并提供 **`+30m` / `+1h`** 快捷预约胶囊按钮。
  - 状态栏实时显示 `⏰ 距开抢 HH:MM:SS` 倒计时；到达预约时刻自动唤醒页面并启动抢卡流水线（适合算力释放高峰期定时蹲卡）。
- **🛑 三模定时自动关卡停费（彻底告别睡着/跑完忘关卡烧空 CU）**：
  - 支持 **「按运行时长（`0.2 ~ 23.5` 小时）」**、**「按指定时刻（`HH:MM` 准点关卡）」** 与 **「任务空闲（全部代码格空闲 `3 ~ 240` 分钟自动停卡）」** 三种模式；无论本次卡是刚刚抢到的，还是在已连接状态下中途勾选开启，均实时计算并显示倒计时。
  - **60 秒防误关缓冲预警**：距离自动关卡还有 60 秒时，面板弹出醒目红色预警横幅、播放双声警示音并推送带 **「🛑 取消本次定时关卡（继续使用）」** 按钮的系统常驻通知；正在忙可一键取消，无人响应则准点安全中断执行、签发单次受控硬件释放令牌执行 `unassignCurrentVm` 彻底删除运行时停止计费。

#### 3. 🛡️ 五层 Fail-Closed 防误删硬锁 & 零等待防降级（安全基石）
- **五层防误删硬锁（默认拒绝一切模糊删卡）**：
  1. 全渠道硬件识别（`CreateAssignment` / `GetAssignment` + `/api/colab/resources` 真实硬件名 + `kernel.getEndpoint()` + 底栏状态），出现 `(GPU)` 绝不误判为 `CPU`；
  2. 白名单硬保护（`H100 / G4 / A100` 及所有用户勾选卡型在抢卡期间永久禁止自动误删）；
  3. `MAIN` 世界 `unassignCurrent` 多源硬件预检哨兵；
  4. 浏览器网络层 `RuntimeService/DeleteAssignment` **单次加密令牌硬闸门**（仅明确识别到未勾选的低配降级卡，或用户亲手配置的「定时关卡」到点时才签发单次放行令牌）；
  5. 超时压线二次复核与终止会话确认弹窗保护。
- **纯按需启动纪律**：重启浏览器或新开标签页时**绝不静默自启抢卡**（仅恢复用户显式开启且尚未到期的定时预约/定时关卡闹钟），多账号同开安全可控。
- **零等待拦降级 + A100 双内存池 + 实时 CU 遥测 + 纯手动检查更新**：同轮 `1.2 秒` 顺位连试 `H100 → G4 (96G) → A100 (标准RAM + 高RAM)`，未勾选的 `L4 / T4` 回退请求在 `MAIN` 世界直接拦截（**0 误连、0 浪费 CU**）；底栏实时展示 CU 余额、消耗速率与活跃会话数。

---

### 🏗️ 第三代架构与全自动生命周期状态机

#### 1. 模块通信与跨世界协同拓扑（Gen 3）
```mermaid
flowchart LR
    subgraph EXT["Chrome / Edge 扩展 (MV3 · Gen 3)"]
        BG["background.js 后台服务 & chrome.alarms 闹钟"]
        UI["#cgg-root 第三代模块化悬浮工作站"]
        ENG["content.js 抢卡 / 双向定时 / 看护引擎"]
        GUARD["Blocker 验证码与配额熔断器"]
    end

    subgraph MAIN["页面 MAIN 世界桥接 (page-bridge.js v3.0.0)"]
        RPC["CreateAssignment / DeleteAssignment 五层硬锁"]
        EXEC["Notebook 自动执行引擎 (RunAll / 首格 / 保活)"]
        TELE["Kernel 会话直连探测 & CU 实时遥测"]
    end

    subgraph STORE["分层状态存储"]
        SS["sessionStorage 单标签定时与会话隔离"]
        LS["chrome.storage.local 全局偏好记忆"]
    end

    UI -->|"⚡ 一键极速启动 / 定时配置"| ENG
    BG <-->|"定时开抢 / 60s关卡预警 / 窗口置顶"| ENG
    ENG <-->|"读写单页闹钟与运行态"| SS
    UI <-->|"持久化用户配置"| LS
    ENG <-->|"CustomEvent 跨世界指令"| RPC
    ENG -->|"抢到卡自动触发运行"| EXEC
    TELE -->|"活跃会话数 & CU/h"| UI
    GUARD -->|"异常立即安全暂停"| ENG
```

#### 2. 第三代全链路无人值守工作流
```mermaid
flowchart TD
    ENTRY(["用户点击「⚡ 一键极速启动」或开启「⏰ 预约定时开抢」"]) --> SCHED{"是否处于预约等待态?"}
    SCHED -->|"是"| WAIT_ALARM["chrome.alarms + Worker 倒计时至目标时刻自动唤醒"]
    WAIT_ALARM --> PRECHECK
    SCHED -->|"否 (立即开抢)"| PRECHECK["直连 Kernel 检测号内是否已有占额高配 GPU"]

    PRECHECK -->|"号内已有高配卡"| SAFE_STOP(["安全暂停并弹窗提醒，防止无效死刷"])
    PRECHECK -->|"通过"| ROTATE["同轮极速顺位尝试 H100 → G4 (96G) → A100 (双内存池)"]

    ROTATE --> OUTCOME{"五层硬件核验分配结果"}
    OUTCOME -->|"无库存 AssignFailure [4]"| NEXT_TIER["1.2 秒极速切换同轮下一顺位 / 轮末 0.4m±20% 冷却"]
    NEXT_TIER --> ROTATE

    OUTCOME -->|"被静默降级至未勾选低配卡"| INTERCEPT["签发单次受控令牌立即释放，0 浪费计算单元"]
    INTERCEPT --> NEXT_TIER

    OUTCOME -->|"✅ 命中目标 GPU"| HIT["窗口置顶激活 + 升调提示音 + 广播停止其它抢卡标签页"]
    HIT --> AUTORUN{"是否开启抢到自动执行?"}
    AUTORUN -->|"全部运行 / 首格 / 保活格"| RUN_NB["等待 Kernel 就绪并自动触发笔记本代码执行"]
    AUTORUN -->|"不自动运行"| WATCH
    RUN_NB --> WATCH["进入防闲置看护 & 启动定时关卡倒计时 (若已开启)"]

    WATCH --> AUTOSTOP{"到达定时关卡前 60 秒?"}
    AUTOSTOP -->|"是"| WARN60["弹出 60s 红色预警条 + 系统通知「一键取消」按钮"]
    WARN60 -->|"60s 内点击取消"| WATCH
    WARN60 -->|"倒计时归零"| SHUTDOWN(["自动中断单元格 → 受控释放并删除运行时 → 彻底停止计费"])
```

---

### 📦 安装与升级方法（30 秒）
1. 点击下载 **[📥 colab-gpu-grabber-v3.2.1.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v3.2.1/colab-gpu-grabber-v3.2.1.zip)** 并解压到本地任意固定目录。
2. Chrome 地址栏输入 `chrome://extensions`（Edge 输入 `edge://extensions`），开启右上角 **开发者模式**。
3. 点击左上角 **加载已解压的扩展程序**，选中解压后的文件夹即可（从旧版升级的用户直接覆盖文件后在扩展卡片点击刷新图标 `↻`，再刷新笔记本网页即可看到 `v3.2.1` 标识）。

### 🚀 第三代典型使用场景
- **场景 A：一键全自动部署大模型 / 跑训练**
  打开准备好的部署或训练笔记本 → 在面板「抢到后自动执行」下拉框选择 **`🚀 自动「全部运行 (Run All)」`** →（可选）勾选 **`🛑 定时关卡`** 设为 `3 小时` → 点击顶部 **`⚡ 一键极速启动`**。插件将自动抢到 `H100 / G4 / A100`、自动跑起全部代码，并在 3 小时后提前 60 秒预警、无人取消则自动删卡停费。
- **场景 B：凌晨/算力低谷期定时预约蹲卡**
  勾选 **`⏰ 预约开抢`** 并设定目标时间（或点 `+30m` / `+1h`）→ 保持浏览器开启即可安心离开，到点自动唤醒开抢。
- **场景 C：手动正在用卡，防止睡着忘关机白烧几百 CU**
  即使不抢卡，平时手动连上 GPU 后，直接勾选面板上的 **`🛑 定时关卡`**（例如设 `2.5 小时` 或设为 `02:00` 准点关卡），到点自动断开并删除运行时，彻底杜绝过夜空烧计算单元。

### ⚠️ 注意事项
- `H100` / `G4` / `A100` 需要账号具备相应订阅或可用计算单元（Compute Units）。
- **节点赛区提示（重要）**：平台会按当前网络出口 IP 就近分配机房（亚太出口多路由至新加坡小池，**北美出口**通常路由至美中 `us-central1` 等主力大池，`H100 / G4 / A100` 库存充裕度显著更高）。若连续多轮提示 `AssignFailure [4]`，建议切换至美国出口节点后重试。
- **单账号高配并发上限**：同一账号同一时刻最多只能持有 **1 张高配 GPU**；面板内置「开抢前检测号内已占卡」开关（默认开启），也可随时点击 `🔎 查号内卡` 一键静默核查。

### 📊 2026 云端 GPU 规格与计算单元速查表

| 选项 | 实际显卡型号 | 显存容量 | 最低门槛 | 参考消耗速率 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`H100 GPU`** | NVIDIA H100 (Hopper) | **80 GB** HBM3 | Pro+ / 付费计算单元 | ~16–18+ CU/小时 | FP8/BF16 峰值吞吐最快；高峰期最紧俏 |
| **`G4 GPU`** | NVIDIA RTX PRO 6000 (Blackwell) | **96 GB** GDDR7 | Pro+ / 高阶套餐 | ~9–10 CU/小时 | **单卡显存天花板（96 GB）**，跑百 B 级量化大模型性价比之王 |
| **`A100 GPU`** | NVIDIA A100 (40GB / 80GB) | **40 GB / 80 GB** | Pro / Pro+ / Pay-As-You-Go | ~9.6–13.1 CU/小时 | 大模型微调、主力高配推理卡（支持标准/高 RAM 双池同轮连试） |
| **`L4 GPU`** | NVIDIA L4 | **22.5 GB** | Pro / Pro+ / Pay-As-You-Go | ~1.5–2.7 CU/小时 | 24G 甜点卡；高配缺货时常见回退目标（未勾选时自动拦截） |
| **`T4 GPU`** | NVIDIA T4 | **16 GB** | 免费版 / Pro | ~1.0–1.3 CU/小时 | 入门与应急测试卡 |

### ⚖️ 版权、商标与免责声明
- **开源许可（MIT License）**：本仓库全部源码、文档与自绘几何图标均为原创，基于 **[MIT License](LICENSE)** 开源。
- **商标声明（Trademarks）**：本项目为独立第三方开源浏览器扩展，**与 Google LLC、NVIDIA Corporation 无任何隶属、合作或官方背书关系**。文中提及的产品或硬件名称均为其各自所有者的商标，仅作兼容性说明。
- **合规使用（Disclaimer）**：本工具仅面向拥有合法计算单元的用户提供自动化辅助与防误扣费定时管理，请遵守平台服务条款。

---

## 🌐 English — Generation 3.2 (`v3.2.1`)

**Generation 3.2 (`GEN 3.2 · v3.2.1`)** hardens runtime switching and multi-language resilience (fixing GitHub Issues [#1](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/issues/1) & [#2](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/issues/2)) and adds high-scarcity grabbing & mobile alerting tools:

### ✨ What's New in `v3.2.1`
- **🎯 Dialog-Isolated Runtime Switching & Closed-Loop Radio Verification (Fixes #2)**: Locks onto the open "Change runtime type" dialog subtree first so notebook Markdown containing `L4`/`T4`/`A100` can never hijack clicks; targets exact `md-radio` controls via `label[for]` and single-radio containers, verifying `checked`/`aria-checked` before clicking Save.
- **🌐 Language-Independent Menu & Collapsed Header Recovery (Fixes #1)**: Prioritizes `#runtime-menu-button` plus multi-language labels (zh-CN / zh-TW / EN / JA / KO), auto-expands collapsed headers or falls back to the connect-button dropdown, and handles short viewports cleanly.
- **🟡 Background Tab WebSocket False-Disconnect Detection**: Distinguishes browser-tab WS detachment from real VM termination so active GPUs aren't falsely marked dead or re-grabbed.
- **🔥 Adaptive Hot-Pool Focus**: When polling multiple GPUs, automatically cools down chronically empty GPUs (12+ consecutive stockouts) to every 3rd round so request pacing stays focused on active pools.
- **📊 Local 7-Day GPU × Hour-of-Day Heatmap**: Purely local 24-hour bar chart & per-GPU hit-rate breakdown to pinpoint peak GPU availability hours.
- **🔔 Optional Mobile Webhook Push (OFF by default)**: Direct notifications via **Bark, Telegram, Feishu/Lark, DingTalk, WeCom, ServerChan, Discord, ntfy, or custom HTTPS Webhook** on grab success, CAPTCHA/quota alerts, disconnect, and 60s auto-stop warnings.
- **🩺 One-Click Sanitized Diagnostic Snapshot**: Copies a privacy-scrubbed JSON diagnostic bundle (emails, Drive IDs, tokens, and Webhook URLs automatically stripped) for fast issue triage.

### 📦 Installation (30 Seconds)
1. Download **[colab-gpu-grabber-v3.2.1.zip](https://github.com/liraelcelebrate-beep/colab-gpu-grabber/releases/download/v3.2.1/colab-gpu-grabber-v3.2.1.zip)** and extract it.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.

### ⚖️ License & Disclaimer
Released under the **[MIT License](LICENSE)**. Independent open-source extension; **not affiliated with, endorsed by, or sponsored by Google LLC or NVIDIA Corporation**. Please use responsibly in compliance with platform Terms of Service.
