# Bili Random Worker

一个基于 Cloudflare Workers + KV 的随机哔哩哔哩视频播放器。

打开固定链接：

```
https://bili.10171017.xyz/
```

每次刷新页面都会随机播放一个 Bilibili 视频。


## Features

✨ 使用 Cloudflare Workers 部署，无需额外服务器

✨ 使用 Cloudflare KV 保存 BV 号，视频列表不写入源码

✨ 每次刷新随机切换视频

✨ 管理后台 `/admin` 使用 1017K 统一通行证鉴权、自动去重（支持bvid和链接）。


---

# Architecture

```
Browser → Cloudflare Worker → Cloudflare KV → Random BV number → Bilibili Player

```

---

# Installation


## 1. 创建 KV Namespace


进入 Cloudflare:

```
Workers & Pages → KV → Create namespace
```


例如：

```
VIDEOS
```


---

## 2. 添加 KV 数据


创建 KV 项：

Key:

```
videos
```


Value:

```json
[
  "BVxxxxxxxxxx",
  "BVyyyyyyyyyy",
  "BVzzzzzzzzzz",
]
```


---

## 3. 绑定 KV


进入：

```
Workers → 你的 Worker → Settings → Bindings → Add binding → KV Namespace
```


填写：


Variable name:

```
VIDEOS
```


选择你刚才创建的 KV。


---

## 4. 接入 1017K 统一通行证

在认证中心登记应用，APP_ID 为 `bili-random-worker`，正式地址为
`https://bili.10171017.xyz/`，回调地址为
`https://bili.10171017.xyz/auth/callback`。

Worker 的 `AUTH` Service Binding 指向 `1017-key` 的 `AuthService` 入口。
通过 Worker Secrets 配置匹配的 `APP_SECRET` 和独立随机生成的 `TX_SECRET`（各为 32 字节无填充 base64url）。密钥通过受控渠道配置。

## 管理后台 /admin & API

访问 /admin，通过 1017K 登录。认证中心管理员为本应用分配标准权限组
`admin`、`user`、`guest` 或 `ban`，应用端根据已验证的 `user.role` 映射功能权限。
只需授予 `admin` 即可使用全部管理功能，中心的详细权限字段可以留空。
后台使用同版本的 `1017k-ui.js` 账号菜单，支持个人资料、安全设置、应用授权和退出登录。

| 路由 / 操作 | `guest`（含匿名、无应用授权） | `user` | `admin` | `ban` | 应用端功能权限 |
| --- | --- | --- | --- | --- | --- |
| 首页公开播放器 | ✓ | ✓ | ✓ | — | 公开 |
| `GET /admin`、`GET /admin/` | — | — | ✓ | — | `videos.read` |
| `GET /admin/api/videos` | — | — | ✓ | — | `videos.read` |
| `POST /admin/api/videos` | — | — | ✓ | — | `videos.write` + CSRF |

`ban` 组访问播放器和后台时显示“无权限查看内容”（HTTP 403），也无法读写视频接口。
播放器按请求验证本站 1017K 会话。认证服务不可用时，带会话的请求返回 503。
未登录或会话已失效时仍可匿名播放，因此退出登录后仍可观看。

视频列表为应用共享的 KV 数据。仅 `admin` 组可读取完整列表或更新列表，
未知权限组仅可使用公开播放器。已有 `videos.read` / `videos.write` 中心详细授权不参与判断。

API 使用同源 1017K 会话，POST 请求另外需要从 `GET /auth/csrf` 获取的
`data.csrfToken`，通过 `X-CSRF-Token` 发送，并携带同源 Origin。
此前的后台密码、Basic Auth 和 admin_token 已停用。

# Local Development

安装依赖：

```bash
npm install
```

本地认证测试需要相应的 1017K 测试服务绑定、测试 origin 及本地密钥配置。
`src/1017k.js` 和 `public/assets/1017k-ui.js` 与 1017K 仓库
提交 d4be2667fb8ea58252f2f2ddd53539c5bc43159b 中的 SDK 一致。

运行权限组与 CSRF 回归测试（使用模拟认证服务和 KV）：

```bash
npm test
```

运行：


```bash
npm run dev
```


部署：


```bash
npm run deploy
```


---

# GitHub Deployment


推荐使用 Cloudflare Git integration,每次 git push 后 Cloudflare 会自动重新部署。


---

# Project Structure


```

bili-random-worker
├── src
│   └── index.js
├── package.json
├── wrangler.toml
├── .gitignore
├── License
└── README.md

```


---

# Notes

## KV命名空间错误问题


正式部署前可以将wrangler.toml中的以下内容删掉，因为每个账号的 id 不同。
```
[[kv_namespaces]]

binding = "VIDEOS"

id = "651504338ec64b7ebb4008d34220afc3"
```

---


## Auto fullscreen

由于浏览器安全限制，网页无法保证无需用户操作直接进入真正全屏。

本项目采用：

- iframe 铺满窗口
- 隐藏多余页面元素


实现类似全屏观看体验。


---

## Copyright


本项目只提供播放器页面。

视频内容由 Bilibili 提供。


请遵守：

- Bilibili 用户协议
- 视频作者授权规则
- 当地法律法规
~~~
- Cherry你🐎什么时候④啊
~~~

---

## AI
100% AI Generated
