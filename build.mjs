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
const mirrorUrl = "https://mirrorchyan.com/zh/projects?rid=MaaPetit&amp;source=maapetit_website";
const assetPattern = /^MaaPetit-v.+-win-x86_64\.zip$/;
const validAccents = "quece|petit|starlight|sakura|terracotta|violet|twilight|crimson";

const escapeHtml = (value) =>
  String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// 先解码 HTML 实体再按 GitHub 锚点规则生成 slug，避免 `&amp;` 残留在英文标题锚点中导致页内死链
const decodeHtmlEntities = (value) =>
  String(value)
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(
      /&(amp|lt|gt|quot|apos|nbsp);/g,
      (match, key) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[key] || match,
    );

// 仅允许安全 URL 协议，拦截 javascript: / data: 等潜在构建期 XSS 链接
const isSafeHref = (href) => /^(?:https?:|mailto:|#|\/)/i.test(String(href || "").trim());

const ALERT_LABELS = {
  "zh-CN": { note: "注意", tip: "提示", important: "重要", warning: "警告", caution: "警示" },
  en: { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" },
};

// 在 Marked 的 blockquote AST 渲染阶段解析 GFM Callout，确保嵌套引用闭合平衡且支持 h[1-6]/hr
function renderBlockquote(bodyHtml, lang = "zh-CN") {
  const match = bodyHtml.match(
    /^\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<\/p>\s*|(?:<br\s*\/?>|\r?\n|[ \t]+))([\s\S]*)$/i,
  );
  if (!match) return `<blockquote>\n${bodyHtml}</blockquote>\n`;
  const type = match[1].toLowerCase();
  const labels = ALERT_LABELS[lang === "en" ? "en" : "zh-CN"];
  const label = labels[type] || match[1];
  const trimmed = match[2].trim();
  const body = trimmed
    ? /^<(?:p|ul|ol|div|pre|table|blockquote|h[1-6]|hr)\b/i.test(trimmed)
      ? trimmed
      : `<p>${trimmed}`
    : "";
  return `<div class="callout callout--${type}" role="note"><p class="callout__title"><svg aria-hidden="true"><use href="#i-callout-${type}"></use></svg><span>${escapeHtml(label)}</span></p><div class="callout__body">${body}</div></div>\n`;
}

const RELEASE_TAGS = [
  ["🚀", "improved"],
  ["✨", "added"],
  ["🐛", "fixed"],
  ["🔧", "changed"],
  ["⚡", "perf"],
  ["📦", "build"],
  ["📝", "docs"],
  ["🎨", "design"],
  ["🔒", "security"],
  ["⚠", "notice"],
];

// 将 Release Notes 标题开头的系统 Emoji 替换为等宽小写分类徽标，无 Emoji 标题保持兼容
function transformReleaseHeadings(html) {
  return html.replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (full, level, inner) => {
    const trimmed = inner.trim();
    for (const [emoji, tag] of RELEASE_TAGS) {
      if (!trimmed.startsWith(emoji)) continue;
      const text = trimmed.slice(emoji.length).replace(/^\uFE0F?\s*/, "");
      return `<h${level} class="rn-heading"><span class="rn-tag">${tag}</span><span>${text}</span></h${level}>`;
    }
    return full;
  });
}

// 转义 Release Notes 原始 HTML 防构建期 XSS，外链补齐 noopener/noreferrer
function renderReleaseNotes(markdown) {
  const cleaned = String(markdown || "").replace(/\s+@[\w-]+(?=\s|$)/gm, "").trim();
  if (!cleaned) return "";
  const parser = new Marked({
    renderer: {
      html({ text }) {
        return escapeHtml(text);
      },
      blockquote({ tokens }) {
        return renderBlockquote(this.parser.parse(tokens), "zh-CN");
      },
      link({ href, title: linkTitle, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (!isSafeHref(href)) return label;
        const extAttr = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(href)}"${linkTitle ? ` title="${escapeHtml(linkTitle)}"` : ""}${extAttr}>${label}</a>`;
      },
    },
  });
  return transformReleaseHeadings(parser.parse(cleaned));
}

