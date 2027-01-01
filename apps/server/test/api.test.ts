import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { doctor, monthlyByCurrency, readBackup, toIcs } from "@fangcun/core";
import { createApp } from "../src/app";
import { totpAt } from "../src/auth";
import { BackupService } from "../src/backup";
import { migrate, openDb } from "../src/db";
import { assertAllowed, KomariService } from "../src/komari";
import { Store } from "../src/store";

const dir = mkdtempSync(join(tmpdir(), "fangcun-test-"));
const store = new Store(openDb(":memory:"));

// Fake Komari 1.2.5: records every request so the test can prove only read endpoints were called.
const calls: string[] = [];
let komariPrice = 20;
const fakeFetch = (async (url: string, init: RequestInit) => {
  const u = new URL(url);
  const body = init.body ? JSON.parse(String(init.body)) : null;
  calls.push(`${init.method} ${u.pathname}${body ? ` ${body.method}` : ""}`);
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
  if (u.pathname === "/api/public") {
    return Response.json({ data: { theme_settings: { homepagePingBindings: { "4": ["node-1"] } } } });
  }
  if (u.pathname === "/api/admin/client/list") {
    return Response.json([
      { uuid: "node-1", token: "SECRET-AGENT-TOKEN", name: "hk-api-02", cpu_cores: 4, cpu_name: "EPYC", os: "Ubuntu 24.04", ipv4: "192.0.2.11", region: "香港", mem_total: 8 * 1024 ** 3, disk_total: 80 * 1024 ** 3, price: komariPrice, billing_cycle: 30, currency: "$", expired_at: "2026-11-22T00:00:00+08:00", auto_renewal: false, traffic_limit: 1024 ** 4, traffic_limit_type: "sum", version: "1.5.11", tags: "" },
      { uuid: "node-2", token: "X", name: "la-lab", price: 36, billing_cycle: 365, currency: "$", expired_at: "2027-03-14T00:00:00Z" },
    ]);
  }
  if (u.pathname === "/api/rpc2" && body.method === "common:getNodesLatestStatus") {
    return Response.json({ jsonrpc: "2.0", id: 1, result: { "node-1": { client: "node-1", cpu: 12.5, ram: 1e9, ram_total: 8e9, disk: 1e10, disk_total: 8e10, net_in: 1000, net_out: 500, net_total_up: 10, net_total_down: 20, connections: 5, connections_udp: 1, online: true, uptime: 3600 } } });
  }
  if (u.pathname === "/api/rpc2" && body.method === "common:getRecords") {
    expect(body.params).toMatchObject({ type: "ping", hours: 1 });
    const now = Date.now();
    const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
    return Response.json({ jsonrpc: "2.0", id: 1, result: { count: 5, tasks: [{ id: 3, name: "CN 联通" }, { id: 4, name: "其他" }], records: [
      { task_id: 3, client: "node-1", time: at(50), value: 40 }, { task_id: 3, client: "node-1", time: at(30), value: -1 },
      { task_id: 3, client: "node-1", time: at(10), value: 60 }, { task_id: 3, client: "node-1", time: at(1), value: 50 },
      { task_id: 4, client: "node-1", time: at(5), value: 900 },
    ] } });
  }
  if (u.pathname === "/api/rpc2" && body.method === "common:getVersion") return Response.json({ jsonrpc: "2.0", id: 1, result: { version: "1.2.5", hash: "e446bee" } });
  return new Response("nope", { status: 404 });
}) as unknown as typeof fetch;

const komari = new KomariService(store, "test-key", fakeFetch);
const backup = new BackupService(store, dir, join(dir, "backups"));
const app = createApp({ store, komari, backup, secureCookie: false });

let cookie = "";
const call = async (method: string, path: string, opts: { body?: unknown; token?: string; raw?: Uint8Array } = {}) => {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  else if (cookie) { headers.Cookie = cookie; headers["X-Fangcun"] = "1"; }
  let body: BodyInit | undefined;
  if (opts.raw) { body = opts.raw as BodyInit; headers["Content-Type"] = "application/octet-stream"; }
  else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers["Content-Type"] = "application/json"; }
  const res = await app.request(path, { method, headers, body });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie?.startsWith("fc_session=")) cookie = setCookie.split(";")[0];
  return res;
};
const json = async (p: Promise<Response>) => { const r = await p; return { status: r.status, data: (await r.json()) as any }; };

