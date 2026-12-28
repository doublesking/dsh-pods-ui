# dsh-pod-ui

DSH Pods 的唯一入口界面：Pod 主会话 + 侧栏五大常驻模块、星铃实时任务陪伴、自动初始化转存文件记忆系统与回复风格、首次进入新手引导与前置插件状态检查，统一 Glow 磨砂玻璃风格。

## 3.2.0：记忆演化工作台 · 零 LLM 健康巡检 · 无状态预设包 · 外部 IM 桥接

![星铃位于会话顶部，浅色 Glow 主题](./assets/screenshots/xingling-main-light.png)

![深色 Glow 主题效果](./assets/screenshots/xingling-main-dark.png)

- **记忆演化工作台 + 写盘脱敏**：`memory/*.md` 支持在线编辑、自动密钥脱敏、`0600` 原子写盘、并发冲突保护、`INDEX.md` 加载预算进度条（200 行 / 24 KB + 一键归档至 `archive.md`），以及基于 `memory/.git` 的历史提交、彩色 Diff 与一键回滚（每日账本 `.agent-log/*` 仍保持纯只读）。
- **零 LLM 健康巡检 `Sentinel`**：纯代码只读扫描记忆疑似泄露（绝不回显明文）、预算超限、近期账本异常聚类与运维队列状态，支持在左下角「Pod 控制台」查看，也可通过独立 CLI（`node lib/sentinel-cli.js`）进程外巡检。
- **无状态场景预设包**：支持单文件 Markdown（`dsh-pod-preset/v1`）导入/导出（强制脱敏并抹去本机路径、绝不含个人记忆与日志；所有导入定时任务强制默认暂停），内置 3 套模板（全能个人助理 / AI 情报雷达 / VPS 运维值守）。
- **外部 IM 消息桥接**：原生支持飞书/Lark（含签名校验）、企业微信、钉钉（含签名）、Slack、Discord 与自定义 HTTPS Webhook；凭据 `0600` 隔离存储、带公网 HTTPS SSRF 防护与外发脱敏，支持一键推送巡检简报。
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