// 清理输出前预读既有 release.json，避免离线或 GitHub API 限流时丢失上次快照与更新正文
const readJsonSafe = async (filePath) => {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
};
const cachedSnapshot = await readJsonSafe(path.join(output, "release.json"));
const upstreamMeta = await readJsonSafe(path.join(root, "upstream.json"));

await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, "assets"), { recursive: true });
await mkdir(path.join(output, "manual", "en"), { recursive: true });

// ---- Self-hosted ultra-light Saira Condensed (only latin-300 & latin-400 woff2)
let hasWordmarkFont = false;
try {
  const sairaDir = path.join(root, "node_modules", "@fontsource", "saira-condensed");
  let fontCss = "";
  await mkdir(path.join(output, "fonts"), { recursive: true });
  for (const sheet of ["latin-300.css", "latin-400.css"]) {
    const css = await readFile(path.join(sairaDir, sheet), "utf8");
    for (const [, file] of css.matchAll(/url\(\.\/files\/([^)]+\.woff2)\)/g)) {
      await cp(path.join(sairaDir, "files", file), path.join(output, "fonts", file));
    }
    fontCss += css
      .replace(/,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\('woff'\)/g, "")
      .replace(/url\(\.\/files\//g, "url(/fonts/");
  }
  await cp(path.join(sairaDir, "LICENSE"), path.join(output, "fonts", "LICENSE-saira-condensed.txt"));
  await writeFile(path.join(output, "fonts", "fonts.css"), fontCss);
  hasWordmarkFont = true;
} catch {
  await rm(path.join(output, "fonts"), { recursive: true, force: true });
}

// ---- Release snapshot (live GitHub API -> cached release.json -> upstream.json)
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
      body: release.body || "",
      assets: [{ name: asset.name, size: asset.size, browser_download_url: asset.browser_download_url }],
    };
    notesHtml = renderReleaseNotes(snapshot.body);
  }
} catch (error) {
  console.warn(`Release snapshot unavailable; trying local fallback: ${error.message}`);
  if (cachedSnapshot?.tag_name && cachedSnapshot?.assets?.[0]?.browser_download_url) {
    snapshot = cachedSnapshot;
    notesHtml = renderReleaseNotes(cachedSnapshot.body || "");
  } else if (upstreamMeta?.release) {
    snapshot = {
      tag_name: upstreamMeta.release,
      published_at: "",
      html_url: `${releasesUrl}/tag/${encodeURIComponent(upstreamMeta.release)}`,
      body: "",
      assets: [],
    };
  }
}
await writeFile(path.join(output, "release.json"), `${JSON.stringify(snapshot || {}, null, 2)}\n`);

// ---- Content-hash cache buster
const hashFiles = [
  path.join(source, "resource", "icon.png"),
  path.join(root, "src", "icons.svg"),
  path.join(root, "src", "styles.css"),
  path.join(root, "src", "app.js"),
];
const assetHasher = createHash("sha256");
for (const file of hashFiles) assetHasher.update(await readFile(file));
const assetVer = assetHasher.digest("hex").slice(0, 8);