const tokens: Record<string, string> = {};

beforeAll(async () => {
  expect((await json(call("GET", "/api/auth/state"))).data.needsSetup).toBe(true);
  const r = await call("POST", "/api/auth/setup", { body: { username: "sak", password: "correct-horse-battery" } });
  expect(r.status).toBe(200);
  for (const scope of ["read", "write", "full"]) {
    const t = await json(call("POST", "/api/tokens", { body: { name: `t-${scope}`, scope } }));
    tokens[scope] = t.data.token;
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("登录", () => {
  it("rejects anonymous and wrong password; setup only once", async () => {
    const saved = cookie; cookie = "";
    expect((await call("GET", "/api/assets")).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: { username: "sak", password: "nope-nope-nope" } })).status).toBe(401);
    expect((await call("POST", "/api/auth/setup", { body: { username: "x", password: "0123456789ab" } })).status).toBe(409);
    expect((await call("POST", "/api/auth/login", { body: { username: "sak", password: "correct-horse-battery" } })).status).toBe(200);
    expect(cookie).not.toBe(saved);
  });
  it("cookie writes need the X-Fangcun header", async () => {
    const res = await app.request("/api/assets", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(403);
  });
});

describe("令牌权限", () => {
  it("只读 can read but not write or back up", async () => {
    expect((await call("GET", "/api/assets", { token: tokens.read })).status).toBe(200);
    expect((await call("POST", "/api/assets", { token: tokens.read, body: { type: "domain", name: "x.dev" } })).status).toBe(403);
    expect((await call("GET", "/api/backup/download", { token: tokens.read })).status).toBe(403);
    expect((await call("GET", "/api/tokens", { token: tokens.full })).status).toBe(403); // tokens never manage tokens
  });

  it("可写 creates a change plan that lands only after approval", async () => {
    const r = await json(call("POST", "/api/assets", { token: tokens.write, body: { id: "dom1", type: "domain", name: "example.dev", price: 12, currency: "USD", cycle: "year", expiresAt: "2027-06-11" } }));
    expect(r.status).toBe(202);
    expect(store.get("dom1")).toBeUndefined();
    expect((await call("POST", `/api/changesets/${r.data.changeset.id}/approve`, { token: tokens.full })).status).toBe(403);
    const ok = await json(call("POST", `/api/changesets/${r.data.changeset.id}/approve`));
    expect(ok.data.status).toBe("applied");
    expect(store.get("dom1")?.name).toBe("example.dev");
    expect(store.auditList({ assetId: "dom1" })[0].actor).toContain("批准");
  });

  it("完全权限 writes directly; delete goes to trash; undo restores", async () => {
    const r = await json(call("POST", "/api/assets", { token: tokens.full, body: { id: "card1", type: "payment", name: "U 卡", price: 1, currency: "USD", cycle: "month", payment: { issuer: "平台", network: "Visa", last4: "4242", cardExpiry: "2028-09", status: "active" } } }));
    expect(r.status).toBe(200);
    expect(store.get("card1")?.expiresAt).toBe("2028-09-30");
    const del = await json(call("DELETE", "/api/assets/card1", { token: tokens.full }));
    expect(store.get("card1")?.deletedAt).toBeTruthy();
    expect((await json(call("GET", "/api/assets?deleted=1"))).data.assets.map((a: any) => a.id)).toContain("card1");
    const undo = await json(call("POST", `/api/audit/${del.data.auditIds[0]}/undo`, { token: tokens.full }));
    expect(undo.data.status).toBe("applied");
    expect(store.get("card1")?.deletedAt).toBeNull();
    expect((await call("POST", `/api/audit/${del.data.auditIds[0]}/undo`, { token: tokens.full })).status).toBe(409);
  });

  it("refuses a full card number", async () => {
    const r = await json(call("POST", "/api/assets", { token: tokens.full, body: { type: "payment", name: "x", payment: { issuer: "a", last4: "4111111111111111", status: "active" } } }));
    expect(r.status).toBe(400);
  });

  it("renew + link + revoked tokens stop working", async () => {
    const r = await json(call("POST", "/api/assets/dom1/renew", { token: tokens.full }));
    expect(r.data.assets[0].expiresAt).toBe("2028-06-11");
    await call("POST", "/api/assets/dom1/link", { token: tokens.full, body: { to: ["card1"] } });
    expect(store.get("card1")?.related).toContain("dom1");
    const list = await json(call("GET", "/api/tokens"));
    const id = list.data.tokens.find((t: any) => t.name === "t-read").id;
    await call("DELETE", `/api/tokens/${id}`);
    expect((await call("GET", "/api/assets", { token: tokens.read })).status).toBe(401);
  });
});

describe("Komari（只读）", () => {
  it("only allows designated read endpoints", () => {
    expect(() => assertAllowed({ method: "GET", path: "/api/public" })).not.toThrow();
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "admin:editClient" })).toThrow(/blocked/);
    expect(() => assertAllowed({ method: "GET", path: "/api/admin/client/x/token" as never })).toThrow(/blocked/);
  });

  it("ping records: only common:getRecords with type ping and read-only params", () => {
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getRecords", params: { type: "ping", hours: 1, maxCount: 20000 } })).not.toThrow();
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getRecords", params: { type: "load", hours: 1 } })).toThrow(/blocked/);
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getRecords", params: { type: "ping", hours: 9999 } })).toThrow(/blocked/);
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getRecords", params: { type: "ping", sql: "x" } })).toThrow(/blocked/);
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getRecords" })).toThrow(/blocked/);
    // the parameterless read methods stay parameterless
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "common:getNodesLatestStatus", params: { uuid: "x" } })).toThrow(/blocked/);
    expect(() => assertAllowed({ method: "POST", path: "/api/rpc2", rpc: "admin:getRecords", params: { type: "ping" } })).toThrow(/blocked/);
  });

  it("bind, sync, override, restore, status", async () => {
    await call("PUT", "/api/settings", { body: { komari: { url: "https://probe.example", intervalMin: 30 } } });
    const nodes = await json(call("GET", "/api/komari/nodes"));
    expect(nodes.data.nodes).toHaveLength(2);
    expect(JSON.stringify(nodes.data)).not.toContain("SECRET-AGENT-TOKEN");
    const bound = await json(call("POST", "/api/komari/bind", { body: { uuid: "node-1" } }));
    const id = bound.data.assets[0].id;
    expect(bound.data.assets[0]).toMatchObject({ name: "hk-api-02", price: 20, expiresAt: "2026-11-22" });
    expect(JSON.stringify(store.get(id))).not.toContain("SECRET-AGENT-TOKEN");

    await call("PATCH", `/api/assets/${id}`, { body: { price: 24 } });
    expect(store.get(id)!.komari!.overridden!.price).toEqual({ komari: 20 });
    komariPrice = 22;
    await call("POST", "/api/komari/sync");
    expect(store.get(id)!.price).toBe(24);
    expect(store.get(id)!.komari!.overridden!.price).toEqual({ komari: 22, changed: true });
    await call("POST", `/api/assets/${id}/komari/restore`, { body: { key: "price" } });
    expect(store.get(id)!.price).toBe(22);

    const st = await json(call("GET", "/api/komari/status"));
    expect(st.data.nodes["node-1"]).toMatchObject({ online: true, cpu: 12.5, trafficType: "sum", trafficLimit: 1024 ** 4, cores: 4, os: "Ubuntu 24.04", region: "香港" });
    expect(st.data.ping).toBe("ok");
    // The homepage binding selects task 4 even though task 3 has more samples.
    expect(st.data.nodes["node-1"].ping).toMatchObject({ task: "其他", latest: 900, avg: 900, loss: 0 });
    expect(st.data.nodes["node-1"].ping.buckets).toHaveLength(24);
    expect(calls.every((c) => ["GET /api/admin/client/list", "GET /api/public", "POST /api/rpc2 common:getNodesLatestStatus", "POST /api/rpc2 common:getVersion", "POST /api/rpc2 common:getRecords"].includes(c))).toBe(true);
  });
});

