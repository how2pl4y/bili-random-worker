import { create1017Key, AuthError } from "./1017k.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Authentication is initialized only for protected routes so that the
    // public player remains available even if the authentication center fails.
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
    role: "admin",
    permission: request.method === "POST" ? "videos.write" : "videos.read",
    mode: isApi ? "api" : "page",
  });
  if (!guard.ok) return guard.response;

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
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: #0f0f0f;
    color: #e0e0e0;
    min-height: 100vh;
    padding: 1.5rem;
  }
  .container { max-width: 720px; margin: 0 auto; }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1.5rem;
    flex-wrap: wrap;
    gap: 0.8rem;
  }
  h1 { font-size: 1.5rem; color: #00a1d6; }
  .btn {
    display: inline-block;
    padding: 0.5rem 1rem;
    border-radius: 8px;
    border: none;
    cursor: pointer;
    font-size: 0.9rem;
    font-weight: 600;
    text-decoration: none;
  }
  .btn-primary { background: #00a1d6; color: #fff; }
  .btn-primary:hover { background: #00b5e5; }
  .btn-danger { background: #c0392b; color: #fff; }
  .btn-danger:hover { background: #e74c3c; }
  .btn-secondary { background: #333; color: #ddd; }
  .btn-secondary:hover { background: #444; }
  .card {
    background: #1a1a1a;
    border: 1px solid #333;
    border-radius: 12px;
    padding: 1.5rem;
    margin-bottom: 1.5rem;
  }
  label {
    display: block;
    margin-bottom: 0.5rem;
    color: #aaa;
    font-size: 0.9rem;
  }
  textarea {
    width: 100%;
    min-height: 280px;
    padding: 0.8rem;
    border: 1px solid #444;
    border-radius: 8px;
    background: #111;
    color: #00ff9c;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.9rem;
    line-height: 1.5;
    resize: vertical;
  }
  textarea:focus { outline: none; border-color: #00a1d6; }
  .actions {
    display: flex;
    gap: 0.8rem;
    margin-top: 1rem;
    flex-wrap: wrap;
  }
  .hint {
    font-size: 0.85rem;
    color: #888;
    margin-top: 0.8rem;
    line-height: 1.5;
  }
  .status {
    margin-top: 1rem;
    padding: 0.7rem 1rem;
    border-radius: 8px;
    display: none;
  }
  .status.ok { background: #0d3320; color: #2ecc71; display: block; }
  .status.err { background: #3a1515; color: #ff6b6b; display: block; }
  .count { color: #aaa; font-size: 0.95rem; }
  .add-row {
    display: flex;
    gap: 0.6rem;
    margin-bottom: 1rem;
  }
  .add-row input {
    flex: 1;
    padding: 0.6rem 0.8rem;
    border: 1px solid #444;
    border-radius: 8px;
    background: #111;
    color: #fff;
    font-size: 0.95rem;
  }
  .add-row input:focus { outline: none; border-color: #00a1d6; }
</style>
</head>
<body>
  <div class="container">
    <header>
      <h1>BVID 管理后台</h1>
      <div>
        <a href="/" class="btn btn-secondary" target="_blank">预览首页</a>
        <a href="/auth/account" class="btn btn-secondary">账号管理</a>
        <button class="btn btn-danger" onclick="signOut()">退出登录</button>
      </div>
    </header>

    <div class="card">
      <div class="add-row">
        <input type="text" id="newBv" placeholder="粘贴 BV 号或完整链接，例如 BV1xx... 或 https://www.bilibili.com/video/BV...">
        <button class="btn btn-primary" onclick="addOne()">添加</button>
      </div>

      <label for="list">当前视频列表（每行一个 BV 号，也可直接编辑下方 JSON）</label>
      <textarea id="list" spellcheck="false">${listJson}</textarea>

      <div class="actions">
        <button class="btn btn-primary" onclick="save()">保存到 KV</button>
        <button class="btn btn-secondary" onclick="reload()">重新加载</button>
      </div>

      <div id="status" class="status"></div>

      <p class="hint">
        • 支持直接粘贴完整 bilibili 视频链接，会自动提取 BV 号<br>
        • 保存时会自动去重、过滤非法内容<br>
        • 当前共 <span class="count" id="count">${videos.length}</span> 个视频
      </p>
    </div>
  </div>

<script>
  // 从纯 BV 号或完整 bilibili 链接中提取 BVID
  function extractBvid(input) {
    if (!input) return null;
    const m = String(input).match(/BV[a-zA-Z0-9]+/);
    return m ? m[0] : null;
  }

  function showStatus(msg, ok) {
    const el = document.getElementById("status");
    el.textContent = msg;
    el.className = "status " + (ok ? "ok" : "err");
  }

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

  async function signOut() {
    try {
      const response = await fetch("/auth/logout", {
        method: "POST",
        headers: { "X-CSRF-Token": await csrfToken() },
      });
      if (response.ok || response.status === 401) {
        location.assign("/");
      } else {
        showStatus("退出登录失败 (" + response.status + ")", false);
      }
    } catch (e) {
      showStatus(e.message, false);
    }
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
