# MaaPetit 官网

官网地址：[https://maapetit.com](https://maapetit.com)，静态页面托管于 Cloudflare Workers Static Assets（`maapetit-website`），DNS 由 Cloudflare 管理。软件源码与文档维护在 [MaaPetit](https://github.com/architect9331/MaaPetit)。

## 本地构建与预览

```powershell
npm install
$env:MAAPETIT_SOURCE_DIR = 'F:/MaaPetit'
npm run build
python -m http.server 4173 --directory dist
```

## 部署到 Cloudflare

```powershell
$env:MAAPETIT_SOURCE_DIR = 'F:/MaaPetit'
npm run deploy
```

构建输出位于 `dist/`（同时生成 `.cloudflare/output/v0/` 供 `cf deploy --prebuilt` 直接上传），自动从软件仓库读取中英文用户手册（`docs/manual.md`、`docs/manual.en.md`）、实机截图（`docs/images/`）和图标（`resource/icon.png`），并在构建时抓取最新 GitHub Release 快照作为无 JS 兜底下载链接。
