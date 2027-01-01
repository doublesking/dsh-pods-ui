# Changelog

## 3.4.0

- **融合实时浏览器分屏（`Surf` + `agent-browser` 双视图）**：
  - 顶部栏新增融合浏览器入口按钮（带活跃会话青色呼吸灯），采用独立常驻 React 根节点挂载，彻底避免跨断点白屏与事件冒泡误切会话。
  - **桌面端**支持右侧可拖拽分屏（60fps `rAF` 零延迟、五重防粘死兜底、保留左侧最小安全宽度）与一键扩宽；**平板 / 手机端（`< 900px`）**默认采用「上浏览器、下对话区」宽屏上下分屏，支持底边拖拽调高、一键浏览器全屏与单指滑动滚屏/轻点交互。
  - 内置 **纯净接管**（直连 WebSocket 实时画面、按舞台宽高自动重排 Chrome 视口、`agent-browser keyboard inserttext` 桌面原生中文输入法代理 + 移动端「输文字」中文输入条、前进/后退/刷新/地址栏/关闭）与 **完整面板** 双视图一键切换。
  - 新增 `GET /api/dsh-pod-ui/browser/status` 与 `POST /api/dsh-pod-ui/browser/exec` 宿主安全桥接（`lib/browser-bridge.js`，严格白名单 + 防 SSRF 校验）及可选配置项 `browserUrl` / `browserDashboardPort`（零硬编码，支持界面内覆盖）。
- **主会话 ↔ 常驻子模块协作总线与分级自动审批**：
  - 新增 4 个原生跨会话工具：`pod_dispatch_module`、`pod_report_main`、`pod_request_main`、`pod_list_module_tasks`（`lib/module-bus.js`，任务台账 `0600` 落盘于 `workDir/.pod-tasks/tasks.json`），通过 DSH 原生 `turn-trigger` 折叠通知递送，不再刷屏大号用户气泡。
  - 确立主会话独占 `sudo`/root 提权边界：子模块与子智能体直跑 `sudo` 在 `tools/pre-execute` 被拦截并引导走 `pod_request_main`，主会话执行提权仍需人工确认。
  - 升级低风险自动放行策略（`lib/approval-policy.js`）：为常驻子模块注册共享 `workDir` 可写权限，引入引号感知的 shell 校验，自动放行只读诊断、安全公网 `agent-browser` 浏览与工作区非敏感日志写入，红线操作（`sudo`、邮件写操作、删除/破坏性命令、内网 SSRF、敏感凭据等）一律保持人工审批。
- **新手引导与多端 UI 精磨**：
  - 重排新手引导卡（外置星铃立绘紧贴顶沿、消除入场闪动），按输入框上方实际剩余高度自动切换紧凑排版并固定底部操作栏，彻底解决高 DPI 缩放或矮屏下的按钮截断问题。
  - 初始消息流从星铃与渐变遮罩下方起排，滚动经过顶部时柔和淡出；自动同步 `memory/user.md` 自定义伙伴称呼到星铃气泡；隐藏与整体视觉不搭的「已编辑文件」差异卡；修复移动端头部按钮被顶部遮罩模糊的问题并优化多设备屏幕断点。

## 3.3.0

- **调度急停与子智能体运行时护栏**：
  - 新增全局一键急停与按模块单独暂停/恢复（`lib/control-state.js`、`~/.dsh/pod-control.json` + 工作区只读策略镜像 `.pod-runtime-policy.json`）；暂停瞬间通过 `interruptByParent` 立即中止对应运行中的子智能体，模块行内保留轻量「已暂停」徽章。
  - 将跨模块 **「待你拍板（Waiting for You）」** 与全局急停状态直接合并进 **星玲下方现有状态气泡与下拉菜单**（不新增独立侧栏区块），实时汇总全部会话/子智能体的 `pendingInteraction`、Muse 审批中任务与密文保险箱待填申请单，点击气泡一键直达对应会话、密文卡或解除全局急停。
  - 新增可配置子智能体护栏（连续无进展续跑熔断、同一报错 3 次熔断、分级拍板、外部不可信输入降权、合并收割唤醒）并同步写入默认 `AGENTS.md` 模板。
- **宿主密文保险箱与代理注入**：
  - 新增 AES-256-GCM 宿主密文保险箱（`lib/secret-vault.js`，独立 `0600` 存储于 `~/.dsh/pod-secrets.vault.json` 与 `~/.dsh/pod-secrets.key`），支持密文申请单输入卡、版本轮换与即时撤销擦除，API 与聊天上下文永不回显明文。
  - 提供两类受信任宿主代注入消费者：`secret_http`（强制公网 HTTPS + `allowedHosts` 域名白名单 + 响应密文自动擦除）与独立环境变量注入 CLI（`lib/secret-exec.js`，自动擦除子进程 stdout/stderr 回显）。

## 3.2.0