describe("备份", () => {
  it("2FA step-up gates backup when enabled", async () => {
    const b = await json(call("POST", "/api/auth/2fa/begin"));
    const code = totpAt(b.data.secret, Math.floor(Date.now() / 30_000));
    expect((await call("POST", "/api/auth/2fa/enable", { body: { code } })).status).toBe(200);
    // enabling counts as a fresh verification; force it stale
    store.db.prepare("UPDATE sessions SET stepup_at = NULL").run();
    const denied = await json(call("GET", "/api/backup/download"));
    expect(denied.data.needStepUp).toBe(true);
    expect((await call("POST", "/api/auth/step-up", { body: { code: totpAt(b.data.secret, Math.floor(Date.now() / 30_000)) } })).status).toBe(200);
    expect((await call("GET", "/api/backup/download")).status).toBe(200);
  });

  it("round trip: download → change → preview → replace (with snapshot) → merge", async () => {
    const res = await call("GET", "/api/backup/download", { token: tokens.full });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const b = await readBackup(bytes);
    expect(b.data.assets.map((a) => a.id)).toEqual(expect.arrayContaining(["dom1", "card1"]));
    expect(b.audit.length).toBeGreaterThan(3);

    await call("PATCH", "/api/assets/dom1", { token: tokens.full, body: { price: 99 } });
    await call("POST", "/api/assets", { token: tokens.full, body: { id: "tmp", type: "mail", name: "a@b.example", price: 0, currency: "USD", cycle: "year" } });
    const pv = await json(call("POST", "/api/backup/preview", { token: tokens.full, raw: bytes }));
    expect(pv.data.preview.conflicts.map((c: any) => c.id)).toContain("dom1");
    expect(pv.data.preview.missing.map((c: any) => c.id)).toContain("tmp");

    const rr = await json(call("POST", "/api/backup/restore?mode=replace", { token: tokens.full, raw: bytes }));
    expect(rr.data.snapshot).toMatch(/^pre-restore-/);
    expect(store.get("dom1")!.price).toBe(12);
    expect(store.get("tmp")).toBeUndefined();
    expect(backup.files().some((f) => f.kind === "pre-restore")).toBe(true);

    const mg = await json(call("POST", "/api/backup/restore?mode=merge", { token: tokens.full, raw: bytes }));
    expect(mg.data.applied).toBe(0);
  });

  it("daily auto backup keeps N files", async () => {
    const s = (await json(call("GET", "/api/settings"))).data.settings;
    expect(s.backup.keep).toBe(30);
    expect(await backup.runDaily(true)).toMatch(/^auto-/);
    expect(backup.status().lastOk).toBeTruthy();
  });

  it("exports CSV / ICS / JSON", async () => {
    const csv = await (await call("GET", "/api/export/csv?type=payment", { token: tokens.full })).text();
    expect(csv).toContain("cardLast4");
    expect(csv).toContain("4242");
    const ics = await (await call("GET", "/api/export/ics", { token: tokens.full })).text();
    expect(ics).toContain("BEGIN:VEVENT");
  });

  it("serves attachments inline for safe previewable types and neutralises unsafe HTML inline", async () => {
    await call("POST", "/api/assets", { token: tokens.full, body: { id: "doc1", type: "document", name: "合同文档", cycle: "once" } });
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%test");
    expect((await call("POST", "/api/assets/doc1/attachments?name=report.pdf", { token: tokens.full, raw: pdfBytes })).status).toBe(200);

    const dl = await call("GET", "/api/assets/doc1/attachments/report.pdf", { token: tokens.full });
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-disposition")).toContain("attachment");
    expect(dl.headers.get("content-type")).toBe("application/pdf");
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff");

    const view = await call("GET", "/api/assets/doc1/attachments/report.pdf?inline=1", { token: tokens.full });
    expect(view.status).toBe(200);
    expect(view.headers.get("content-disposition")).toContain("inline");
    expect(view.headers.get("content-type")).toBe("application/pdf");

    const htmlBytes = new TextEncoder().encode("<script>alert(1)</script>");
    expect((await call("POST", "/api/assets/doc1/attachments?name=note.html", { token: tokens.full, raw: htmlBytes })).status).toBe(200);
    const safeHtml = await call("GET", "/api/assets/doc1/attachments/note.html?inline=1", { token: tokens.full });
    expect(safeHtml.status).toBe(200);
    expect(safeHtml.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  });
});

describe("关注 / 置顶", () => {
  it("database migration gives existing assets starred = pinned = false", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO assets (id, type, name, data, updated_at) VALUES (?, ?, ?, ?, ?)").run("old", "domain", "old.dev",
      JSON.stringify({ id: "old", type: "domain", name: "old.dev", price: 1, currency: "USD", cycle: "year", tags: [], details: [], related: [], renewals: [], autoRenew: false, updatedAt: "t" }), "t");
    db.prepare("DELETE FROM _migrations WHERE version >= 2").run(); // pretend this library was created by v0.1.5
    db.exec("DROP TABLE cliproxyapi_connections; DROP TABLE cliproxyapi_accounts; DROP TABLE todos");
    expect(migrate(db)).toBe(5);
    expect(new Store(db).get("old")).toMatchObject({ starred: false, pinned: false, name: "old.dev" });
  });

  it("star / pin through /focus, permissions follow the token, list filter works", async () => {
    await call("POST", "/api/assets", { token: tokens.full, body: { id: "f1", type: "domain", name: "focus.dev", price: 10, currency: "USD", cycle: "year", expiresAt: "2027-02-01" } });
    expect(store.get("f1")).toMatchObject({ starred: false, pinned: false });
    // 可写 token: a change plan, nothing lands yet
    const plan = await json(call("POST", "/api/assets/f1/focus", { token: tokens.write, body: { starred: true } }));
    expect(plan.status).toBe(202);
    expect(store.get("f1")!.starred).toBe(false);
    // signed-in user / 完全权限: direct; 置顶 implies 关注
    const pin = await json(call("POST", "/api/assets/f1/focus", { token: tokens.full, body: { pinned: true } }));
    expect(pin.data.assets[0]).toMatchObject({ starred: true, pinned: true });
    expect(store.auditList({ assetId: "f1" })[0].summary).toBe("置顶「focus.dev」");
    const starredOnly = await json(call("GET", "/api/assets?starred=1", { token: tokens.full }));
    expect(starredOnly.data.assets.map((a: any) => a.id)).toEqual(["f1"]);
    // 取消关注 clears 置顶 too
    const off = await json(call("POST", "/api/assets/f1/focus", { body: { starred: false } }));
    expect(off.data.assets[0]).toMatchObject({ starred: false, pinned: false });
    expect(store.auditList({ assetId: "f1" })[0].summary).toBe("取消关注「focus.dev」");
    // PATCH keeps the same rule
    await call("PATCH", "/api/assets/f1", { body: { pinned: true } });
    await call("PATCH", "/api/assets/f1", { body: { starred: false } });
    expect(store.get("f1")).toMatchObject({ starred: false, pinned: false });
    expect((await call("POST", "/api/assets/f1/focus", { body: {} })).status).toBe(400);
    expect((await json(call("POST", "/api/assets/f1/focus", { body: { starred: false } }))).data.status).toBe("unchanged");
  });

  it("Komari sync keeps 关注 / 置顶", async () => {
    const id = store.list().find((a) => a.komari?.uuid === "node-1")!.id;
    await call("POST", `/api/assets/${id}/focus`, { body: { pinned: true } });
    komariPrice = 31;
    await call("POST", "/api/komari/sync");
    const after = store.get(id)!;
    expect(after.komari!.fields!.price).toBe(31);
    expect(after).toMatchObject({ starred: true, pinned: true });
  });

  it("export and backup carry the fields", async () => {
    await call("POST", "/api/assets/dom1/focus", { body: { starred: true } });
    const csv = await (await call("GET", "/api/export/csv?type=domain", { token: tokens.full })).text();
    expect(csv.split("\r\n")[0]).toContain("starred,pinned");
    const b = await readBackup(new Uint8Array(await (await call("GET", "/api/backup/download", { token: tokens.full })).arrayBuffer()));
    expect(b.manifest.schemaVersion).toBe(3);
    expect(b.data.assets.find((a) => a.id === "dom1")).toMatchObject({ starred: true, pinned: false });
  });
});

