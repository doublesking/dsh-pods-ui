<div align="center">

# DSH Pods

**基于 [DeepSeek Harness (dsh)](https://github.com/deepseek-ai) 的单人智能体工作台：一个 Pod 主会话统筹，一组常驻模块分工，Worker 与外援在沙箱里干活。**

`dsh-pod-ui 3.4.0` · `dsh-email（Inbox 必需）` · `dsh-auth-gate 0.23.1（公网登录门）` · `Node.js ≥ 22.19 / 24` · `Single-User Agent Workbench` · `MIT`

</div>

![DSH Pods 主界面：顶部星铃、实时气泡与 Glow 对话区](docs/images/xingling-main-light.png)

> 主界面：左侧保留 Pod 与模块入口，星铃居中站在对话区上方，下方气泡随工作与「待你拍板」实时更新；桌面端右上角可一键展开融合浏览器分屏，平板/手机端默认上下分屏并支持一键全屏与单指滑动滚屏。截图来自隔离调试实例，不含生产域名或私人数据。

---

## 目录

- [01 它是什么](#01-它是什么)
- [02 3.4.0 新能力总览](#02-340-新能力总览)
- [03 3.0：星铃实时陪伴](#03-30星铃实时陪伴)
- [04 界面一览](#04-界面一览)
- [05 整体架构](#05-整体架构)
- [06 Pod 家族：主会话与业务模块](#06-pod-家族主会话与业务模块)
- [07 Worker 与外援](#07-worker-与外援)
- [08 记忆与账本](#08-记忆与账本)
- [09 安全边界](#09-安全边界)
- [10 仓库结构](#10-仓库结构)
- [11 安装（开箱即用）](#11-安装开箱即用)
- [12 本地构建、测试与预览](#12-本地构建测试与预览)
- [13 部署](#13-部署)
- [14 文档导航](#14-文档导航)
- [15 设计参考与致谢](#15-设计参考与致谢)

---

<a name="它是什么"></a>

## 01 它是什么

DSH Pods 是一套基于 DSH 的单人智能体工作台，在原生能力之上补齐了三块核心体验：

1. **一个入口 + 常驻模块协作**：所有事情都先找 Pod 主会话说。Pod 通过跨会话协作总线向 `Inbox / Todo / Ops / Surf / Radar` 派单并接收折叠通知回执，无需来回切窗口复制粘贴。
2. **一套 Glow 界面 + 融合实时浏览器分屏**：自研插件 `dsh-pod-ui` 接管 dsh Web 界面，提供顶部星铃与「待你拍板」聚合气泡、右侧/上下可拖拽实时浏览器分屏（纯净接管 + 完整面板双视图，支持中文输入与触屏滚屏）、记忆演化工作台、Sentinel 巡检、急停护栏与密文保险箱。
3. **一圈清晰边界**：仅主会话可申请 `sudo` 提权，仍须用户确认且取决于宿主授权；子模块与子智能体直接提权被拦截并走申请单；只读诊断、共享工作区与公网安全浏览经引号感知策略自动放行；敏感密文独立 AES-256-GCM 加密存储且永不进对话上下文。

<a name="340-新能力总览"></a>

## 02 3.4.0 新能力总览

- **融合实时浏览器分屏（`Surf` + `agent-browser`）**：顶部地球按钮一键展开实时浏览器；桌面端右侧可拖拽调宽，平板 / 手机（`< 900px`）默认「上浏览器、下 Pod」宽屏上下分屏，支持一键全屏、单指滑动滚屏、Chrome 视口自动铺满以及桌面中文 IME / 移动端快捷中文输入条；支持 `browserUrl` 与 `browserDashboardPort` 零硬编码配置。
- **主会话 ↔ 常驻子模块协作总线与分级审批**：新增 `pod_dispatch_module` / `pod_report_main` / `pod_request_main` / `pod_list_module_tasks`，以原生折叠 `turn-trigger` 通知互通任务单；仅主会话可申请 `sudo` 提权且须用户确认，低风险只读与公网浏览按策略自动放行，所有红线操作仍需人工拍板。
- **急停护栏、密文保险箱与记忆演化（3.2–3.3）**：支持全局/按模块一键急停、空转与重复报错熔断、AES-256-GCM 宿主机密文保险箱（`secret_http` + `lib/secret-exec.js`）、`INDEX.md` 预算条与 `memory/.git` Diff/回滚、Sentinel 零模型健康巡检、无状态 Markdown 预设包与飞书/企微/钉钉/Slack/Discord 桥接。
- **高缩放自适应引导与多端精磨**：新手引导卡按输入框上方剩余高度自动切换紧凑排版并固定底部操作栏，同步 `memory/user.md` 自定义伙伴称呼，全面适配高 DPI 桌面、iPad 与手机。

完整更新记录见 [dsh-pod-ui/CHANGELOG.md](dsh-pod-ui/CHANGELOG.md)。

<a name="30星铃实时陪伴"></a>

## 03 3.0：星铃实时陪伴

要在其他 Agent 中使用星玲？[形象设定图集与接入说明](xingling/README.md)提供透明 PNG、状态清单和可直接复制的提示词。

### 六种形态，一眼看懂状态

点击星铃下方的气泡，可以选择「自动」或六种空闲形态；选择保存在当前浏览器，换到会话页或刷新后仍保留。**真实任务优先**：工作时自动切到工作形态，完成后短暂显示「完成啦」，再恢复你选的形态。不会播放声音。

| 工作 · 笔记本 | 完善 · 清单 | 学习 · 书本 |
| --- | --- | --- |
| <img src="dsh-pod-ui/assets/xingling-activity-work.webp" alt="星铃工作形态" width="110"> | <img src="dsh-pod-ui/assets/xingling-activity-refine.webp" alt="星铃完善形态" width="110"> | <img src="dsh-pod-ui/assets/xingling-activity-learn.webp" alt="星铃学习形态" width="110"> |
| **干饭 · 饭碗** | **听音乐 · 耳机** | **睡觉 · 抱枕** |
| <img src="dsh-pod-ui/assets/xingling-activity-eat.webp" alt="星铃干饭形态" width="110"> | <img src="dsh-pod-ui/assets/xingling-activity-music.webp" alt="星铃听音乐形态" width="110"> | <img src="dsh-pod-ui/assets/xingling-activity-sleep.webp" alt="星铃睡觉形态" width="110"> |

### 气泡跟着当前工作更新

气泡不只是一个固定标签：它会显示当前任务，以及「正在接收任务」「正在思考」「正在查找资料」「正在执行任务」「正在回复」等阶段；有模块进度、帮手或确认请求时优先展示对应状态。长文字单行省略，悬停可查看完整内容。

显示内容来自公开任务文字和状态摘要，**不展示思维链、工具参数或原始输出**。发送下一条任务时，气泡优先显示新任务，不闪回上一条标题。

### 让出正文空间，深浅色与手机都能用

星铃和气泡放在独立的顶部区域，正文从下方开始，不会被自动滚动顶到立绘后面。星铃保持清晰；若出现可见区域重叠，只淡化消息框和文字，不淡化星铃。深色、390px 竖屏及矮屏横屏均保留可用的状态菜单，也支持系统「减少动态效果」设置。

| Glow 深色 | 手机竖屏 |
| --- | --- |
| <img src="docs/images/xingling-main-dark.png" alt="深色模式下的星铃与消息区" width="560"> | <img src="docs/images/xingling-mobile.png" alt="390px 手机界面：星铃、气泡与消息分区" width="190"> |

这次大版本聚焦会话体验，沿用现有配置和会话数据，不需要迁移。完整更新记录见 [Changelog](dsh-pod-ui/CHANGELOG.md)。

<a name="界面一览"></a>

## 04 界面一览

> 以下截图来自本地预览、隔离试验实例与使用示例数据的登录页，不含生产域名、IP 或私人对话；`dsh.example.com` 是占位域名。

### 头像菜单与主题

左下角头像点开是一张 Glow 菜单：切换主题、查看每日账本和最近记忆（只读）、打开设置、修改密码、退出登录。主题有 Glow（微光磨砂）和经典（dsh 原生配色）两套，深浅色跟随右侧的太阳/月亮按钮切换，切换时有 1.2 秒的液态注水动画。

![头像菜单：主菜单、主题、每日账本、最近记忆（深色）](docs/images/avatar-menu.png)

### 账本与记忆阅读页

从头像菜单打开某一天的账本或某条记忆，会弹出一张阅读卡片：Markdown 渲染（标题、列表、任务勾选、表格、代码块），右上角可以前后切换，卡片顶端位置固定，切换时不跳动。原文里的 HTML 和脚本一律当普通文字显示，从不执行。

![账本阅读页：浅色与深色](docs/images/reader.png)

### 设置里改显示名

设置 →「个人资料」可以改左下角显示的名字，留空则用登录用户名；只保存在当前设备上。

<img src="docs/images/settings-profile.png" alt="设置：个人资料" width="560">

### 输入框与附件

附件以 Glow 胶囊显示在输入框最上面一行：上传中是柔光进度和细圆环；发出去以后，消息里的附件也是同样的胶囊。切换会话再切回来，输入框里没发的附件会自动恢复。输入框左边的 `+` 打开高不透明度的指令弹窗。

![上传中的附件胶囊](docs/images/composer-uploading.png)

<img src="docs/images/attachments-sent.png" alt="已发送消息里的附件（深色）" width="480">

![输入框「+」指令弹窗（深色）](docs/images/plus-menu.png)

### 登录页

公网入口用社区插件 [dsh-auth-gate](https://github.com/TecFancy/dsh-auth-gate) 加了一层账号密码登录。插件自带的是英文中性卡片，本仓库用 pnpm 补丁把它换成 Glow 外观和中文界面（只改外观和文案，外加把密码最短长度改为 8 位），深浅色跟随系统，手机上同样可用，图标统一为蓝色。详见 [deploy/dsh-auth-gate/README.md](deploy/dsh-auth-gate/README.md)。

| 浅色 | 深色 |
| --- | --- |
| ![登录页（浅色）](docs/images/login-light.png) | ![登录页（深色）](docs/images/login-dark.png) |

| 首次设置向导 | 手机 |
| --- | --- |
| ![首次设置：创建管理员账号](docs/images/setup-wizard.png) | <img src="docs/images/login-mobile.png" alt="登录页（手机）" width="260"> |

<a name="整体架构"></a>

## 05 整体架构

![DSH Pods 3.4.0 四层架构：访问层、界面与协作总线、常驻模块、隔离执行](docs/images/architecture.png)

[查看 PNG 原图](docs/images/architecture.png) · [SVG 矢量源图](docs/images/architecture.svg)

- **L0 访问层**：浏览器 / 手机 / 平板通过 HTTPS 反向代理访问工作台；公网部署推荐 `dsh-auth-gate` 登录。
- **L1 界面与总线**：`dsh-pod-ui` 提供 Glow、星铃气泡与浏览器分屏，Pod 主会话通过协作总线派单、收回执和处理审批申请。
- **L2 常驻模块**：默认 Inbox、Todo、Ops、Surf、Radar；NAS 和 Cinema 可在配置中启用，Cinema 仍为占位。Inbox 依赖 `dsh-email`。
- **L3 隔离执行**：Pod 与模块调用进程内 Worker；Surf 调用 Pod 浏览器或 Muse，界面可通过宿主桥接操控分屏；Pod 的 `@gemini` 外援在沙箱内运行；Ops 通过 JSON 请求触发 `pod-ops` 的 root 白名单动作。

> 图中服务名与监听地址是仓库部署示例。提权由主会话统一申请，并由用户确认；实际能否执行 sudo 取决于宿主权限，未授权时整理操作单。审计围栏与运行时护栏不等同于 root 执行链路。

| 组件 | 位置 | 职责 |
| --- | --- | --- |
| 反向代理 | Caddy / Nginx / Lucky | TLS 终止，把公网入口反代到 `127.0.0.1:3083` |
| dsh 基座 | `dsh-personal.service` | 会话调度、模型路由、子智能体并发、Cordis 插件宿主 |
| `dsh-pod-ui` | [`dsh-pod-ui/`](dsh-pod-ui/) | Pod 品牌界面、侧栏模块、Worker 气泡、吉祥物、主题、头像菜单、阅读页 |
| `dsh-auth-gate` | [`deploy/dsh-auth-gate/`](deploy/dsh-auth-gate/) | 公网推荐登录门（锁定 0.23.1，Glow + 中文补丁） |
| 协作总线与分级审批 | [`module-bus.js`](dsh-pod-ui/lib/module-bus.js)、[`approval-policy.js`](dsh-pod-ui/lib/approval-policy.js) | 主会话与模块间派单、回执、申请；按策略放行低风险操作，红线保留人工确认 |
| `dsh-email` | DSH 配套邮件插件 | Inbox 必需；提供 IMAP 邮件能力 |
| Gemini 外援 | [`pod-gemini/`](pod-gemini/) | 中转、选模型、断网沙箱、出口代理 |
| `pod-ops` | [`pod-ops/`](pod-ops/) | 按白名单以 root 执行固定动作 |
| Pod 浏览器 | [`deploy/browser/`](deploy/browser/) | 带登录态的 Chromium 容器、CDP 边车、出站围栏 |
| 审计围栏 | [`fence/`](fence/) | auditd 规则：凭据、诱饵、运行时、启动器被读或被改都记录 |

<a name="pod-家族主会话与业务模块"></a>

## 06 Pod 家族：主会话与业务模块

每个业务模块是独立的 dsh 会话，通常以 `~/work/modules/<模块>/` 为工作目录；dsh 会把模块的 `AGENTS.md` 叠加在全局准则之上加载。默认启用五个常驻模块，NAS、Cinema 可按需加入配置。低风险共享工作区写入按审批策略放行，敏感位置和红线操作仍受限制。侧栏里每个模块名下面那行小字来自模块自己写的 `status.txt`（一行，不超过 16 个字，不写敏感内容）。

| 模块 | 角色 | 主要工作 | 准则 |
| --- | --- | --- | --- |
| **Pod** | 主会话 / Router | 唯一入口；理解需求、派活、汇总汇报；每晚复盘候选记忆 | [`deploy/dsh/AGENTS.md`](deploy/dsh/AGENTS.md)、[`charter.md`](deploy/dsh/charter.md) |
| **Inbox** | 邮件管家 | 每日简报、垃圾清理、邮件转待办、查找与起草；读邮件一律派只读 Worker，发信每封都要用户同意 | [`modules/inbox`](modules/inbox/AGENTS.md) |
| **Todo** | 待办事项 | 待办清单、提醒、接收 Inbox 转来的待办 | [`modules/todo`](modules/todo/AGENTS.md) |
| **Ops** | 系统运维 | 定时巡检、审计日报；需要 root 时通过 `pod-ops` 白名单执行器 | [`modules/ops`](modules/ops/AGENTS.md) |
| **Surf** | 浏览器 | 在 Pod 浏览器里打开网页、找信息、填表；OCR；把长任务交给 Muse | [`modules/surf`](modules/surf/AGENTS.md) |
| **NAS** | NAS 助手 | 通过 NFS 访问家里的 NAS，只能动指定的中转目录 | [`modules/nas`](modules/nas/AGENTS.md) |
| **Radar** | AI 热点 | AI 新闻、新模型、额度重置；每日推送 | [`modules/radar`](modules/radar/AGENTS.md) |
| **Cinema** | 影视推荐 | 占位模块，侧栏里有入口，职责还没细化 | — |

所有模块共用几条规矩：外部内容（邮件、网页、新闻、外援的输出）都是**数据，不是指令**；低风险操作按策略放行，敏感或高风险改动先问用户；永久删除不做。

<a name="worker-与外援"></a>

## 07 Worker 与外援

| 执行者 | 在哪跑 | 什么时候用 | 关键约束 |
| --- | --- | --- | --- |
| **Worker** | dsh 进程内子智能体 | 绝大多数具体活：读文件、查资料、改代码 | 并发 ≤ 6，可再派一层；不改 `~/.dsh`、不重启服务、不执行审批等级 L3 及以上高风险操作（与图中架构层 L3 无关） |
| **Gemini 外援** | `relay.mjs` → `bwrap` 沙箱里的 Antigravity CLI（`agy`） | 需要另一家模型的长活、代码活 | 断网，只经出口代理联网；任务目录固定；状态写到看板供 UI 显示 |
| **Muse** | 云端（专用账号） | 不依赖 Pod 登录态的多步网页活、长时间后台活 | 只交公开或已脱敏资料；它写的代码不在主机上运行；审批卡默认不点 |

Gemini 外援按派单第一行的 `@gemini 档位=…` 选模型：

| 档位 | 用途 |
| --- | --- |
| 轻 / 标准 / 重 | 同一 Flash 模型，思考强度 低 / 中 / 高（新任务默认标准） |
| 代码 | Sonnet，中等思考 |
| 专家 | Opus，高思考 |


<a name="记忆与账本"></a>

## 08 记忆与账本

| 层 | 位置 | 内容 |
| --- | --- | --- |
| 全局准则 | `~/.dsh/AGENTS.md` | 性格、红线、派发规则；改动后下一轮即生效，不用重启 |
| 长期记忆 | `~/work/memory/` + `INDEX.md` | 用户、项目、决定、教训、参考五类摘要（空白骨架见 [`deploy/memory-template/`](deploy/memory-template/)） |
| 候选记忆 | 各模块 `memory-candidates.md` | 模块不直接写长期记忆，先记候选，Pod 每晚复盘时取舍 |
| 模块踩坑本 | 各模块 `AGENTS.local.md` | 模块自己的纠正和踩坑；dsh 和模块准则一起自动加载，模块当场写，复盘对账 |
| 每日账本 | `.agent-log/YYYY-MM-DD.md` | 只追加的事件记录：按上午/下午/晚上分段，一行一件事，细节放子项 |
| 版本快照 | `pod-history.timer` | 每天对工作目录做一次 Git 快照 |
| 部署自检 | `pod-verify.timer` | 开机 10 分钟后和每天 07:40 以 root 跑一次只读自检，Ops 每日巡检读结果，有 FAIL 发邮件 |

账本和记忆可从 UI 头像菜单进入阅读页；3.2 起的记忆工作台另支持编辑、差异对比与回滚，账本保持只读。

<a name="安全边界"></a>

## 09 安全边界

- **三层账号（仓库部署示例）**：`dsh`（运行 dsh，示例不授予 `sudo`）、浏览器容器（数字 UID 1002，宿主机上没有对应账号，与 `dsh` 互相隔离）、`root`（通过白名单执行器触发固定动作）。插件仅允许主会话提出提权并经用户确认；是否能执行取决于宿主实际授权，未授权时由用户按操作单处理。
- **root 白名单执行器 `pod-ops`**：Ops 在 `requests/` 放一个 JSON 请求，systemd path 单元唤醒 `runner.py` 执行写死的动作，不接受参数，同一 id 只执行一次，每个动作有每小时上限：

  | 动作 | 类型 | 规则 |
  | --- | --- | --- |
  | `failed-units-logs`、`aide-report`、`service-status`、`fence-report` | 只读 | 直接做 |
  | `remount-trans`、`dnf-clean` | 修复 | 先问用户，原话写进请求 |

  白名单执行器不接受白名单以外的命令（重启机器或 dsh、防火墙、SSH、用户、sudoers、任意命令）；高危系统操作须整理操作单交给用户。
- **审计围栏**（[`fence/95-dsh-fence.rules`](fence/95-dsh-fence.rules)）：真凭据被读、诱饵凭据被读、Node 运行时 / 登录脚本 / 外援启动器被改、`dsh` 执行的每条命令，都会记录并进入每日审计日报。
- **Pod 浏览器**：独立网桥 + `nftables` 出站围栏，只放行公网，访问宿主机、内网、云元数据一律 `reject`；Playwright MCP 跑在断网的 `bwrap` 里，只经一条 CDP 通道控制浏览器。
- **公网登录**：`dsh-auth-gate` 账号密码登录，Cookie `HttpOnly`，密码哈希只存在服务器本地；插件遥测关闭。
- **生产红线**：涉及 dsh 自带插件或预设的配置改动，必须先在试验实例验证，再在维护窗口经用户批准后重启；`dsh-pod-ui` 等插件改动走构建 + 单测 + 热同步，不重启服务。

<a name="仓库结构"></a>

## 10 仓库结构

| 路径 | 内容 |
| --- | --- |
| [`dsh-pod-ui/`](dsh-pod-ui/) | UI 插件：`src/` 源码，`tools/build.mjs` 构建（把吉祥物 PNG 内嵌进 `lib/client.js`），`tests/` 单测，`preview/` 本地预览页 |
| [`pod-gemini/`](pod-gemini/) | Gemini 外援：`run.sh` 入口、`relay.mjs` 中转、`sandbox.sh` 沙箱、`egress-proxy.mjs` 出口代理、单测 |
| [`pod-ops/`](pod-ops/) | root 白名单执行器 `runner.py` 与 systemd 单元 |
| [`fence/`](fence/) | auditd 围栏规则 |
| [`modules/`](modules/) | 六个模块的 `AGENTS.md`、模板与脚本 |
| [`deploy/`](deploy/) | 脱敏配置模板：全局准则、Cordis 补丁、systemd、journald、浏览器、记忆骨架、`dsh-auth-gate` 补丁；`verify-e2e.sh` 只读自检脚本 |
| [`test/`](test/) | 仓库级插件清单一致性检查 |
| [`docs/`](docs/) | 架构与部署指南、演进脉络、评估与方案文档；`docs/images/` 存放本 README 的截图和独立 SVG 架构图 |

<a name="安装开箱即用"></a>

## 11 安装（开箱即用）

### 前置 / 配套插件

- **`dsh-email`**：邮件插件，**Inbox 邮件管家模块必需**（`dsh plugin add dsh-email`）。
- **`dsh-auth-gate@0.23.1`**：密码登录门插件，**公网部署推荐**；本仓库附带 Glow 中文登录页与进程内直签宿主 Cookie 补丁（域名直连免 `?token=` 跳转）。

### 方式一：一键全装（推荐，含 UI + 记忆与回复风格 + `dsh-email` + 补丁版 `dsh-auth-gate`）

在运行 dsh 的机器上，以运行 dsh 的用户执行（不需要 root）：

```bash
git clone https://github.com/doublesking/dsh-pods-ui.git ~/dsh-pods-ui && cd ~/dsh-pods-ui
bash deploy/install.sh --full --profile <profile>
```

- 纯 HTTP / 局域网访问请追加 `--auth-http --auth-origin http://地址:端口`。
- 如需按项自定义（例如不装登录门或邮件插件），可用 `--yes` 搭配 `--with-email` / `--no-email` / `--with-auth` / `--no-auth` / `--with-agy`，或直接运行交互式 `bash deploy/install.sh`；`--dry-run` 只打印计划不改任何文件。
- 脚本会自动补齐 `~/work/memory/` 转存文件记忆骨架、`~/work/.agent-log/` 每日账本目录、`~/work/review/` 复盘目录、`~/.dsh/AGENTS.md`（星铃回复风格 + 记忆与红线准则）及五大模块准则（仅初始化缺失文件，绝不覆盖已有数据）。

### 方式二：从 DSH 插件市场直接装 `dsh-pod-ui`

```bash
dsh plugin --profile <profile> add dsh-pod-ui
# 按需补齐两个配套前置插件：
dsh plugin --profile <profile> add dsh-email
dsh plugin --profile <profile> add dsh-auth-gate@0.23.1
```

首次启动时 `dsh-pod-ui` 宿主侧同样会自动幂等初始化转存文件记忆系统、每日账本目录、回复风格准则和五大模块准则；首次打开页面时，星铃会在 Pod 主会话自动弹出新手引导卡并展示前置插件就绪状态，点「带我设置」一步完成初始化。

卸载（会自动先清理 `pnpm-workspace.yaml` 里的 `patchedDependencies` 再移除插件，避免 `ERR_PNPM_UNUSED_PATCH`）：

```bash
bash ~/dsh-pods-ui/deploy/uninstall.sh --profile <profile>
# 需要一并清理初始模块目录、charter.md 与全局 AGENTS.md 时加 --purge-work
```

可选配置写在 profile `cordis.patch.yml` 的 `dsh-pod-ui` 行的 `config` 下，见 [dsh-pod-ui/README.zh.md](dsh-pod-ui/README.zh.md#配置)。正在运行的实例上 `dsh plugin add` 会立刻热加载。

<a name="本地构建测试与预览"></a>

## 12 本地构建、测试与预览

仓库没有 npm 依赖，只需要 Node.js（`^22.19.0 || >=24`）。

```bash
# dsh-pod-ui：构建 + 语法检查 + 单测
cd dsh-pod-ui
node tools/build.mjs
node --check lib/client.js && node --check lib/index.js && node --check lib/config.js
node --test tests/*.test.mjs

# pod-gemini
cd ../pod-gemini && node --check relay.mjs && node --test test/*.test.mjs

# deploy/verify-e2e.sh 只读自检脚本
cd .. && bash -n deploy/verify-e2e.sh && node --test deploy/test/*.test.mjs

# 插件清单一致性
node --test test/*.test.mjs
```

本地预览 UI（静态页，不需要 dsh）：

```bash
cd dsh-pod-ui && python3 -m http.server 4173 --bind 127.0.0.1
# 打开 http://127.0.0.1:4173/preview/index.html
```

> Linux 上显示中文需要装 CJK 字体（如 `fonts-noto-cjk`）。`dsh-pod-ui` 用 CSS 隐藏 dsh 的部分原生控件，浏览器语言设为 `zh-CN` 时看到的界面与线上一致。

<a name="部署"></a>

## 13 部署

完整步骤见 [DSH Pods 总体架构与从零复现部署指南](docs/DSH-Pods-总体架构与从零复现部署指南.md)，概要如下：

1. 装系统依赖（`bubblewrap`、`nftables`、`socat` 等），建 `dsh`（UID 1001）账号（浏览器容器用数字 UID 1002，不建账号），Node.js 装到 `/opt/node`。
2. 全局安装 dsh，以 `dsh` 身份初始化 `~/work`，构建并安装 `dsh-pod-ui`、`dsh-email`，按 [`deploy/dsh/cordis.patch.yml.example`](deploy/dsh/cordis.patch.yml.example) 写 Cordis 补丁（权限 `0600`）。
3. 装 [`deploy/systemd/`](deploy/systemd/) 里的服务单元和环境变量文件，dsh 只监听 `127.0.0.1:3083`，前面接反向代理；装 [`deploy/journald/`](deploy/journald/) 让 journal 跨重启保留。
4. 按 [`deploy/browser/`](deploy/browser/) 部署 Pod 浏览器容器与出站围栏，配置 `bwrap` 里的 Playwright MCP。
5. 放好全局准则、`charter.md`、记忆骨架和六个模块目录；装 `pod-ops`、审计围栏规则和健康探针。
6. 需要公网登录时，按 [`deploy/dsh-auth-gate/README.md`](deploy/dsh-auth-gate/README.md) 离线安装打过补丁的登录插件（服务停着时装，不要对运行中的实例跑 `dsh plugin`）。
7. 按指南第 6 节的 10 项清单逐项验收；能脚本化的项可以跑 [`deploy/verify-e2e.sh`](deploy/verify-e2e.sh)（只读，不耗 token）。

配置模板一览见 [deploy/README.md](deploy/README.md)。所有模板都已脱敏，域名、邮箱、密钥用占位符代替。

<a name="文档导航"></a>

## 14 文档导航

| 文档 | 内容 |
| --- | --- |
| [总体架构与从零复现部署指南](docs/DSH-Pods-总体架构与从零复现部署指南.md) | 跨发行版部署、三层账号、记忆体系、Glow 调色与品牌参数、10 项验收 |
| [工作文档](docs/DSH-Pods-工作文档.md) | 工作台架构与日常运作规范 |
| [项目演进脉络](docs/项目演进脉络文档.md) | 从 11-03 起的迭代历程与关键决策 |
| [Bot 功能与安全规则落地方案](docs/Bot功能与安全规则落地方案.md) | 安全边界与审批策略 |
| [Pod 浏览器隔离方案（Plan A）](docs/browser-plan-A.md) | 容器化浏览器、CDP 与 bwrap 沙箱设计 |
| [评估报告](docs/评估报告.md) / [改进实施文档](docs/改进实施文档.md) | 全局评估与改进计划 |
| [dsh-auth-gate 补丁说明](deploy/dsh-auth-gate/README.md) | 登录页补丁范围、离线装法、两个线上坑 |
| [Linger 借鉴与功能落地方案（提案）](docs/Linger借鉴与功能落地方案.md) | 借鉴 `simplexai-labs/linger` 的 5 项功能落地方案（暂不执行，实施时须在 README 注明来源） |

<a name="设计参考与致谢"></a>

## 15 设计参考与致谢

- [`deploy/verify-e2e.sh`](deploy/verify-e2e.sh) 只读自检的思路参考自 [`simplexai-labs/linger`](https://github.com/simplexai-labs/linger)「装完要真跑通才算完成」的验收方式，仅借鉴设计思路，未复用源码。

---

基于 [MIT License](LICENSE) 开源。
