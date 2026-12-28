# dsh-pod-ui

DSH Pods 的唯一入口界面：Pod 主会话 + 侧栏五大常驻模块、星铃实时任务陪伴、自动初始化转存文件记忆系统与回复风格、首次进入新手引导与前置插件状态检查，统一 Glow 磨砂玻璃风格。

## 3.3.0：急停与子智能体护栏 · 待你拍板聚合 · 加密密文保险箱

![星铃位于会话顶部，浅色 Glow 主题](./assets/screenshots/xingling-main-light.png)

![深色 Glow 主题效果](./assets/screenshots/xingling-main-dark.png)

- **全局/按模块一键急停 + 子智能体运行时护栏**：一键暂停单个模块或整个 Pod（立即中止在跑的子智能体、停止新派发、完整保留记忆与会话，恢复即续），配套空转/重复报错熔断、分级拍板、外部不可信源降权与合并收割唤醒策略（同步至 `.pod-runtime-policy.json`）。
- **跨模块「待你拍板」直接合并进星玲状态气泡**：不新增独立侧栏块，直接把全部会话/子智能体的等待确认请求、Muse 审批中任务、密文待填申请单及全局急停状态合并显示在星玲下方现有状态提示与下拉菜单中，点击一键直达对应会话、密文卡或解除急停。
- **宿主密文保险箱与代理注入（`secret_http` + `lib/secret-exec.js`）**：密文经 AES-256-GCM 独立加密存宿主机（`0600`，工作区之外），由专用密文卡录入、永不进入对话与模型上下文；支持版本轮换、立即撤销、公网 HTTPS + `allowedHosts` 域名白名单与响应/stdout 回显自动擦除。
- **记忆演化工作台、Sentinel 零模型巡检、无状态预设包与外部 IM 桥接**：`INDEX.md` 预算进度条与一键归档、`0600` 写前脱敏编辑、`memory/.git` Diff 与一键回滚、只读健康巡检、单文件 Markdown 预设包（定时默认暂停）及飞书/企微/钉钉/Slack/Discord 桥接。
- **开箱自动初始化与星铃陪伴**：首次启动幂等生成 `~/.dsh/AGENTS.md`、两层文件记忆系统与五大内置模块准则，配套首屏新手引导与 6 种星铃实时状态。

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

## 卸载

```bash
dsh plugin --profile <profile> remove dsh-pod-ui
```

卸载后官方界面原样恢复，你在 `~/work/memory/` 和 `~/work/.agent-log/` 中的记忆与账本数据全部保留。
