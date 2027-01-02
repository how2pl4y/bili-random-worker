import { create1017Key, AuthError } from "./1017k.js";

// Standard 1017K groups map to functional permissions in this application.
const groupPermissions = {
  admin: ["videos.read", "videos.write"],
  user: [],
  guest: [],
  ban: [],
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/auth/") || url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      let key;
      try {
        key = create1017Key(env);
      } catch {
        return jsonResponse({ error: "认证服务暂不可用" }, 503);
      }
      const authResponse = await key.handle(request);
      if (authResponse) return authResponse;
      if (url.pathname.startsWith("/auth/")) {
        return jsonResponse({ error: "Not found" }, 404);
      }
      const response = await handleAdmin(request, env, url, key);
      response.headers.append("Set-Cookie", "admin_token=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
      return response;
    }

    // ========== Public random player ==========
    // Anonymous playback does not depend on the authentication service.
    if (request.headers.get("cookie")?.includes("__Host-1017s=")) {
      try {
        const user = await create1017Key(env).getUser(request);
        if (user?.role === "ban") return bannedResponse();
      } catch (error) {
        if (error instanceof AuthError && error.status === 403) return bannedResponse();
        return jsonResponse({ error: "认证服务暂不可用" }, 503);
      }
    }

    const videos = await env.VIDEOS.get("videos", "json");

    if (!videos || videos.length === 0) {
      return new Response("No videos found in KV", { status: 404 });
    }

    const bv = videos[Math.floor(Math.random() * videos.length)];

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Bili Random Player</title>
<style>
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: #000;
  overflow: hidden;
}
iframe {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  border: none;
}
</style>
</head>
<body>
<iframe
  src="https://player.bilibili.com/player.html?bvid=${bv}&autoplay=1&danmaku=0"
  allow="autoplay; fullscreen"
  allowfullscreen>