// ---- Shared bilingual chrome
const COPY = {
  "zh-CN": {
    skip: "跳到正文",
    homeLabel: "MaaPetit 首页",
    navLabel: "主导航",
    drawerLabel: "移动端导航菜单",
    fishing: "钓鱼",
    workbenches: "工作台",
    assist: "辅助",
    start: "上手",
    news: "更新",
    manual: "手册",
    manualHref: "/manual/",
    community: "社区",
    githubLabel: "GitHub 仓库",
    themeLabel: "切换浅色模式",
    themeRow: "外观主题",
    themeDefault: "深色",
    menuOpen: "打开导航菜单",
    menuClose: "关闭导航菜单",
    download: "下载",
    downloadFull: "下载 Windows 版",
    tagline: "基于 MaaFramework 的《星布谷地》开源纯视觉 PC 端小助手。",
    projectTitle: "项目",
    source: "源码",
    releases: "发行版",
    issues: "问题反馈",
    zhManual: "中文手册",
    enManual: "English Manual",
    linksTitle: "友情链接",
    mirror: "Mirror酱",
    footerNote: "开源社区项目 · AGPL-3.0-only · 《星布谷地》（Petit Planet）相关游戏内容与商标归其权利方所有。",
    backTop: "返回顶部",
    tocLabel: "手册目录",
    tocFab: "目录",
    tocClose: "关闭目录",
    clearSearch: "清空搜索",
    copyAnchor: "复制章节链接",
    lbTitle: "实机截图",
    lbPrev: "上一张",
    lbNext: "下一张",
    lbClose: "关闭预览",
    lbSoft: "护眼柔光",
    lbSoftLabel: "切换深色模式亮图护眼柔光",
  },
  en: {
    skip: "Skip to content",
    homeLabel: "MaaPetit Home",
    navLabel: "Main navigation",
    drawerLabel: "Mobile navigation",
    fishing: "Fishing",
    workbenches: "Workbenches",
    assist: "Assist",
    start: "Start",
    news: "Changelog",
    manual: "Manual",
    manualHref: "/manual/en/",
    community: "Community",
    githubLabel: "GitHub Repository",
    themeLabel: "Switch to light mode",
    themeRow: "Appearance",
    themeDefault: "Dark",
    menuOpen: "Open navigation menu",
    menuClose: "Close navigation menu",
    download: "Download",
    downloadFull: "Download for Windows",
    tagline: "Open-source vision-based PC assistant for Petit Planet, powered by MaaFramework.",
    projectTitle: "Project",
    source: "Source Code",
    releases: "Releases",
    issues: "Report Issue",
    zhManual: "Chinese Manual",
    enManual: "English Manual",
    linksTitle: "Links",
    mirror: "MirrorChyan",
    footerNote: "Open-source community project · AGPL-3.0-only · Petit Planet assets and trademarks belong to their respective owners.",
    backTop: "Back to top",
    tocLabel: "On this page",
    tocFab: "Contents",
    tocClose: "Close contents",
    clearSearch: "Clear search",
    copyAnchor: "Copy section link",
    lbTitle: "Screenshot",
    lbPrev: "Previous image",
    lbNext: "Next image",
    lbClose: "Close preview",
    lbSoft: "Eye-care",
    lbSoftLabel: "Toggle dark mode eye-care filter",
  },
};

const getCopy = (lang) => COPY[lang === "en" ? "en" : "zh-CN"];
const icons = await readFile(path.join(root, "src", "icons.svg"), "utf8");

const ambientLayer = (isHome) => `<div class="ambient-bg${isHome ? "" : " ambient-bg--doc"}" aria-hidden="true">
  <span class="orb orb--1"></span><span class="orb orb--2"></span><span class="orb orb--3"></span><span class="orb orb--4"></span>
</div>${isHome ? '<canvas class="starfield" data-starfield aria-hidden="true"></canvas>' : ""}`;