describe("归档 / 取消归档", () => {
  it("archives an expired server permanently while excluding it from spend, ics, and doctor alerts", async () => {
    await call("POST", "/api/assets", {
      token: tokens.full,
      body: { id: "arch1", type: "server", name: "old-hk-01", price: 9.99, currency: "CNY", cycle: "month", expiresAt: "2026-01-01", autoRenew: true },
    });
    await call("POST", "/api/assets", {
      token: tokens.full,
      body: { id: "arch_doc", type: "document", name: "old-hk-01 · NQ", cycle: "once", related: ["arch1"] },
    });

    // Before archive: shows up in doctor expired errors, monthly spend, and ICS
    expect(doctor(store.list(), "2027-01-01").some((i) => i.assetId === "arch1" && i.code === "expired")).toBe(true);
    expect(monthlyByCurrency(store.list()).CNY).toBeCloseTo(9.99, 2);
    expect(toIcs(store.list())).toContain("old-hk-01");

    // Archive via API
    const ar = await json(call("POST", "/api/assets/arch1/archive", { token: tokens.full }));
    expect(ar.status).toBe(200);
    expect(ar.data.assets[0].archivedAt).toBeTruthy();
    expect(ar.data.assets[0].expiresAt).toBe("2026-01-01"); // original expiry preserved
    expect(ar.data.assets[0].price).toBe(9.99);             // original price preserved
    expect((await json(call("POST", "/api/assets/arch1/archive", { token: tokens.full }))).data.status).toBe("unchanged");

    // Query filters work
    const onlyArch = await json(call("GET", "/api/assets?archived=only", { token: tokens.full }));
    expect(onlyArch.data.assets.map((a: any) => a.id)).toEqual(["arch1"]);
    const activeOnly = await json(call("GET", "/api/assets?archived=0", { token: tokens.full }));
    expect(activeOnly.data.assets.some((a: any) => a.id === "arch1")).toBe(false);

    // Excluded from doctor expired errors (and linked doc has no broken-link), monthly spend, and ICS
    const issues = doctor(store.list(), "2027-01-01");
    expect(issues.some((i) => i.assetId === "arch1")).toBe(false);
    expect(issues.some((i) => i.assetId === "arch_doc" && i.code === "broken-link")).toBe(false);
    expect(monthlyByCurrency(store.list()).CNY ?? 0).toBe(0);
    expect(toIcs(store.list())).not.toContain("old-hk-01");

    // Backup preserves archivedAt
    const b = await readBackup(new Uint8Array(await (await call("GET", "/api/backup/download", { token: tokens.full })).arrayBuffer()));
    expect(b.data.assets.find((a) => a.id === "arch1")?.archivedAt).toBeTruthy();

    // Unarchive restores cleanly
    const un = await json(call("POST", "/api/assets/arch1/unarchive", { token: tokens.full }));
    expect(un.status).toBe(200);
    expect(un.data.assets[0].archivedAt).toBeNull();
    expect(doctor(store.list(), "2027-01-01").some((i) => i.assetId === "arch1" && i.code === "expired")).toBe(true);
  });
});