- **记忆工作台与 Git 演化**：`memory/*.md` 升级为可编辑工作台（`.agent-log/*` 每日账本保持纯只读），新增 `INDEX.md` 加载预算进度条（200 行 / 24 KB，80% 预警、超限提醒与一键归档至 `memory/archive.md`）、`0600` 原子写盘、写前密钥自动脱敏、乐观锁防覆盖 Agent 新写入，以及基于 `memory/.git` 的历史提交、彩色 Diff 与一键回滚。
- **零 LLM 健康巡检 `Sentinel`**：新增纯代码只读巡检模块（`GET /api/dsh-pod-ui/sentinel` 与独立 CLI `lib/sentinel-cli.js`），扫描记忆密钥泄露风险、预算超限、近期账本异常聚类、`pod-ops` 滞留请求与 `pod-verify` 失败项，强制拒绝将报告写入 `workDir` 内部。
- **无状态场景预设包**：支持单文件 Markdown（`dsh-pod-preset/v1`）导入/导出（强制密钥脱敏、抹去本机路径、绝不导出个人记忆与日志；所有导入定时规则强制 `paused: true`），内置 3 套即用模板（全能个人助理 / AI 情报雷达 / VPS 运维值守）。
- **外部 IM 消息桥接**：新增飞书/Lark（含 HMAC-SHA256 签名）、企业微信、钉钉（含签名）、Slack、Discord 与自定义 HTTPS Webhook 桥接，凭据 `0600` 隔离存于 `~/.dsh/pod-im-bridge.json`，带公网 HTTPS SSRF 防护与外发脱敏；左下角新增「Pod 控制台」统一入口。

## 3.1.0

- 真正开箱即用：新增宿主侧幂等自动初始化模块（`lib/bootstrap.js`）与内置通用模板（`templates/`），市场一键安装后首次启动自动补齐全局回复风格准则（`~/.dsh/AGENTS.md`）、两层转存文件记忆系统（`~/work/memory/*`）、每日账本与复盘目录（`.agent-log/`、`review/`、`.trash/`、`out/`）及五大模块准则（仅创建缺失文件，绝不覆盖已有配置，支持 `autoSeed: false` 关闭）。
- 新增只读就绪状态路由 `GET /api/dsh-pod-ui/setup-status` 与 **Pod 主会话首屏新手引导卡**：首次打开自动展示记忆/回复风格、邮件插件（`dsh-email`）与登录门插件（`dsh-auth-gate`）就绪状态，点击「带我设置」自动绑定工作区并启动首次个性化初始化对话。
- 公开仓全局与五大模块准则全面脱敏通用化，清除所有个人环境硬编码；`deploy/install.sh` 新增 `--full` 一键全装（含 `dsh-email` + 打好 Glow 免 token 补丁的 `dsh-auth-gate@0.23.1` + 记忆与账本目录初始化）。
- 在中英市场详情页、仓库 README 与引导卡中醒目标明两个前置配套插件（`dsh-email`、`dsh-auth-gate`）。

## 3.0.2

- 修复窄屏 / 移动端（`<= 560px`）下顶部星铃精灵图相对容器向下溢出 36px 导致「星铃 · 待命中」胶囊叠压在立绘腿部的问题，改为相对容器贴底居中缩放。
- 修复 Gemini / Muse / 模块状态板在插件热重载或卸载时未注销 `visibilitychange` 监听器与定时器的资源泄漏，纳入 `ctx.effect` 统一清理。
- 全面就绪 DSH 插件市场：补齐 MIT 开源协议（`LICENSE`）、去掉 `private: true`、新增 `publishConfig.access = "public"`、顶层 `icon` 字段、`locale/en.json` + `locale/zh.json`（含 `meta.detail`）、双语 README（`README.md` / `README.zh.md`）与包内自包含展示截图（`assets/screenshots/*.png`），并附带符合官方 `format: 1` 规范的市场索引模板与自动化市场准入测试。
- 同步 `deploy/dsh-auth-gate/patches/dsh-auth-gate@0.23.1.patch` 进程内直签宿主 Cookie 补丁，消除域名直连触发 `dsh web authentication required` 与登录后 `?token=` 跳转。

## 3.0.1

- 左下角用户栏固定为低一档高度（64px），去掉首次进入时由高到低的动态重算跳变。
- 所有主区域会话（含主会话与各模块）统一隐藏左上角重复的头像与标题栏，仅右侧 Worker 子会话保留头部标题。
- 星铃与状态气泡整体上移并收紧间距，桌面与窄屏均减少顶部留白。

## 3.0.0

- 大版本更新：以星铃为中心的实时会话状态体验，README 补充六种形态、实时任务气泡及桌面/手机界面图；沿用现有配置，不需要迁移。
- 主会话顶部去掉重复的 Pod 头像、标题和说明；星铃及下方气泡上移，移除区域底部分隔线，保留侧栏身份与必要操作。
- 星铃气泡实时显示当前任务与思考、查资料、执行、回复等阶段，优先展示模块最新进度，并提示等待确认、帮手和异常；长文字单行省略，悬停可查看完整气泡文字。
- 星铃移到对话区顶部居中，主会话、模块和新会话都能看到，不再依赖输入框左侧的空白宽度。
- 新增工作（笔记本）、完善（清单）、学习（书本）、干饭（饭碗）、听音乐（耳机）和睡觉（抱枕）六种全身形态，可从菜单切换并记住空闲形态；真实任务运行时自动切回工作，完成后短暂庆祝。
- 星铃始终清晰，状态气泡放在她下方并沿用 Glow 毛玻璃渐变；对话区从星铃和气泡下方开始，自动滚动也不会遮挡立绘。若消息与星铃区域重叠，只降低消息框和文字的不透明度，不改变立绘或阻挡正文点击；兼容深浅色、窄屏和减少动态效果设置，不播放声音。

