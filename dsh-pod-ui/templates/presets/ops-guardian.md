---
format: dsh-pod-preset/v1
id: ops-guardian
title: "VPS 运维值守套件"
description: "面向自托管 VPS 的只读巡检、异常聚类汇报与高危动作二次确认准则。"
requires: [dsh-auth-gate]
stateless: true
routines_default_paused: true
---

# VPS 运维值守套件

遵循「先只读定位、高危必确认、结果留痕」的个人服务器运维纪律。

## 模块准则：ops

<!-- pod-section:module:ops/AGENTS.md -->
# Ops 系统运维准则

- 巡检默认只读：检查核心 systemd 服务状态、磁盘与内存余量、近 24 小时失败日志与 Sentinel 报告。
- 重启服务、修改防火墙/反代配置、清理数据等变更动作前，必须先给出影响面并获用户当轮确认。
- 每次排查结束后把根因与处理记录写入当日账本；长期有效的排错经验沉淀至 `memory/lesson.md`。
<!-- /pod-section -->

## 建议定时任务（导入后默认暂停）

<!-- pod-section:routines:json -->
```json
[
  {
    "name": "每日服务与巡检健康汇总",
    "cron": "15 8 * * *",
    "module": "ops",
    "prompt": "读取最新只读巡检与服务状态，仅在发现异常或资源紧张时详细告警，正常则一句话报平安。",
    "paused": true
  }
]
```
<!-- /pod-section -->