const header = (activePage = "", lang = "zh-CN") => {
  const c = getCopy(lang);
  const isHome = activePage === "home";
  const manualCur = activePage === "manual" ? ' aria-current="page"' : "";
  const navLinks = `<a href="/#fishing" data-nav-anchor="fishing">${c.fishing}</a>
      <a href="/#workbenches" data-nav-anchor="workbenches">${c.workbenches}</a>
      <a href="/#assist" data-nav-anchor="assist">${c.assist}</a>
      <a href="/#start" data-nav-anchor="start">${c.start}</a>
      <a href="/#news" data-nav-anchor="news">${c.news}</a>
      <a href="${c.manualHref}"${manualCur}>${c.manual}</a>
      <a href="/#community" data-nav-anchor="community">${c.community}</a>`;

  const topChrome = isHome
    ? `<header class="site-header site-header--home" data-site-header>
  <div class="site-header__inner">
    <a class="brand" href="/" aria-label="${c.homeLabel}"><img src="/assets/icon.png?v=${assetVer}" alt="" width="28" height="28"><span>MaaPetit</span></a>
    <nav class="float-nav" aria-label="${c.navLabel}" data-float-nav>
      ${navLinks}
      <a class="float-nav__dl" href="/#download">${c.download}</a>
    </nav>
    <div class="site-header__actions">
      <div class="lang-pill" aria-label="手册语言">
        <a href="/manual/">中文</a><span aria-hidden="true"></span><a href="/manual/en/">EN</a>
      </div>
      <button class="glass-circle" type="button" data-theme-toggle aria-label="${c.themeLabel}" aria-pressed="true"><svg aria-hidden="true"><use href="#i-sun"></use></svg></button>
      <a class="mobile-dl" href="/#download">${c.download}</a>
      <button class="glass-circle nav-burger" type="button" data-drawer-open aria-label="${c.menuOpen}" aria-expanded="false" aria-controls="mobile-drawer"><span class="burger-lines" aria-hidden="true"><i></i><i></i></span></button>
    </div>
  </div>
</header>`
    : `<header class="site-header site-header--doc" data-site-header>
  <div class="site-header__inner">
    <a class="brand" href="/" aria-label="${c.homeLabel}"><img src="/assets/icon.png?v=${assetVer}" alt="" width="26" height="26"><span>MaaPetit</span></a>
    <nav class="doc-nav" aria-label="${c.navLabel}">${navLinks}</nav>
    <div class="site-header__actions">
      <a class="glass-circle doc-nav__gh" href="${repo}" target="_blank" rel="noopener noreferrer" aria-label="${c.githubLabel}"><svg aria-hidden="true"><use href="#i-github"></use></svg></a>
      <button class="glass-circle" type="button" data-theme-toggle aria-label="${c.themeLabel}" aria-pressed="true"><svg aria-hidden="true"><use href="#i-sun"></use></svg></button>
      <a class="doc-dl" href="/#download">${c.download}</a>
      <button class="glass-circle nav-burger" type="button" data-drawer-open aria-label="${c.menuOpen}" aria-expanded="false" aria-controls="mobile-drawer"><span class="burger-lines" aria-hidden="true"><i></i><i></i></span></button>
    </div>
  </div>
</header>`;

  return `<a class="skip-link" href="#main">${c.skip}</a>
${topChrome}
<div class="overlay-backdrop" data-drawer-backdrop hidden></div>
<aside class="drawer" id="mobile-drawer" role="dialog" aria-modal="true" aria-label="${c.drawerLabel}" data-drawer hidden>
  <div class="drawer__head">
    <a class="brand" href="/"><img src="/assets/icon.png?v=${assetVer}" alt="" width="24" height="24"><span>MaaPetit</span></a>
    <button class="glass-circle" type="button" data-drawer-close aria-label="${c.menuClose}"><svg aria-hidden="true"><use href="#i-close"></use></svg></button>
  </div>
  <nav class="drawer__nav" aria-label="${c.drawerLabel}">
    <a href="/#fishing" data-drawer-link>${c.fishing}</a>
    <a href="/#workbenches" data-drawer-link>${c.workbenches}</a>
    <a href="/#assist" data-drawer-link>${c.assist}</a>
    <a href="/#start" data-drawer-link>${c.start}</a>
    <a href="/#news" data-drawer-link>${c.news}</a>
    <a href="/#community" data-drawer-link>${c.community}</a>
  </nav>
  <div class="drawer__foot">
    <div class="drawer__seg">
      <a href="/manual/"${lang === "zh-CN" && activePage === "manual" ? ' aria-current="page"' : ""}>${c.zhManual}</a>
      <a href="/manual/en/"${lang === "en" && activePage === "manual" ? ' aria-current="page"' : ""}>${c.enManual}</a>
    </div>
    <button class="drawer__row" type="button" data-theme-toggle aria-pressed="true">
      <span>${c.themeRow}</span>
      <span class="drawer__row-val"><svg aria-hidden="true"><use href="#i-sun"></use></svg><span data-theme-text>${c.themeDefault}</span></span>
    </button>
    <div class="drawer__duo">
      <a href="/#community" data-drawer-link><svg aria-hidden="true"><use href="#i-qq"></use></svg><span>QQ</span></a>
      <a href="${repo}" target="_blank" rel="noopener noreferrer"><svg aria-hidden="true"><use href="#i-github"></use></svg><span>GitHub</span></a>
    </div>
    <a class="btn-solid drawer__cta" href="/#download" data-drawer-link><svg aria-hidden="true"><use href="#i-download"></use></svg><span>${c.downloadFull}</span></a>
  </div>
</aside>`;
};