describe("待办面板与远程 /mcp", () => {
  it("supports todo CRUD, filters, asset linking, permissions, and backup roundtrip", async () => {
    const readTok = (await json(call("POST", "/api/tokens", { body: { name: "t-todo-read", scope: "read" } }))).data.token as string;
    // Read-only token cannot create todos
    const denied = await call("POST", "/api/todos", { token: readTok, body: { title: "禁止写入" } });
    expect(denied.status).toBe(403);

    // Write token can create todos directly (no changeset friction)
    const c1 = await json(call("POST", "/api/todos", {
      token: tokens.write,
      body: { title: "排查东京节点晚高峰丢包", assignee: "agent", priority: "high", dueAt: "2026-12-30", assetIds: ["dom1"], tags: ["运维", "代理"], note: "先测路由" },
    }));
    expect(c1.status).toBe(200);
    const id1 = c1.data.todo.id;
    expect(c1.data.todo).toMatchObject({ status: "todo", assignee: "agent", priority: "high", assetIds: ["dom1"], tags: ["运维", "代理"] });

    // Create a second todo for "me"
    const c2 = await json(call("POST", "/api/todos", {
      body: { title: "给 Bybit 卡片充值", assignee: "me", priority: "normal", tags: ["财务"] },
    }));
    expect(c2.status).toBe(200);
    const id2 = c2.data.todo.id;

    // Filters
    const agentOnly = await json(call("GET", "/api/todos?assignee=agent&status=active", { token: readTok }));
    expect(agentOnly.data.todos.map((t: any) => t.id)).toEqual([id1]);

    const byAsset = await json(call("GET", "/api/todos?assetId=dom1", { token: readTok }));
    expect(byAsset.data.todos.map((t: any) => t.id)).toEqual([id1]);

    const byQuery = await json(call("GET", "/api/todos?q=Bybit", { token: readTok }));
    expect(byQuery.data.todos.map((t: any) => t.id)).toEqual([id2]);

    // Move to doing, then done with appended note, then reopen
    const doing = await json(call("PATCH", `/api/todos/${id1}`, { token: tokens.write, body: { status: "doing" } }));
    expect(doing.data.todo.status).toBe("doing");

    const done = await json(call("POST", `/api/todos/${id1}/done`, { token: tokens.write, body: { note: "已切换 IPv6 出口，丢包归零" } }));
    expect(done.data.todo.status).toBe("done");
    expect(done.data.todo.completedAt).toBeTruthy();
    expect(done.data.todo.note).toContain("先测路由");
    expect(done.data.todo.note).toContain("丢包归零");

    const activeAfterDone = await json(call("GET", "/api/todos?status=active", { token: readTok }));
    expect(activeAfterDone.data.todos.map((t: any) => t.id)).toEqual([id2]);

    // Backup preserves todos
    const backupBytes = new Uint8Array(await (await call("GET", "/api/backup/download", { token: tokens.full })).arrayBuffer());
    const parsedBackup = await readBackup(backupBytes);
    expect(parsedBackup.data.todos?.length).toBe(2);

    // Delete both and restore from backup
    expect((await call("DELETE", `/api/todos/${id1}`, { token: tokens.full })).status).toBe(200);
    expect((await call("DELETE", `/api/todos/${id2}`, { token: tokens.full })).status).toBe(200);
    expect((await json(call("GET", "/api/todos", { token: readTok }))).data.todos.length).toBe(0);

    const restored = await call("POST", "/api/backup/restore?mode=replace", { token: tokens.full, raw: backupBytes });
    expect(restored.status).toBe(200);
    expect((await json(call("GET", "/api/todos", { token: readTok }))).data.todos.length).toBe(2);

    // Reopen works
    const reopened = await json(call("POST", `/api/todos/${id1}/reopen`, { token: tokens.write }));
    expect(reopened.data.todo.status).toBe("todo");
    expect(reopened.data.todo.completedAt).toBeNull();
  });

  it("exposes Streamable HTTP MCP at /mcp with auth, initialize, tools/list, and todo tools", async () => {
    const readTok = (await json(call("POST", "/api/tokens", { body: { name: "t-mcp-read", scope: "read" } }))).data.token as string;
    const mcp = (body: unknown, token?: string) =>
      app.fetch(new Request("http://test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      }));

    // Unauthenticated POST /mcp -> 401
    expect((await mcp({ jsonrpc: "2.0", id: 1, method: "initialize" })).status).toBe(401);
    // GET /mcp -> 405, DELETE /mcp -> 204
    expect((await app.fetch(new Request("http://test/mcp", { method: "GET" }))).status).toBe(405);
    expect((await app.fetch(new Request("http://test/mcp", { method: "DELETE" }))).status).toBe(204);

    // Initialize + initialized notification
    const init = await (await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, tokens.full)).json();
    expect(init.result.serverInfo.name).toBe("fangcun");
    expect((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, tokens.full)).status).toBe(202);

    // tools/list includes both todo and asset tools
    const list = await (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, readTok)).json();
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toContain("list_todos");
    expect(names).toContain("create_todo");
    expect(names).toContain("complete_todo");
    expect(names).toContain("list_assets");
    expect(names).toContain("archive_asset");

    // create_todo -> list_todos -> complete_todo -> delete_todo via /mcp
    const created = await (await mcp({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "create_todo", arguments: { title: "MCP 自动化巡检", assignee: "agent", priority: "high" } },
    }, tokens.full)).json();
    expect(created.result.isError).toBeUndefined();
    const createdTodo = JSON.parse(created.result.content[0].text).todo;
    expect(createdTodo.title).toBe("MCP 自动化巡检");

    const listed = await (await mcp({
      jsonrpc: "2.0", id: 4, method: "tools/call",
      params: { name: "list_todos", arguments: { status: "active", assignee: "agent" } },
    }, readTok)).json();
    const todosRes = JSON.parse(listed.result.content[0].text).todos;
    expect(todosRes.some((t: any) => t.id === createdTodo.id)).toBe(true);

    const completed = await (await mcp({
      jsonrpc: "2.0", id: 5, method: "tools/call",
      params: { name: "complete_todo", arguments: { id: createdTodo.id, note: "全部节点正常" } },
    }, tokens.full)).json();
    expect(JSON.parse(completed.result.content[0].text).todo.status).toBe("done");

    const deleted = await (await mcp({
      jsonrpc: "2.0", id: 6, method: "tools/call",
      params: { name: "delete_todo", arguments: { id: createdTodo.id } },
    }, tokens.full)).json();
    expect(JSON.parse(deleted.result.content[0].text).deleted.id).toBe(createdTodo.id);
  });
});