## 2.6.0

- 增强 `deploy/install.sh --with-auth`：在运行中的 `dsh-<profile>.service` 内调用时自动通过 `systemd-run --user` 脱离当前 cgroup 完成停服安装与重启，避免在 DSH 对话中安装登录插件时中断自身。
- 新增 `deploy/uninstall.sh`：卸载前自动清理 `pnpm-workspace.yaml` 中的 `patchedDependencies`，解决 `dsh plugin remove dsh-auth-gate` 报 `ERR_PNPM_UNUSED_PATCH` 的问题，并支持 `--purge-work`。
- 更新 `README.md` 安装路径为 `~/dsh-pods-debug`（避免在 DSH 内 clone 污染 `~/work`），补充卸载说明并同步顶部版本号。

## 2.5.0

- 修复 `pod-gemini/egress-proxy.mjs` 展开形式 IPv6（如 `0:0:0:0:0:0:0:1`、展开的 IPv4-mapped / NAT64 / 6to4 地址）绕过出站封锁的安全漏洞，并补齐单元测试。
- 修复 `deploy/install.sh` 使用自定义 `DSH_HOME` 时误停/重启线上 `dsh-<profile>.service` 的问题，并补齐缺参校验。
- 修复 `modules/ops/bin/check.sh` 残留未脱敏 tailnet 地址过滤规则，修正 `dsh-pod-ui/package.json` 仓库元数据链接。

## 2.4.0

- 会话首页和输入框旁使用原设计稿的全身星铃动画，随任务、休息和点击切换动作；五个模块的新手引导使用半身星铃。

## 2.3.0

- 新手引导卡片最大宽度从 560px 收窄到 420px，并减少两侧留白。

## 2.2.0

- 新手引导：吉祥物移到卡片外面，居中放大；卡片文字和按钮居中。
- 登录页品牌标识去掉外面那圈方形底板，图形撑满 52px，略宽于标题里的 “DSH”。
- 「带我设置」改用粘贴填入，Inbox、Radar 话术里的下划线不再被 Markdown 快捷键吃掉；没填进去时引导不会被标成完成。
- 窗口太矮时引导先收起吉祥物，正文可滚动。

## 2.1.0

- 回复里的标题也放进气泡，和正文一个样式。
- 去掉原生会话列表底部的白色渐隐条，左下用户栏和侧栏上半部分同一主题。
- 安装脚本写入 Pod 的回复规则（`~/.dsh/AGENTS.md`）和完整准则；登录插件按补丁版安装、关闭统计，装时先停 dsh。
- 安装脚本把准则额度（`agent-instructions` 的 `maxBytes`）设为 64 KB，否则 dsh 会丢掉全局准则，回复格式不生效。
- 登录补丁：纯 http 访问时首次设置能建管理员，退出登录后回到登录页。

## 2.0.0

- 默认模块改为 Inbox、Todo、Ops、Surf、Radar 五个；NAS、Cinema 改为可选，在 `modules` 里按名字写上即可加回。
- 修复第一次打开模块报 `workspace/invalid-path … ENOENT`：插件启动时建好工作目录和各模块目录，宿主半侧新增 `POST /api/dsh-pod-ui/ensure-dir`（只建配置里的目录），开模块会话前先调它。
- 新增模块新手引导：第一次进入内置模块时，吉祥物在输入框上方说明这一步要做什么（Inbox 连邮箱、Todo 记第一条、Ops 体检、Surf 装浏览器、Radar 配 AI HOT MCP），「带我设置」把引导话术填进输入框。
- 默认用户名改为 `Pod User`（缩写 PU）。
- 桌面端输入框下移（底部留白 24px → 8px），左下用户栏跟着变矮。
- `externalBoards` 默认关闭；装了 AGY（Gemini 外援）时写 `{ gemini: true }` 打开。

## 1.1.0

- 插件化：工作目录、模块列表、外援面板开关改为读本插件行的 `config`（`workDir` / `modules` / `externalBoards`），默认值为 `$HOME/work` 与原内置七个模块，不写配置时行为不变。
- 宿主半侧新增只读路由 `GET /api/dsh-pod-ui/config`，浏览器半侧启动时读取；读不到时回退默认值。
- 模块归属与 Muse 气泡判断跟随配置的 `workDir`，不再写死路径。
- `package.json` 补齐 dsh 插件清单字段（`manifestVersion`、`kind`、`icon`、`capabilities`、`engines`、`repository`），新增 `icon.svg`、README、CHANGELOG。

## 1.0.1

- 此前版本，见仓库提交历史。