const footer = (lang = "zh-CN") => {
  const c = getCopy(lang);
  return `<footer class="site-footer">
  <div class="wrap site-footer__grid">
    <div class="site-footer__brand">
      <a class="brand" href="/"><img src="/assets/icon.png?v=${assetVer}" alt="" width="24" height="24"><span>MaaPetit</span></a>
      <p>${c.tagline}</p>
    </div>
    <nav aria-label="${c.projectTitle}"><h2>${c.projectTitle}</h2><a href="${repo}" target="_blank" rel="noopener noreferrer">${c.source}</a><a href="${releasesUrl}" target="_blank" rel="noopener noreferrer">${c.releases}</a><a href="${repo}/issues" target="_blank" rel="noopener noreferrer">${c.issues}</a><a href="/manual/">${c.zhManual}</a><a href="/manual/en/">${c.enManual}</a></nav>
    <nav aria-label="${c.linksTitle}"><h2>${c.linksTitle}</h2><a href="https://github.com/MaaXYZ/MaaFramework" target="_blank" rel="noopener noreferrer">MaaFramework</a><a href="https://github.com/MistEO/MXU" target="_blank" rel="noopener noreferrer">MXU</a><a href="https://maanikki.cn/" target="_blank" rel="noopener noreferrer">MaaNikki</a><a href="https://maaend.com/" target="_blank" rel="noopener noreferrer">MaaEnd</a><a href="${mirrorUrl}" target="_blank" rel="noopener noreferrer">${c.mirror}</a></nav>
  </div>
  <div class="wrap site-footer__bottom"><p>${c.footerNote}</p></div>
</footer>`;
};

const overlays = (lang = "zh-CN", includeBackTop = false) => {
  const c = getCopy(lang);
  // 半径 20.1 留出 0.275px 抗锯齿余量，避免圆形描边在 42×42 viewBox 边缘被裁切（2π×20.1 ≈ 126.29）
  const backTop = includeBackTop
    ? `<button class="back-top" type="button" data-back-top aria-label="${c.backTop}" title="${c.backTop}" hidden><svg class="back-top__progress" viewBox="0 0 42 42" aria-hidden="true"><circle class="back-top__track" cx="21" cy="21" r="20.1"></circle><circle class="back-top__ring" cx="21" cy="21" r="20.1" stroke-dasharray="126.29" stroke-dashoffset="126.29" data-back-top-ring></circle></svg><svg class="back-top__icon" aria-hidden="true"><use href="#i-to-top"></use></svg></button>`
    : "";
  return `${backTop}
<div class="toast" role="status" aria-live="polite" aria-atomic="true" data-toast></div>
<div class="lightbox" role="dialog" aria-modal="true" aria-labelledby="lb-title" data-lightbox hidden>
  <div class="lightbox__bar">
    <div class="lightbox__meta">
      <strong id="lb-title" data-lb-title>${c.lbTitle}</strong>
      <span class="lightbox__count mono" data-lb-count></span>
    </div>
    <div class="lightbox__actions">
      <button class="util-btn util-btn--dark" type="button" data-raw-toggle data-lb-soft-btn aria-label="${c.lbSoftLabel}" aria-pressed="true" hidden><svg aria-hidden="true"><use href="#i-eye-soft"></use></svg><span data-raw-label>${c.lbSoft}</span></button>
      <button class="lb-btn" type="button" data-lb-close aria-label="${c.lbClose}"><svg aria-hidden="true"><use href="#i-close"></use></svg></button>
    </div>
  </div>
  <div class="lightbox__stage" data-lb-stage>
    <button class="lb-btn lightbox__nav lightbox__nav--prev" type="button" data-lb-prev aria-label="${c.lbPrev}"><svg aria-hidden="true"><use href="#i-chev-left"></use></svg></button>
    <figure class="lightbox__figure">
      <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="" data-lb-img>
      <figcaption class="lightbox__caption" data-lb-caption></figcaption>
    </figure>
    <button class="lb-btn lightbox__nav lightbox__nav--next" type="button" data-lb-next aria-label="${c.lbNext}"><svg aria-hidden="true"><use href="#i-chev-right"></use></svg></button>
  </div>
</div>`;
};