</iframe>
</body>
</html>`;

    return new Response(html, {
      headers: {
        "content-type": "text/html;charset=UTF-8",
        "cache-control": "no-store",
      },
    });
  },
};

function bannedResponse(isApi = false) {
  const message = "无权限查看内容";
  if (isApi) return jsonResponse({ error: message }, 403);
  return new Response(message, {
    status: 403,
    headers: { "content-type": "text/plain;charset=UTF-8", "cache-control": "no-store" },
  });
}

/** Manage the shared video list using the application's 1017K admin grant. */
async function handleAdmin(request, env, url, key) {
  const isApi = url.pathname === "/admin/api/videos";
  if (!isApi && url.pathname !== "/admin" && url.pathname !== "/admin/") {
    return jsonResponse({ error: "Not found" }, 404);
  }
  if ((!isApi && request.method !== "GET") ||
      (isApi && !["GET", "POST"].includes(request.method))) {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const guard = await key.requireUser(request, {
    mode: isApi ? "api" : "page",
  });
  if (!guard.ok) return guard.response;

  const permission = request.method === "POST" ? "videos.write" : "videos.read";
  const { role } = guard.user;
  if (role === "ban") return bannedResponse(isApi);
  if (!Object.hasOwn(groupPermissions, role) || !groupPermissions[role].includes(permission)) {
    return key.errorResponse(new AuthError("forbidden"));
  }

  // API: get / update video list
  if (isApi) {
    if (request.method === "GET") {
      const videos = (await env.VIDEOS.get("videos", "json")) || [];
      return jsonResponse(videos);
    }

    if (request.method === "POST") {
      if (!(await key.verifyCsrf(request))) {
        return key.errorResponse(new AuthError("forbidden"));
      }
      try {
        const body = await request.json();
        let list = body.videos;

        if (!Array.isArray(list)) {
          return jsonResponse({ error: "videos must be an array" }, 400);
        }

        // 提取 BVID（支持纯 BV 号或完整 bilibili 链接）
        list = list
          .map((v) => extractBvid(String(v).trim()))
          .filter(Boolean);

        // Deduplicate while preserving order
        list = [...new Set(list)];

        await env.VIDEOS.put("videos", JSON.stringify(list));
        return jsonResponse({ ok: true, count: list.length, videos: list });
      } catch (e) {
        return jsonResponse({ error: e.message || "Invalid JSON" }, 400);
      }
    }

    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // Default: admin UI page
  const videos = (await env.VIDEOS.get("videos", "json")) || [];
  return new Response(adminPage(videos), {
    headers: { "content-type": "text/html;charset=UTF-8", "cache-control": "no-store" },
  });
}

/**
 * 从纯 BV 号或完整 bilibili 链接中提取 BVID
 * 支持例如：
 *   BV1LprnBWE7H
 *   https://www.bilibili.com/video/BV1LprnBWE7H?p=33&...
 */
function extractBvid(input) {
  if (!input) return null;
  const m = input.match(/BV[a-zA-Z0-9]+/);
  return m ? m[0] : null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json;charset=UTF-8", "cache-control": "no-store" },
  });
}

function adminPage(videos) {
  const listJson = JSON.stringify(videos, null, 2).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>管理后台 - BVID 列表</title>
<script type="module" src="/assets/1017k-ui.js"></script>
<style>
  :root {
    color-scheme: light dark;
    --ui-font: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", system-ui, sans-serif;
    --mono-font: "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", ui-monospace, monospace;
    --page: light-dark(#f2f2f7, #151517);
    --card: light-dark(#fff, #232326);
    --glass: light-dark(#ffffffed, #242427ed);
    --fg: light-dark(#1c1c1e, #f5f5f7);
    --sub: light-dark(#66666e, #b1b1ba);
    --line: light-dark(#3c3c4326, #ebebf526);
    --hover: light-dark(#f2f2f7, #303034);
    --tint: light-dark(#e7f1ff, #163c61);
    --hot: light-dark(#005ebd, #78b8ff);
    --primary: light-dark(#006bdc, #0a84ff);
    --primary-ink: light-dark(#fff, #0c1928);
    --danger: light-dark(#b81f33, #ff8290);
    --success: light-dark(#18703d, #80d7a3);
    --shadow: 0 6px 20px light-dark(#22223a0a, #00000022);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100dvh;
    background: var(--page);
    color: var(--fg);
    font: 15px/1.55 var(--ui-font);
    font-kerning: normal;
    font-optical-sizing: auto;
  }
  header {
    width: min(1120px, calc(100% - 24px));
    min-height: 72px;
    margin: 14px auto 0;
    padding: 9px 18px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: 100px;
    background: var(--glass);
    backdrop-filter: blur(24px) saturate(170%);
    -webkit-backdrop-filter: blur(24px) saturate(170%);
    box-shadow: var(--shadow);
  }
  .brand {
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.01em;
    line-height: 1.3;
  }
  .header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  main {
    width: min(880px, calc(100% - 32px));
    margin: clamp(28px, 6vh, 64px) auto 60px;
  }
  h1, h2, p { margin: 0; }
  h1 {
    font-size: clamp(28px, 3.8vw, 40px);
    line-height: 1.26;
    letter-spacing: -0.025em;
    margin-bottom: 24px;
  }
  h2 { font-size: 20px; line-height: 1.3; letter-spacing: -0.01em; }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 9px 16px;
    border-radius: 100px;
    border: 1px solid transparent;
    cursor: pointer;
    font: 650 14px/1.55 var(--ui-font);
    white-space: nowrap;
    text-decoration: none;
    transition: background .18s ease, transform .18s ease;
  }
  .btn:active { transform: scale(.98); }
  .btn-primary { background: var(--primary); color: var(--primary-ink); }
  .btn-primary:hover { background: light-dark(#005fc5, #3697ff); }
  .btn-secondary { background: var(--tint); color: var(--hot); }
  .btn-secondary:hover { background: color-mix(in srgb, var(--tint), var(--hot) 10%); }
  .btn-neutral { background: var(--hover); color: var(--fg); }
  .btn-neutral:hover { background: color-mix(in srgb, var(--hover), var(--fg) 8%); }
  :focus-visible { outline: 2px solid var(--hot); outline-offset: 3px; }
  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 26px;
    padding: 26px;
    box-shadow: var(--shadow);
  }
  .card-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 24px; }
  .count { color: var(--hot); background: var(--tint); font-size: 13px; font-weight: 650; border-radius: 100px; padding: 5px 12px; }
  label {
    display: block;
    margin-bottom: 8px;
    font-size: 14px;
    font-weight: 650;
  }
  input, textarea {
    min-width: 0;
    color: var(--fg);
    background: var(--hover);
    border: 1px solid var(--line);
    border-radius: 14px;
    font: inherit;
    padding: 10px 14px;
  }
  input::placeholder { color: var(--sub); }
  textarea {
    display: block;
    width: 100%;
    min-height: 300px;
    font: 14px/1.65 var(--mono-font);
    resize: vertical;
  }
  input:focus, textarea:focus { border-color: var(--hot); }
  .actions {
    display: flex;
    gap: 10px;
    margin-top: 20px;
    flex-wrap: wrap;
  }
  .hint { font-size: 13px; color: var(--sub); margin-top: 10px; }
  .add-row { display: flex; gap: 10px; margin-bottom: 22px; }
  .add-row input { flex: 1; width: 100%; min-height: 44px; }
  .status {
    position: fixed;
    z-index: 10;
    top: calc(12px + env(safe-area-inset-top));
    left: 50%;
    transform: translateX(-50%);
    width: min(460px, calc(100% - 24px));
    padding: 12px;
    display: grid;
    grid-template-columns: 26px minmax(0, 1fr) 34px;
    align-items: start;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: 24px;
    background: var(--glass);
    backdrop-filter: blur(26px) saturate(170%);
    -webkit-backdrop-filter: blur(26px) saturate(170%);
    box-shadow: 0 16px 48px light-dark(#18182826, #0007), 0 2px 7px #00000009;
  }
  .status[hidden] { display: none; }
  .status-icon {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    margin-top: 3px;
    border-radius: 50%;
    font-weight: 700;
  }
  .status.ok .status-icon { color: var(--success); background: light-dark(#e2f5e9, #224b36); }
  .status.ok .status-icon::before { content: "✓"; }
  .status.err .status-icon { color: var(--danger); background: light-dark(#fce7eb, #4d2630); }
  .status.err .status-icon::before { content: "!"; }
  .status output {
    padding-top: 4px;
    font-size: 14px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .status .dismiss { width: 34px; height: 34px; min-height: 34px; padding: 0; font-size: 23px; line-height: 1; background: transparent; color: var(--sub); }
  .status .dismiss:hover { background: var(--hover); }
  @supports (corner-shape: squircle) {
    .card, input, textarea, .status { corner-shape: squircle; }
  }
  @media (max-width: 600px) {
    header { min-height: 58px; padding: 7px 10px; border-radius: 22px; }
    .brand { font-size: 16px; }
    .header-actions { gap: 6px; }
    .header-actions .btn { padding-inline: 12px; }
    main { width: calc(100% - 24px); margin-top: 28px; }
    h1 { margin-bottom: 18px; }
    .card { padding: 18px; }
    .card-header { margin-bottom: 18px; }
    textarea { min-height: 260px; }
    .actions .btn { flex: 1; }
  }
  @media (prefers-reduced-motion: reduce) { .btn { transition: none; } }
  @media (forced-colors: active) { .btn, input, textarea { border: 1px solid ButtonText; } }
</style>
</head>
<body>
  <header>
    <span class="brand">Bili Random</span>
    <div class="header-actions">
      <a href="/" class="btn btn-secondary" target="_blank" rel="noopener">预览首页</a>
      <key1017-account return-to="/admin"></key1017-account>
    </div>
  </header>

  <main>
    <h1>BVID 管理后台</h1>
    <section class="card" aria-labelledby="videos-title">
      <div class="card-header">
        <h2 id="videos-title">视频列表</h2>
        <span class="count"><span id="count">${videos.length}</span> 个视频</span>
      </div>
      <label for="newBv">添加视频</label>
      <div class="add-row">
        <input type="text" id="newBv" placeholder="BV 号或 Bilibili 视频链接">
        <button type="button" class="btn btn-secondary" onclick="addOne()">添加</button>
      </div>

      <label for="list">当前视频列表</label>
      <textarea id="list" spellcheck="false" aria-describedby="list-hint">${listJson}</textarea>
      <p class="hint" id="list-hint">支持 JSON 数组、每行一个 BV 号或完整视频链接。保存时自动去重、过滤无效内容。</p>

      <div class="actions">
        <button type="button" class="btn btn-primary" onclick="save()">保存到 KV</button>
        <button type="button" class="btn btn-neutral" onclick="reload()">重新加载</button>
      </div>
    </section>
  </main>

  <div id="status" class="status" hidden>
    <span class="status-icon" aria-hidden="true"></span>
    <output id="status-message" aria-live="polite" aria-atomic="true"></output>
    <button type="button" class="btn dismiss" id="status-dismiss" aria-label="关闭提示">×</button>
  </div>

<script>
  // 从纯 BV 号或完整 bilibili 链接中提取 BVID
  function extractBvid(input) {
    if (!input) return null;
    const m = String(input).match(/BV[a-zA-Z0-9]+/);
    return m ? m[0] : null;
  }

  let statusTimer;

  function dismissStatus() {
    clearTimeout(statusTimer);
    document.getElementById("status").hidden = true;
  }

  function showStatus(msg, ok) {
    clearTimeout(statusTimer);
    const el = document.getElementById("status");
    el.className = "status " + (ok ? "ok" : "err");
    el.hidden = false;
    document.getElementById("status-message").textContent = msg;
    statusTimer = setTimeout(dismissStatus, 10000);
  }

  document.getElementById("status-dismiss").addEventListener("click", dismissStatus);

  function parseList() {
    const raw = document.getElementById("list").value.trim();
    if (!raw) return [];
    let items;
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) throw new Error("不是数组");
      items = arr;
    } catch (e) {
      // 也支持纯文本每行一个（可含完整链接）
      items = raw.split(/[\\n]+/).map(s => s.trim()).filter(Boolean);
    }
    // 统一提取 BVID
    return items.map(extractBvid).filter(Boolean);
  }

  function addOne() {
    const input = document.getElementById("newBv");
    const raw = input.value.trim();
    if (!raw) return;
    const bv = extractBvid(raw);
    if (!bv) {
      showStatus("无法识别 BV 号，请粘贴 BV 号或完整 bilibili 视频链接", false);
      return;
    }
    let list = parseList();
    if (list.includes(bv)) {
      showStatus(bv + " 已存在", false);
      return;
    }
    list.push(bv);
    document.getElementById("list").value = JSON.stringify(list, null, 2);
    document.getElementById("count").textContent = list.length;
    input.value = "";
    showStatus("已添加 " + bv + "（记得点击保存）", true);
  }

  async function csrfToken() {
    const response = await fetch("/auth/csrf", { cache: "no-store" });
    if (!response.ok) throw new Error("身份验证失败 (" + response.status + ")");
    return (await response.json()).data.csrfToken;
  }

  async function save() {
    let list;
    try {
      list = parseList();
    } catch (e) {
      showStatus("解析失败: " + e.message, false);
      return;
    }

    try {
      const res = await fetch("/admin/api/videos", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": await csrfToken() },
        body: JSON.stringify({ videos: list }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatus(data.error?.message || data.error || "保存失败", false);
        return;
      }
      document.getElementById("list").value = JSON.stringify(data.videos, null, 2);
      document.getElementById("count").textContent = data.count;
      showStatus("保存成功，共 " + data.count + " 个视频", true);
    } catch (e) {
      showStatus("网络错误: " + e.message, false);
    }
  }

  async function reload() {
    try {
      const res = await fetch("/admin/api/videos");
      const data = await res.json();
      if (!res.ok) {
        showStatus(data.error?.message || data.error || "加载失败", false);
        return;
      }
      document.getElementById("list").value = JSON.stringify(data, null, 2);
      document.getElementById("count").textContent = data.length;
      showStatus("已重新加载", true);
    } catch (e) {
      showStatus("加载失败: " + e.message, false);
    }
  }

  document.getElementById("newBv").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addOne();
  });
</script>
</body>
</html>`;
}
