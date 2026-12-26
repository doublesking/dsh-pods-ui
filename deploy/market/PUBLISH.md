# 发布 `dsh-pod-ui` 到 DSH 插件市场

`dsh-pod-ui` 已按 DeepSeek Harness（`dsh` `0.2.2+`）官方插件市场规范（`@deepseek-ai/dsh-plugin-market-index`、`@deepseek-ai/dsh-plugin-detail`、`@deepseek-ai/dsh-app-boot`）整理完毕，支持 **npm 发布** 与 **Git 仓库直连** 两种市场源。

## 发布前预检

```bash
cd dsh-pod-ui
npm run build
npm run check
npm test
npm pack --dry-run
cd ..
node --test test/plugins.test.mjs test/market-readiness.test.mjs
```

## 方式一：发布到 npm（推荐）

```bash
cd dsh-pod-ui
npm login
npm publish --access public
```

发布后，将 [market-index-entry.example.json](./market-index-entry.example.json) 中的 `plugins[0]` 条目提交到目标 DSH 插件市场索引仓库（将 `publishTimestamp` 更新为发布时的 Unix 秒时间戳即可）。

## 方式二：Git 仓库源（免 npm 发布）

推送 `main` 分支后，获取当前完整 40 位小写 commit SHA（`git rev-parse HEAD`），将索引条目的 `source` 改为：

```json
"source": {
  "type": "git",
  "url": "https://github.com/doublesking/dsh-pods-debug",
  "commit": "<40位小写提交哈希>",
  "path": "dsh-pod-ui"
}
```

DSH 市场会自动生成 `dsh plugin add "git+https://github.com/doublesking/dsh-pods-debug.git#<commit>&path:/dsh-pod-ui"` 并从包内 `locale/*.json` 与 `assets/screenshots/*.png` 渲染中英文详情页和截图。
