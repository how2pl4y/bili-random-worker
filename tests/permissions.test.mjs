import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import worker from "../src/index.js";

const origin = "https://bili.test";
const token = () => randomBytes(32).toString("base64url");

function fixture(role = "admin", permissions = []) {
  const sessionToken = token();
  const cookie = `__Host-1017s=${sessionToken}`;
  const state = { role, permissions, status: null, expired: false, writes: 0, reads: 0, videos: ["BVoriginal"] };
  const env = {
    APP_ID: "bili-random-worker",
    APP_ORIGIN: origin,
    AUTH_ORIGIN: "https://key.test",
    APP_SECRET: token(),
    TX_SECRET: token(),
    AUTH: {
      async verifySession({ sessionToken: supplied }) {
        if (state.status === "offline") throw new Error("offline");
        const error = supplied !== sessionToken ? "unauthenticated" : state.status;
        if (error) return { ok: false, error: { code: error, message: error } };
        return {
          ok: true,
          data: { user: {
            id: "account-1", username: "tester", displayName: "Tester", avatar: null,
            appId: env.APP_ID, role: state.role, permissions: state.permissions,
            sessionExpiresAt: Math.floor(Date.now() / 1000) + (state.expired ? -60 : 60),
          } },
        };
      },
      async revokeAppSession() {
        state.status = "unauthenticated";
        return { ok: true, data: { signedOut: true } };
      },
    },
    VIDEOS: {
      async get(key, type) {
        assert.equal(key, "videos");
        assert.equal(type, "json");
        state.reads++;
        return state.videos;
      },
      async put(key, value) {
        assert.equal(key, "videos");
        state.writes++;
        state.videos = JSON.parse(value);
      },
    },
  };
  const request = (path, options) => worker.fetch(new Request(origin + path, options), env);
  const authenticated = (path, options = {}) => request(path, {
    ...options, headers: { cookie, ...options.headers },
  });
  const csrf = async () => (await (await authenticated("/auth/csrf")).json()).data.csrfToken;
  const update = (headers = {}) => authenticated("/admin/api/videos", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ videos: ["BVnew", "https://www.bilibili.com/video/BVnew", "invalid"] }),
  });
  return { state, env, request, authenticated, csrf, update };
}

test("admin group alone can read and update the shared list with valid CSRF", async () => {
  const { state, authenticated, csrf, update } = fixture();
  for (const path of ["/admin", "/admin/", "/admin/api/videos"]) {
    assert.equal((await authenticated(path)).status, 200);
  }
  const csrfToken = await csrf();
  assert.equal((await update()).status, 403);
  assert.equal((await update({ "X-CSRF-Token": token() })).status, 403);
  assert.equal((await update({ origin: "https://other.test", "X-CSRF-Token": csrfToken })).status, 403);
  assert.equal(state.writes, 0);
  const response = await update({ "X-CSRF-Token": csrfToken });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, count: 1, videos: ["BVnew"] });
  assert.equal(state.writes, 1);
});

test("non-admin and unknown groups cannot manage videos even with detailed grants", async () => {
  for (const role of ["user", "guest", "editor", "Admin", "constructor", "__proto__"]) {
    const { state, authenticated, csrf, update } = fixture(role, ["videos.read", "videos.write"]);
    for (const path of ["/admin", "/admin/", "/admin/api/videos"]) {
      assert.equal((await authenticated(path)).status, 403, role);
    }
    assert.equal((await update({ "X-CSRF-Token": await csrf() })).status, 403, role);
    assert.equal(state.reads, 0, role);
    assert.equal(state.writes, 0, role);
    assert.equal((await authenticated("/")).status, 200, role);
  }
});

test("a group change, withdrawal, logout, or invalid session takes effect on the next request", async () => {
  const { state, authenticated, csrf, update } = fixture("admin", ["unrelated"]);
  assert.equal((await authenticated("/admin/api/videos")).status, 200);
  const csrfToken = await csrf();
  state.role = "user";
  assert.equal((await update({ "X-CSRF-Token": csrfToken })).status, 403);
  state.role = "admin";
  state.status = "forbidden";
  assert.equal((await authenticated("/admin/api/videos")).status, 403);
  state.status = "unauthenticated";
  assert.equal((await authenticated("/admin/api/videos")).status, 401);
  state.status = null;
  state.expired = true;
  assert.equal((await authenticated("/admin/api/videos")).status, 503);
  state.expired = false;
  assert.equal((await authenticated("/auth/logout", {
    method: "POST", headers: { origin, "X-CSRF-Token": csrfToken },
  })).status, 200);
  assert.equal((await authenticated("/admin/api/videos")).status, 401);
  assert.equal(state.writes, 0);
});

test("public playback survives authentication failure and previous credentials cannot bypass login", async () => {
  const { env, state, request, authenticated } = fixture();
  const publicResponse = await request("/");
  assert.equal(publicResponse.status, 200);
  assert.match(await publicResponse.text(), /player\.bilibili\.com/);
  assert.equal((await request("/admin/api/videos", {
    headers: { authorization: "Basic dXNlcjpwYXNz", cookie: "admin_token=old-token" },
  })).status, 401);
  assert.equal((await request("/admin/api/videos", { method: "POST" })).status, 401);
  const login = await request("/admin?from=test", { headers: { "sec-fetch-mode": "navigate" } });
  assert.equal(login.status, 303);
  const location = new URL(login.headers.get("Location"));
  assert.equal(location.origin + location.pathname, "https://key.test/authorize");
  assert.equal(location.searchParams.get("redirect_uri"), origin + "/auth/callback");
  state.status = "offline";
  assert.equal((await authenticated("/admin/api/videos")).status, 503);
  assert.equal((await request("/")).status, 200);
  delete env.AUTH;
  assert.equal((await request("/")).status, 200);
  assert.equal((await authenticated("/admin/api/videos")).status, 503);
  assert.equal(state.writes, 0);
});


test("ban blocks all player paths and admin operations before KV access", async () => {
  const { authenticated, state, csrf, update } = fixture("ban", ["videos.read", "videos.write"]);
  for (const path of ["/", "/random?next=1", "/admin", "/admin/"]) {
    const response = await authenticated(path);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "无权限查看内容");
  }
  for (const response of [
    await authenticated("/admin/api/videos"),
    await update({ "X-CSRF-Token": await csrf() }),
  ]) {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "无权限查看内容" });
  }
  assert.equal(state.reads, 0);
  assert.equal(state.writes, 0);
});

test("playback follows current role while anonymous access stays public", async () => {
  const { authenticated, state, request } = fixture("admin");
  assert.equal((await authenticated("/")).status, 200);
  state.role = "ban";
  assert.equal((await authenticated("/")).status, 403);
  assert.equal((await request("/")).status, 200);
  state.role = "user";
  assert.equal((await authenticated("/")).status, 200);
  state.status = "offline";
  assert.equal((await authenticated("/")).status, 503);
  state.status = "forbidden";
  assert.equal((await authenticated("/")).status, 403);
  state.status = "unauthenticated";
  assert.equal((await authenticated("/")).status, 200);
  assert.equal(state.reads, 4);
});
