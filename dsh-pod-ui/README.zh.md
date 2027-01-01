# dsh-pod-ui

DSH Pods 的唯一入口界面：Pod 主会话 + 侧栏五大常驻模块、星铃实时任务陪伴、自动初始化转存文件记忆系统与回复风格、首次进入新手引导与前置插件状态检查，统一 Glow 磨砂玻璃风格。

## 3.4.0：融合实时浏览器分屏 · 跨模块协作总线 · 全端体验打磨

![星铃位于会话顶部，浅色 Glow 主题](./assets/screenshots/xingling-main-light.png)

![深色 Glow 主题效果](./assets/screenshots/xingling-main-dark.png)

- **融合实时浏览器分屏（纯净接管 + 完整面板双视图）**：右上角一键展开浏览器分屏，桌面端右侧可拖拽调宽、平板/手机默认「上浏览器、下对话区」上下分屏并支持一键全屏与单指滑动滚屏；视口随窗口自适应铺满，内置桌面原生中文输入法代理与移动端快捷「输文字」中文输入条，配合 `Surf` 模块与 `agent-browser` 双引擎实现单窗口无缝接管扫码、登录与检索。
- **主会话 ↔ 常驻子模块协作总线与分级审批**：主会话与 `Inbox / Todo / Ops / Surf / Radar` 通过原生 `turn-trigger` 折叠通知双向派单与回执（`pod_dispatch_module` / `pod_report_main` / `pod_request_main` / `pod_list_module_tasks`）；子模块/子智能体严禁直跑 `sudo`，只读诊断、工作区读写与公网安全浏览由引号感知策略自动放行，红线操作始终保留人工确认。
- **全局/按模块急停、待你拍板聚合与 AES-256-GCM 密文保险箱**：一键急停与子智能体运行时护栏（空转/报错熔断、分级拍板、不可信源降权），跨模块「待你拍板」直接汇总在星铃状态气泡；宿主密文保险箱（`0600` 加密隔离、`secret_http` + `lib/secret-exec.js`）确保密钥永不进模型上下文。
- **记忆演化工作台、Sentinel 零模型巡检、无状态预设包与外部 IM 桥接**：`INDEX.md` 预算进度条与一键归档、`0600` 写前脱敏编辑、`memory/.git` Diff 与一键回滚、只读健康巡检、单文件 Markdown 预设包及飞书/企微/钉钉/Slack/Discord 桥接。
- **开箱自动初始化、星铃陪伴与全端响应式适配**：首次启动幂等生成 `~/.dsh/AGENTS.md`、两层文件记忆系统与五大内置模块准则；新手引导卡支持高 DPI 缩放自适应紧凑排版与固定底部操作栏，同步自定义伙伴称呼并全面适配桌面、iPad 与手机。

详细版本记录见 [CHANGELOG.md](./CHANGELOG.md)。

## 前置 / 配套插件

`dsh-pod-ui` 单独安装即可完整使用主会话、记忆系统、回复风格、Todo / Ops / Surf / Radar 模块；如需邮件管家与公网密码登录保护，请一并安装以下两个配套插件：

| 插件 | 角色 | 一键安装命令 |
| --- | --- | --- |
| **`dsh-email`** | 邮件插件（**Inbox 邮件管家必需**） | `dsh plugin --profile <profile> add dsh-email` |
| **`dsh-auth-gate`** | 登录门插件（**公网访问密码保护推荐**） | `dsh plugin --profile <profile> add dsh-auth-gate@0.23.1` |

> 提示：搭配完整仓库 `deploy/dsh-auth-gate/` 的补丁可为 `dsh-auth-gate@0.23.1` 启用 Glow 中文登录页与公网域名免 `?token=` 直连；也可在仓库根目录运行一条命令全装：
> `bash deploy/install.sh --full`

## 安装

```bash
# 方式一：从 DSH 插件市场 / npm 一键安装（推荐，启动即自动配置记忆系统与回复风格）
dsh plugin --profile <profile> add dsh-pod-ui
# 按需补齐前置配套插件：
dsh plugin --profile <profile> add dsh-email
dsh plugin --profile <profile> add dsh-auth-gate@0.23.1

# 方式二：从完整仓库一键全装（自动装 UI + 记忆/风格 + dsh-email + dsh-auth-gate 含 Glow 免 token 补丁）
git clone https://github.com/doublesking/dsh-pods-ui.git
cd dsh-pods-ui && bash deploy/install.sh --full
```

## 配置（全部可选）

写在 profile `cordis.patch.yml` 的本插件行（`name: dsh-pod-ui`）的 `config` 下：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `workDir` | `$HOME/work` | 主会话、记忆库与模块根目录；必须是绝对路径 |
| `modules` | 内置五个模块 | 数组；元素可以是内置模块名（`"Inbox"`、`"Todo"`、`"Ops"`、`"Surf"`、`"Radar"`，可选 `"NAS"` / `"Cinema"`）或 `{ name, desc?, dir? }` |
| `externalBoards` | `false` | `true` 开启 Gemini 与 Muse 外援面板；也可写 `{ gemini, muse }` 分别控制 |
| `autoSeed` | `true` | 启动时自动幂等初始化记忆目录、回复风格与模块准则；设为 `false` 可关闭自动补齐 |
| `browserUrl` | `""` | 可选，`agent-browser` 实时画面面板的 HTTPS 访问域名（如 `https://surf.example.com`），也可在前端分屏齿轮菜单里临时配置 |
| `browserDashboardPort` | `4848` | 可选，本机 `agent-browser dashboard` 监听端口（供宿主桥接只读探测会话与转发安全导航/视口/中文输入） |

## 卸载

```bash
dsh plugin --profile <profile> remove dsh-pod-ui
```

卸载后官方界面原样恢复，你在 `~/work/memory/` 和 `~/work/.agent-log/` 中的记忆与账本数据全部保留。
