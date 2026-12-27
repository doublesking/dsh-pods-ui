# dsh-pod-ui

DSH Pods 的唯一入口界面：Pod 主会话 + 侧栏五大常驻模块、星铃实时任务陪伴、自动初始化转存文件记忆系统与回复风格、首次进入新手引导与前置插件状态检查，统一 Glow 磨砂玻璃风格。

## 3.1.0：真正开箱即用 · 新手引导 · 自动配置记忆与回复风格

![星铃位于会话顶部，浅色 Glow 主题](./assets/screenshots/xingling-main-light.png)

![深色 Glow 主题效果](./assets/screenshots/xingling-main-dark.png)

- **一键装完即用**：首次启动时宿主自动幂等初始化（仅补齐缺失文件、绝不覆盖已有配置）：
  - 全局回复风格与规则（`~/.dsh/AGENTS.md`）：轻快口语短句、第一句就是答案、分段气泡、动手先说一句、安全红线；
  - 两层转存文件记忆系统（`~/work/memory/INDEX.md`、`user.md`、`decision.md`、`project.md`、`lesson.md`、`reference.md`、`proactive-rules.md`）与每日账本/复盘目录（`~/work/.agent-log/`、`~/work/review/`、`~/work/.trash/`、`~/work/out/`）；
  - 五大内置模块（Inbox、Todo、Ops、Surf、Radar）准则与踩坑本骨架。
- **主会话 + 模块新手引导**：首次进入 Pod 主会话自动弹出星铃引导卡，实时展示记忆/回复风格与前置插件就绪状态，点「带我设置」自动绑定工作区、完成首次对话初始化并记录第一条每日账本。
- **星铃实时陪伴**：支持自动与工作、完善、学习、干饭、听音乐、睡觉 6 种空闲形态；真实任务自动优先并实时展示进度气泡，兼容深浅色（Glow / 经典）与 390px 移动端，无声音。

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
git clone https://github.com/doublesking/dsh-pods-debug.git
cd dsh-pods-debug && bash deploy/install.sh --full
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
