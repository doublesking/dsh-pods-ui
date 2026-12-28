---
format: dsh-pod-preset/v1
id: tech-radar
title: "AI 与技术情报雷达"
description: "面向研发与独立开发者的每日技术热点追踪、信源去重与调研沉淀预设包。"
requires: []
stateless: true
routines_default_paused: true
---

# AI 与技术情报雷达

让 Radar 模块按固定节奏筛出高信噪比技术进展，避免把时间耗在刷信息流上。

## 模块准则：radar

<!-- pod-section:module:radar/AGENTS.md -->
# Radar 情报雷达准则

- 优先追踪一手发布、GitHub 热门工程项目、论文与模型/框架更新，过滤纯标题党营销文。
- 每条情报必须包含：核心变化（1-2 句）+ 为什么值得关注 + 原始链接。
- 同一事件连续多天只跟进增量变化，不重复推送旧闻。
<!-- /pod-section -->

## 建议定时任务（导入后默认暂停）

<!-- pod-section:routines:json -->
```json
[
  {
    "name": "工作日早间 AI 热点速览",
    "cron": "45 8 * * 1-5",
    "module": "radar",
    "prompt": "整理过去 24 小时最值得关注的 3-5 条 AI / 开源工程进展，按信噪比排序并附链接。",
    "paused": true
  }
]
```
<!-- /pod-section -->