// 默认深色主题（仅当用户显式保存 light/dark 时覆盖），严格白名单校验防脏数据污染
const antiFlash = `(function(){try{var d=document.documentElement,t=localStorage.getItem('maapetit-theme');if(t==='light'||t==='dark')d.dataset.theme=t;var a=localStorage.getItem('maapetit-accent');if(a&&/^(${validAccents})$/.test(a))d.dataset.accent=a;if(localStorage.getItem('maapetit-raw-shots')==='true')d.dataset.rawShots='true'}catch(e){}document.documentElement.classList.add('js')})()`;

const fontLinks = hasWordmarkFont
  ? `<link rel="preload" href="/fonts/saira-condensed-latin-300-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/fonts/fonts.css">`
  : "";

const shell = (title, description, url, body, activePage = "", lang = "zh-CN") => `<!doctype html>
<html lang="${lang}" data-theme="dark" data-accent="quece">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#0b0c10">
<meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${siteOrigin}/assets/icon.png?v=${assetVer}"><meta property="og:url" content="${siteOrigin}${url}">
<link rel="canonical" href="${siteOrigin}${url}"><link rel="icon" href="/assets/favicon.png?v=${assetVer}" type="image/png"><link rel="apple-touch-icon" href="/assets/icon.png?v=${assetVer}">
<script>${antiFlash}</script>
${fontLinks}<link rel="stylesheet" href="/styles.css?v=${assetVer}"><script src="/app.js?v=${assetVer}" defer></script>
</head>
<body class="${activePage === "home" ? "page-home" : "page-doc"}">${icons}${ambientLayer(activePage === "home")}${header(activePage, lang)}${body}${footer(lang)}${overlays(lang, activePage === "home" || activePage === "manual")}</body>
</html>`;

// ---- Homepage
const primaryAsset = snapshot?.assets?.[0] || null;
const sizeText = primaryAsset?.size ? `${Math.round(primaryAsset.size / 1024 / 1024)} MB` : "";
const dateText = snapshot?.published_at
  ? new Date(snapshot.published_at).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })
  : "";
const dlSub = [snapshot?.tag_name || "最新版本", sizeText].filter(Boolean).join(" · ");

const homeBody = (await readFile(path.join(root, "src", "home.html"), "utf8"))
  .replaceAll("{{ASSET_VER}}", assetVer)
  .replaceAll("{{DOWNLOAD_URL}}", escapeHtml(primaryAsset?.browser_download_url || releasesUrl))
  .replaceAll("{{VERSION}}", escapeHtml(snapshot?.tag_name || "最新版本"))
  .replaceAll("{{RELEASE_SIZE}}", escapeHtml(sizeText))
  .replaceAll("{{RELEASE_DATE}}", escapeHtml(dateText))
  .replaceAll("{{DL_SUB}}", escapeHtml(dlSub))
  .replaceAll("{{RELEASE_URL}}", escapeHtml(snapshot?.html_url || releasesUrl))
  .replaceAll(
    "{{RELEASE_NOTES}}",
    notesHtml || `<p>查看 <a href="${releasesUrl}" target="_blank" rel="noopener noreferrer">GitHub 发行版</a> 了解最新改动。</p>`,
  );

await writeFile(
  path.join(output, "index.html"),
  shell(
    "MaaPetit — 《星布谷地》小助手",
    "《星布谷地》开源纯视觉 PC 端小助手：自动日常、三场景钓鱼、11 项常驻探索，内置农作物、花朵杂交与 165 道料理离线规划工作台。",
    "/",
    homeBody,
    "home",
    "zh-CN",
  ),
);

