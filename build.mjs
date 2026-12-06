import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const root = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(process.env.MAAPETIT_SOURCE_DIR || path.join(root, ".upstream"));
const output = path.join(root, "dist");
const siteOrigin = "https://maapetit.com";
const repo = "https://github.com/architect9331/MaaPetit";
const releasesUrl = `${repo}/releases`;
const assetPattern = /^MaaPetit-v.+-win-x86_64\.zip$/;

const escapeHtml = (value) =>
  String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, "assets"), { recursive: true });
await mkdir(path.join(output, "manual", "en"), { recursive: true });
await mkdir(path.join(output, "fonts"), { recursive: true });

// ---- Self-hosted fonts (unicode-range sliced woff2)
const fontSheets = [
  ["noto-serif-sc", "600.css"],
  ["cormorant-garamond", "latin-500.css"],
  ["cormorant-garamond", "latin-500-italic.css"],
];
let fontCss = "";
for (const [family, sheet] of fontSheets) {
  const directory = path.join(root, "node_modules", "@fontsource", family);
  const css = await readFile(path.join(directory, sheet), "utf8");
  for (const [, file] of css.matchAll(/url\(\.\/files\/([^)]+\.woff2)\)/g)) {
    await cp(path.join(directory, "files", file), path.join(output, "fonts", file));
  }
  fontCss += css
    .replace(/,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\('woff'\)/g, "")
    .replace(/url\(\.\/files\//g, "url(/fonts/");
  await cp(path.join(directory, "LICENSE"), path.join(output, "fonts", `LICENSE-${family}.txt`));
}
await writeFile(path.join(output, "fonts", "fonts.css"), fontCss);

// ---- Release snapshot
let snapshot = null;
let notesHtml = "";
try {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "MaaPetit-website" };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  const response = await fetch(`${repo.replace("github.com", "api.github.com/repos")}/releases?per_page=10`, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  const release = (await response.json()).find(
    (item) => !item.draft && item.assets.some((asset) => assetPattern.test(asset.name)),
  );
  if (release) {
    const asset = release.assets.find((item) => assetPattern.test(item.name));
    snapshot = {
      tag_name: release.tag_name,
      published_at: release.published_at,
      html_url: release.html_url,
      assets: [{ name: asset.name, size: asset.size, browser_download_url: asset.browser_download_url }],
    };
    const notesParser = new Marked();
    notesHtml = notesParser.parse((release.body || "").replace(/\s+@[\w-]+(?=\s|$)/gm, ""));
  }
} catch (error) {
  console.warn(`Release snapshot unavailable; keeping release-list link: ${error.message}`);
}
await writeFile(path.join(output, "release.json"), `${JSON.stringify(snapshot, null, 2)}\n`);

// ---- Content-hash cache buster for icon, CSS and JS
const hashFiles = [
  path.join(source, "resource", "icon.png"),
  path.join(root, "src", "styles.css"),
  path.join(root, "src", "app.js"),
];
const assetHasher = createHash("sha256");
for (const file of hashFiles) assetHasher.update(await readFile(file));
const assetVer = assetHasher.digest("hex").slice(0, 8);

// ---- Shared chrome
const icons = await readFile(path.join(root, "src", "icons.svg"), "utf8");
const header = (activePage = "") => `<a class="skip-link" href="#main">跳到正文</a>
<header class="site-header"><div class="site-header__inner">
  <a class="brand" href="/" aria-label="MaaPetit 首页"><img src="/assets/icon.png?v=${assetVer}" alt="" width="36" height="36"><span>MaaPetit</span></a>
  <nav class="site-nav" aria-label="主导航">
    <a class="site-nav__wide" href="/#fishing">钓鱼</a>
    <a class="site-nav__wide" href="/#features">功能</a>
    <a class="site-nav__wide" href="/#start">上手</a>
    <a href="/manual/"${activePage === "manual" ? ' aria-current="page"' : ""}>手册</a>
    <a class="site-nav__wide" href="/#community">社区</a>
    <a class="icon-link" href="/#community" aria-label="QQ 交流群 1131051992 / 1139251633" title="用户 QQ 群 1131051992 / 1139251633"><svg aria-hidden="true"><use href="#i-qq"></use></svg></a>
    <a class="icon-link" href="${repo}" target="_blank" rel="noopener noreferrer" aria-label="GitHub 仓库"><svg aria-hidden="true"><use href="#i-github"></use></svg></a>
    <button class="icon-link" type="button" data-theme-toggle aria-label="切换深色模式" aria-pressed="false"><svg aria-hidden="true"><use href="#i-moon"></use></svg></button>
    <a class="nav-download" href="/#download">下载</a>
  </nav>
</div></header>`;

const footer = `<footer class="site-footer"><div class="wave wave--top" aria-hidden="true"></div><div class="wrap site-footer__inner">
  <div class="site-footer__brand">
    <a class="site-footer__name" href="/"><img src="/assets/icon.png?v=${assetVer}" alt="" width="30" height="30"><span>MaaPetit</span></a>
    <p>星布谷地这么大，把琐事交给小助手。</p>
  </div>
  <nav aria-label="项目"><h2>项目</h2><a href="${repo}">源码</a><a href="${releasesUrl}">发行版</a><a href="${repo}/issues">问题反馈</a><a href="/manual/">中文手册</a><a href="/manual/en/">English Manual</a></nav>
  <nav aria-label="友情链接"><h2>友情链接</h2><a href="https://github.com/MaaXYZ/MaaFramework">MaaFramework</a><a href="https://github.com/MistEO/MXU">MXU</a><a href="https://maanikki.cn/">MaaNikki</a><a href="https://maaend.com/">MaaEnd</a><a href="https://mirrorchyan.com/zh/projects?rid=MaaPetit&amp;source=maapetit_website">Mirror酱</a></nav>
</div><p class="wrap site-footer__note">社区开源项目 · 代码采用 AGPL-3.0-only · 《星布谷地》（Petit Planet）相关游戏内容与商标归其权利方所有。</p></footer>`;

const head = (title, description, url, lang = "zh-CN") => `<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#f5fafe" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#101b24" media="(prefers-color-scheme: dark)">
<meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:image" content="${siteOrigin}/assets/icon.png?v=${assetVer}"><meta property="og:url" content="${siteOrigin}${url}">
<link rel="canonical" href="${siteOrigin}${url}"><link rel="icon" href="/assets/favicon.png?v=${assetVer}" type="image/png"><link rel="apple-touch-icon" href="/assets/icon.png?v=${assetVer}">
<script>(function(){try{var t=localStorage.getItem('maapetit-theme');if(t)document.documentElement.dataset.theme=t}catch(e){}document.documentElement.classList.add('js')})()</script>
<link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/styles.css?v=${assetVer}"><script src="/app.js?v=${assetVer}" defer></script>`;

const shell = (title, description, url, body, activePage = "", lang = "zh-CN") =>
  `<!doctype html><html lang="${lang}"><head>${head(title, description, url, lang)}</head><body>${icons}${header(activePage)}${body}${footer}</body></html>`;

// ---- Homepage
const sizeMb = snapshot ? Math.round(snapshot.assets[0].size / 1024 / 1024) : 0;
const dateText = snapshot
  ? new Date(snapshot.published_at).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })
  : "";
const homeBody = (await readFile(path.join(root, "src", "home.html"), "utf8"))
  .replaceAll("{{ASSET_VER}}", assetVer)
  .replaceAll("{{DOWNLOAD_URL}}", escapeHtml(snapshot?.assets[0].browser_download_url || releasesUrl))
  .replaceAll("{{VERSION}}", escapeHtml(snapshot?.tag_name || "最新版本"))
  .replaceAll("{{SIZE}}", snapshot ? `${sizeMb} MB` : "")
  .replaceAll("{{DATE}}", escapeHtml(dateText))
  .replaceAll("{{RELEASE_URL}}", escapeHtml(snapshot?.html_url || releasesUrl))
  .replaceAll("{{RELEASE_NOTES}}", notesHtml || `<p>查看 <a href="${releasesUrl}">GitHub 发行版</a> 了解最新改动。</p>`);

await writeFile(
  path.join(output, "index.html"),
  shell(
    "MaaPetit · 星布谷地小助手",
    "星布谷地这么大，琐事交给小助手。MaaPetit 是开源的《星布谷地》（Petit Planet）小助手，涵盖日常领奖、3D 自动寻路、三场景自动钓鱼、11 项常驻辅助与三大规划工作台。",
    "/",
    homeBody,
  ),
);

// ---- Build manual helper (CN + EN)
async function buildManual({ file, outPath, url, title, description, lang, searchPlaceholder, emptyText }) {
  const toc = [];
  const usedIds = new Map();
  const parser = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const content = this.parser.parseInline(tokens);
        const base = content
          .replace(/<[^>]*>/g, "")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_\-\s]/gu, "")
          .replace(/\s/g, "-");
        const count = usedIds.get(base) || 0;
        usedIds.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        if (depth === 2 || depth === 3) toc.push({ id, content, depth });
        return `<h${depth} id="${escapeHtml(id)}">${content}</h${depth}>\n`;
      },
      link({ href, title: linkTitle, tokens }) {
        if (href === "../README.md" || href === "../README.en.md") href = "/";
        else if (href === "manual.en.md") href = "/manual/en/";
        else if (href === "manual.md") href = "/manual/";
        else if (href && !/^(?:https?:|mailto:|#|\/)/.test(href))
          href = `${repo}/blob/main/${path.posix.normalize(`docs/${href}`)}`;
        return `<a href="${escapeHtml(href || "")}"${linkTitle ? ` title="${escapeHtml(linkTitle)}"` : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href, title: imgTitle, text }) {
        if (href?.startsWith("images/")) href = `/assets/${href.slice(7)}`;
        return `<img src="${escapeHtml(href || "")}" alt="${escapeHtml(text)}" loading="lazy"${imgTitle ? ` title="${escapeHtml(imgTitle)}"` : ""}>`;
      },
      table(token) {
        return `<div class="table-scroll">${parser.Renderer.prototype.table.call(this, token)}</div>`;
      },
    },
  });

  const raw = (await readFile(path.join(source, "docs", file), "utf8"))
    .replace(/^\[(?:返回首页|Back to Home)\].*\r?\n/m, "")
    .replace(/^## (?:目录|Contents)\r?\n[\s\S]*?(?=^## )/m, "");
  const html = parser.parse(raw);
  const tocHtml = toc
    .map((item) => `<a class="toc-${item.depth}" href="#${escapeHtml(item.id)}">${item.content}</a>`)
    .join("");

  const langSwitch = `<div class="manual__lang" aria-label="Language">
    <a href="/manual/"${lang === "zh-CN" ? ' aria-current="page"' : ""}>简体中文</a>
    <a href="/manual/en/"${lang === "en" ? ' aria-current="page"' : ""}>English</a>
  </div>`;

  await writeFile(
    outPath,
    shell(
      title,
      description,
      url,
      `<div class="manual-sky" aria-hidden="true"></div><main id="main" class="manual wrap">
        <aside class="manual__side"><div class="manual__side-inner">
          ${langSwitch}
          <label class="manual__search"><svg aria-hidden="true"><use href="#i-search"></use></svg><input type="search" placeholder="${escapeHtml(searchPlaceholder)}" aria-label="${escapeHtml(searchPlaceholder)}" data-manual-search></label>
          <nav aria-label="手册目录" data-manual-toc>${tocHtml}</nav>
          <p class="manual__empty" data-manual-empty hidden>${escapeHtml(emptyText)}</p>
        </div></aside>
        <article class="manual__content prose">${html}</article>
      </main>`,
      "manual",
      lang,
    ),
  );
  return toc.length;
}

const zhHeadings = await buildManual({
  file: "manual.md",
  outPath: path.join(output, "manual", "index.html"),
  url: "/manual/",
  title: "用户手册 · MaaPetit",
  description: "MaaPetit 使用说明：快速开始、日常领奖、自动钓鱼、常驻辅助、三大规划工作台与常见问题。",
  lang: "zh-CN",
  searchPlaceholder: "搜索手册",
  emptyText: "没有找到相关章节，换个词试试。",
});

const enHeadings = await buildManual({
  file: "manual.en.md",
  outPath: path.join(output, "manual", "en", "index.html"),
  url: "/manual/en/",
  title: "User Manual · MaaPetit",
  description: "MaaPetit user guide: Quick Start, Daily Claims, Auto-Fishing, Resident Assist, Built-in Workbenches, and FAQ.",
  lang: "en",
  searchPlaceholder: "Search manual",
  emptyText: "No matching section found.",
});

await writeFile(
  path.join(output, "404.html"),
  shell(
    "页面未找到 · MaaPetit",
    "返回 MaaPetit 首页。",
    "/",
    `<main id="main" class="not-found wrap"><svg class="not-found__icon" aria-hidden="true"><use href="#i-planet"></use></svg><h1>这颗星球迷路了</h1><p>没有找到这个页面，先回星布谷地首页看看吧。</p><a class="btn btn--gold" href="/">回到首页</a></main>`,
  ),
);

// ---- Static assets
await cp(path.join(root, "src", "styles.css"), path.join(output, "styles.css"));
await cp(path.join(root, "src", "app.js"), path.join(output, "app.js"));
for (const file of await readdir(path.join(source, "docs", "images"))) {
  if (file.toLowerCase() === "icon.png") continue;
  if (/\.(png|webp|jpg|svg)$/i.test(file))
    await cp(path.join(source, "docs", "images", file), path.join(output, "assets", file));
}
await cp(path.join(source, "resource", "icon.png"), path.join(output, "assets", "icon.png"));
await cp(path.join(source, "client", "public", "favicon.png"), path.join(output, "assets", "favicon.png")).catch(() =>
  cp(path.join(source, "resource", "icon.png"), path.join(output, "assets", "favicon.png")),
);
await writeFile(path.join(output, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${siteOrigin}/sitemap.xml\n`);
await writeFile(
  path.join(output, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${siteOrigin}/</loc></url><url><loc>${siteOrigin}/manual/</loc></url><url><loc>${siteOrigin}/manual/en/</loc></url></urlset>\n`,
);
// ---- Cloudflare Workers Static Assets Build Output Specification (.cloudflare/output/v0)
const cfOutputRoot = path.join(root, ".cloudflare", "output", "v0");
const cfDefaultWorker = path.join(cfOutputRoot, "workers", "default");
await rm(path.join(root, ".cloudflare", "output"), { recursive: true, force: true });
await mkdir(cfDefaultWorker, { recursive: true });
await writeFile(
  path.join(cfOutputRoot, "config.json"),
  JSON.stringify({ buildContext: { isPreview: false } }, null, 2) + "\n",
);
await writeFile(
  path.join(cfDefaultWorker, "worker.config.json"),
  JSON.stringify(
    {
      name: "maapetit-website",
      compatibilityDate: "2026-10-31",
      workersDev: true,
      domains: ["maapetit.com", "www.maapetit.com"],
      assets: {
        htmlHandling: "auto-trailing-slash",
        notFoundHandling: "404-page",
      },
    },
    null,
    2,
  ) + "\n",
);
await cp(output, path.join(cfDefaultWorker, "assets"), { recursive: true });

console.log(`Built homepage, zh manual (${zhHeadings} headings), en manual (${enHeadings} headings) → ${path.relative(root, output)}`);
console.log(`Download: ${snapshot?.tag_name || "GitHub release list"}`);