// ---- Build manual helper (CN + EN)
async function buildManual({ file, outPath, url, title, description, lang, searchPlaceholder, emptyText }) {
  const c = getCopy(lang);
  const toc = [];
  const usedIds = new Map();
  const parser = new Marked({
    renderer: {
      html({ text }) {
        return escapeHtml(text);
      },
      blockquote({ tokens }) {
        return renderBlockquote(this.parser.parse(tokens), lang);
      },
      heading({ tokens, depth }) {
        const content = this.parser.parseInline(tokens);
        const plain = decodeHtmlEntities(content.replace(/<[^>]*>/g, ""));
        const base =
          plain
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_\-\s]/gu, "")
            .trim()
            .replace(/\s/g, "-") || "section";
        const count = usedIds.get(base) || 0;
        usedIds.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        if (depth === 2 || depth === 3) {
          toc.push({ id, content, depth });
          return `<h${depth} id="${escapeHtml(id)}"><span>${content}</span><a class="heading-anchor" href="#${escapeHtml(id)}" aria-label="${escapeHtml(c.copyAnchor)}" data-copy-anchor="#${escapeHtml(id)}">#</a></h${depth}>\n`;
        }
        return `<h${depth} id="${escapeHtml(id)}">${content}</h${depth}>\n`;
      },
      link({ href, title: linkTitle, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (href === "../README.md" || href === "../README.en.md") href = "/";
        else if (href === "manual.en.md") href = "/manual/en/";
        else if (href === "manual.md") href = "/manual/";
        else if (href && /^(?:javascript|data|vbscript):/i.test(href.trim())) return label;
        else if (href && !/^(?:https?:|mailto:|#|\/)/i.test(href)) {
          href = `${repo}/blob/main/${path.posix.normalize(`docs/${href}`)}`;
        }
        const extAttr = href && /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(href || "")}"${linkTitle ? ` title="${escapeHtml(linkTitle)}"` : ""}${extAttr}>${label}</a>`;
      },
      image({ href, title: imgTitle, text }) {
        if (href?.startsWith("images/")) href = `/assets/${href.slice(7)}`;
        const isDarkShot = /(?:^|\/)overview-dark\.png(?:[?#].*)?$/i.test(href || "");
        const lightAttr = isDarkShot ? "" : " data-light-capture";
        const safeHref = escapeHtml(href || "");
        const safeText = escapeHtml(text || "");
        return `<figure class="prose-shot"><img src="${safeHref}" alt="${safeText}" width="1440" height="900" loading="lazy" decoding="async" data-zoomable data-zoom-title="${safeText}" data-zoom-group="manual"${lightAttr}${imgTitle ? ` title="${escapeHtml(imgTitle)}"` : ""}>${safeText ? `<figcaption>${safeText}</figcaption>` : ""}</figure>`;
      },
      table(token) {
        return `<div class="table-scroll">${parser.Renderer.prototype.table.call(this, token)}</div>`;
      },
    },
  });

  const raw = (await readFile(path.join(source, "docs", file), "utf8"))
    .replace(/^\[(?:返回首页|Back to Home)\].*\r?\n/m, "")
    .replace(/^## (?:目录|Contents|Table of Contents)\r?\n[\s\S]*?(?=^## )/m, "");
  const html = parser
    .parse(raw)
    // Marked 会把独占一行的图片包裹在 <p> 中，展开为独立 <figure> 以避免非法 HTML 嵌套
    .replace(/<p>\s*(<figure class="prose-shot">[\s\S]*?<\/figure>)\s*<\/p>/g, "$1");
  const tocHtml = toc
    .map((item, i) => `<a class="toc-${item.depth}${i === 0 ? " is-current" : ""}" href="#${escapeHtml(item.id)}">${item.content}</a>`)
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
      `<div class="overlay-backdrop" data-toc-backdrop hidden></div>
      <main id="main" class="manual wrap">
        <aside class="manual__side" id="manual-toc-sheet" data-toc-sheet aria-label="${escapeHtml(c.tocLabel)}">
          <div class="manual__side-inner">
            <div class="manual__sheet-head">
              <strong>${escapeHtml(c.tocLabel)}</strong>
              <button class="glass-circle" type="button" data-toc-close aria-label="${escapeHtml(c.tocClose)}"><svg aria-hidden="true"><use href="#i-close"></use></svg></button>
            </div>
            ${langSwitch}
            <label class="manual__search">
              <svg aria-hidden="true"><use href="#i-search"></use></svg>
              <input type="search" placeholder="${escapeHtml(searchPlaceholder)}" aria-label="${escapeHtml(searchPlaceholder)}" data-manual-search>
              <kbd class="manual__kbd" aria-hidden="true" data-manual-kbd>/</kbd>
              <button class="manual__clear" type="button" data-manual-clear aria-label="${escapeHtml(c.clearSearch)}" hidden><svg aria-hidden="true"><use href="#i-close"></use></svg></button>
            </label>
            <nav aria-label="${escapeHtml(c.tocLabel)}" data-manual-toc>${tocHtml}</nav>
            <p class="manual__empty" data-manual-empty hidden>${escapeHtml(emptyText)}</p>
          </div>
        </aside>
        <article class="manual__content prose">${html}</article>
      </main>
      <button class="manual-fab" type="button" data-toc-open aria-expanded="false" aria-controls="manual-toc-sheet"><svg aria-hidden="true"><use href="#i-toc"></use></svg><span>${escapeHtml(c.tocFab)}</span></button>`,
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
  title: "用户手册 — MaaPetit",
  description: "MaaPetit 使用说明：快速开始、日常领奖、自动钓鱼、常驻辅助、三大规划工作台与常见问题。",
  lang: "zh-CN",
  searchPlaceholder: "搜索文档",
  emptyText: "没有找到相关章节。",
});

const enHeadings = await buildManual({
  file: "manual.en.md",
  outPath: path.join(output, "manual", "en", "index.html"),
  url: "/manual/en/",
  title: "User Manual — MaaPetit",
  description: "MaaPetit user guide: Quick Start, Daily Claims, Auto-Fishing, Resident Assist, Built-in Workbenches, and FAQ.",
  lang: "en",
  searchPlaceholder: "Search docs",
  emptyText: "No matching section found.",
});

await writeFile(
  path.join(output, "404.html"),
  shell(
    "404 — MaaPetit",
    "页面未找到，返回 MaaPetit 首页。",
    "/",
    `<main id="main" class="not-found wrap"><div class="not-found__row"><span class="not-found__code">404</span><span class="not-found__div" aria-hidden="true"></span><h1>没有找到这个页面</h1></div><p>请检查链接地址，或返回首页与用户手册。</p><div class="not-found__actions"><a class="btn-solid" href="/">返回首页</a><a class="btn-glass" href="/manual/">查看手册</a></div></main>`,
    "",
    "zh-CN",
  ),
);

// ---- Static assets
await cp(path.join(root, "src", "styles.css"), path.join(output, "styles.css"));
await cp(path.join(root, "src", "app.js"), path.join(output, "app.js"));
for (const file of await readdir(path.join(source, "docs", "images"))) {
  if (file.toLowerCase() === "icon.png") continue;
  if (/\.(png|webp|jpg|svg)$/i.test(file)) {
    await cp(path.join(source, "docs", "images", file), path.join(output, "assets", file));
  }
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
  `${JSON.stringify({ buildContext: { isPreview: false } }, null, 2)}\n`,
);
await writeFile(
  path.join(cfDefaultWorker, "worker.config.json"),
  `${JSON.stringify(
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
  )}\n`,
);
await cp(output, path.join(cfDefaultWorker, "assets"), { recursive: true });

console.log(
  `Built v3 homepage, zh manual (${zhHeadings} headings), en manual (${enHeadings} headings), saira=${hasWordmarkFont} → ${path.relative(root, output)}`,
);
console.log(`Download: ${snapshot?.tag_name || "GitHub release list"}`);
