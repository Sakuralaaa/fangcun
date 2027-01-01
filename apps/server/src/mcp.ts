import type { Context, Hono } from "hono";
import {
  APP_VERSION, ASSET_TYPES, compareAssets, CYCLES, remindDays,
  TODO_ASSIGNEES, TODO_PRIORITIES, TODO_STATUSES,
  type Asset,
} from "@fangcun/core";

/**
 * Remote MCP server over Streamable HTTP (JSON-RPC 2.0 at POST /mcp).
 * Dispatches tool calls through the same Hono app so auth, scopes, validation,
 * and audit logging behave identically to the REST API.
 */
type RpcReq = { jsonrpc?: string; id?: string | number | null; method: string; params?: Record<string, any> };
type CallApi = (method: string, path: string, body?: unknown, contentType?: string) => Promise<any>;
type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (api: CallApi, args: Record<string, any>) => Promise<unknown>;
};

const enc = encodeURIComponent;
const idProp = { type: "string", description: "资产 id（或唯一名称）" };
const todoIdProp = { type: "string", description: "待办 id（如 t_xxxx）" };

const assetFields = {
  type: { type: "string", enum: [...ASSET_TYPES] },
  name: { type: "string" }, subtitle: { type: "string" }, provider: { type: "string" },
  price: { type: "number", description: "实付价，手填，不做汇率换算" }, currency: { type: "string", description: "USD / CNY / …" },
  cycle: { type: "string", enum: [...CYCLES] }, expiresAt: { type: "string", description: "YYYY-MM-DD" },
  autoRenew: { type: "boolean" },
  renewWindowDays: { type: "integer", description: "手动续期窗口：到期前多少天起可以续期（如免费域名 180）" },
  rollDays: { type: "integer", description: "顺延天数：标记已续/自动顺延时按天数推，代替周期" },
  rollFrom: { type: "string", enum: ["due", "done"], description: "顺延起算：due 原到期日（默认）/ done 标记那天" },
  autoRoll: { type: "boolean", description: "到期日过了自动顺延一轮" },
  starred: { type: "boolean", description: "关注" }, pinned: { type: "boolean", description: "置顶（隐含关注）" },
  purchasedAt: { type: "string" }, region: { type: "string" }, discount: { type: "string" },
  tags: { type: "array", items: { type: "string" } }, related: { type: "array", items: { type: "string" } },
  note: { type: "string" },
  details: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } } } },
  payment: { type: "object", description: "支付卡：issuer, network, last4（只存末四位，绝不传完整卡号/CVV）, cardExpiry(YYYY-MM), fees, billingRegion, status(active|frozen|closed)" },
  phone: { type: "object", description: "号码：number, carrier, country, purpose" },
  account: { type: "object", description: "账号：username, site, websites[]（不含密码）" },
};

const todoFields = {
  title: { type: "string", description: "待办标题（必填）" },
  note: { type: "string", description: "详细说明、上下文、执行步骤或结果备注（支持 Markdown 纯文本）" },
  status: { type: "string", enum: [...TODO_STATUSES], description: "状态：todo（待处理）/ doing（进行中）/ done（已完成）" },
  priority: { type: "string", enum: [...TODO_PRIORITIES], description: "优先级：high（高）/ normal（普通）/ low（低）" },
  dueAt: { type: "string", description: "截止日期 YYYY-MM-DD，传 null 或空字符串可清空" },
  assignee: { type: "string", enum: [...TODO_ASSIGNEES], description: "执行人：me（用户自己）/ agent（交给 Agent 处理）" },
  assetIds: { type: "array", items: { type: "string" }, description: "关联的方寸资产 ID 列表（可选）" },
  tags: { type: "array", items: { type: "string" }, description: "短标签列表" },
};

export const SERVER_MCP_TOOLS: Tool[] = [
  // ---------- Todos ----------
  {
    name: "list_todos",
    description: "列出待办事项（默认按未完成优先、截止日、优先级排序）。可按状态（todo/doing/done/active）、执行人（me/agent）、优先级、关联资产、标签、N 天内截止、关键词筛选。",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["active", ...TODO_STATUSES], description: "active 表示待处理+进行中" },
        assignee: { type: "string", enum: [...TODO_ASSIGNEES], description: "me 或 agent" },
        priority: { type: "string", enum: [...TODO_PRIORITIES] },
        asset_id: { type: "string", description: "筛选关联了某资产 ID 的待办" },
        tag: { type: "string" },
        due_within_days: { type: "number", description: "只看 N 天内截止（含已逾期）的未完成待办" },
        query: { type: "string", description: "关键词搜索（标题、备注、标签、关联资产名）" },
      },
    },
    run: async (api, a) => {
      const qs = new URLSearchParams();
      if (a.status) qs.set("status", String(a.status));
      if (a.assignee) qs.set("assignee", String(a.assignee));
      if (a.priority) qs.set("priority", String(a.priority));
      if (a.asset_id) qs.set("assetId", String(a.asset_id));
      if (a.tag) qs.set("tag", String(a.tag));
      if (a.due_within_days !== undefined) qs.set("dueWithinDays", String(a.due_within_days));
      if (a.query) qs.set("q", String(a.query));
      return api("GET", `/api/todos${qs.toString() ? `?${qs}` : ""}`);
    },
  },
  {
    name: "get_todo",
    description: "查看一条待办的完整内容",
    inputSchema: { type: "object", properties: { id: todoIdProp }, required: ["id"] },
    run: async (api, a) => (await api("GET", `/api/todos/${enc(a.id)}`)).todo,
  },
  {
    name: "create_todo",
    description: "新建一条待办。支持设置优先级、截止日、执行人（me / agent）、关联方寸资产 ID 列表、标签和备注。",
    inputSchema: { type: "object", properties: todoFields, required: ["title"] },
    run: (api, a) => api("POST", "/api/todos", a),
  },
  {
    name: "update_todo",
    description: "更新待办字段（如认领为 doing、改优先级/截止日、补充备注、关联资产或转派给 me/agent）",
    inputSchema: {
      type: "object",
      properties: { id: todoIdProp, patch: { type: "object", properties: todoFields } },
      required: ["id", "patch"],
    },
    run: (api, a) => api("PATCH", `/api/todos/${enc(a.id)}`, a.patch),
  },
  {
    name: "complete_todo",
    description: "将待办标记为已完成（done），可选附带完成结果备注（会追加到原备注末尾）",
    inputSchema: {
      type: "object",
      properties: { id: todoIdProp, note: { type: "string", description: "可选：补充完成结果或结论" } },
      required: ["id"],
    },
    run: (api, a) => api("POST", `/api/todos/${enc(a.id)}/done`, a.note ? { note: a.note } : {}),
  },
  {
    name: "delete_todo",
    description: "删除一条待办",
    inputSchema: { type: "object", properties: { id: todoIdProp }, required: ["id"] },
    run: (api, a) => api("DELETE", `/api/todos/${enc(a.id)}`),
  },

  // ---------- Assets ----------
  {
    name: "list_assets",
    description: "列出资产：置顶在前，其次按到期日排序。可按类型、标签、N 天内到期、只看关注、归档状态筛选。",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: [...ASSET_TYPES] },
        tag: { type: "string" },
        due_within_days: { type: "number" },
        starred_only: { type: "boolean", description: "只列出关注（含置顶）的资产" },
        archived: { type: "string", enum: ["0", "only", "all"], description: "0=只看活跃，only=只看已归档，默认全部" },
      },
    },
    run: async (api, a) => {
      const qs = new URLSearchParams();
      if (a.type) qs.set("type", String(a.type));
      if (a.tag) qs.set("tag", String(a.tag));
      if (a.starred_only) qs.set("starred", "1");
      if (a.archived === "0" || a.archived === "only") qs.set("archived", a.archived);
      const r = await api("GET", `/api/assets${qs.toString() ? `?${qs}` : ""}`);
      let assets: Asset[] = r.assets;
      if (a.due_within_days !== undefined) assets = assets.filter((x) => remindDays(x, r.today) <= Number(a.due_within_days));
      return assets.sort((x, y) => compareAssets(x, y, r.today));
    },
  },
  {
    name: "search_assets",
    description: "全文搜索资产（名称、IP、标签、邮箱、卡号末四位…）",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    run: async (api, a) => (await api("GET", `/api/assets?q=${enc(String(a.query))}`)).assets,
  },
  {
    name: "get_asset",
    description: "查看一项资产的全部字段",
    inputSchema: { type: "object", properties: { id: idProp }, required: ["id"] },
    run: async (api, a) => (await api("GET", `/api/assets/${enc(a.id)}`)).asset,
  },
  {
    name: "create_asset",
    description: "新建资产。可写令牌会生成待审批的变更计划。",
    inputSchema: { type: "object", properties: assetFields, required: ["type", "name"] },
    run: (api, a) => api("POST", "/api/assets", a),
  },
  {
    name: "update_asset",
    description: "修改资产字段（只传要改的字段）",
    inputSchema: { type: "object", properties: { id: idProp, patch: { type: "object", properties: assetFields } }, required: ["id", "patch"] },
    run: (api, a) => api("PATCH", `/api/assets/${enc(a.id)}`, a.patch),
  },
  {
    name: "tag_asset",
    description: "增删资产标签",
    inputSchema: { type: "object", properties: { id: idProp, add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } } }, required: ["id"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/tags`, { add: a.add ?? [], remove: a.remove ?? [] }),
  },
  {
    name: "link_assets",
    description: "建立或取消资产双向关联（例如订阅 ↔ 付款用的支付卡）",
    inputSchema: { type: "object", properties: { id: idProp, to: { type: "array", items: { type: "string" } }, unlink: { type: "boolean" } }, required: ["id", "to"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/link`, { to: a.to, unlink: Boolean(a.unlink) }),
  },
  {
    name: "renew_asset",
    description: "标记资产已续费：到期日推进一个周期并记一条续费记录",
    inputSchema: { type: "object", properties: { id: idProp, amount: { type: "number" }, note: { type: "string" } }, required: ["id"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/renew`, { ...(a.amount !== undefined ? { amount: a.amount } : {}), ...(a.note ? { note: a.note } : {}) }),
  },
  {
    name: "set_focus",
    description: "设置资产关注 / 置顶（一次一项）。",
    inputSchema: { type: "object", properties: { id: idProp, starred: { type: "boolean" }, pinned: { type: "boolean" } }, required: ["id"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/focus`, { ...(typeof a.starred === "boolean" ? { starred: a.starred } : {}), ...(typeof a.pinned === "boolean" ? { pinned: a.pinned } : {}) }),
  },
  {
    name: "archive_asset",
    description: "归档不再续期的资产（保留记录，退出续费提醒和常规统计）",
    inputSchema: { type: "object", properties: { id: idProp }, required: ["id"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/archive`),
  },
  {
    name: "unarchive_asset",
    description: "取消归档资产，恢复到活跃列表",
    inputSchema: { type: "object", properties: { id: idProp }, required: ["id"] },
    run: (api, a) => api("POST", `/api/assets/${enc(a.id)}/unarchive`),
  },
  {
    name: "delete_asset",
    description: "删除资产到回收站（30 天内可恢复）",
    inputSchema: { type: "object", properties: { id: idProp }, required: ["id"] },
    run: (api, a) => api("DELETE", `/api/assets/${enc(a.id)}`),
  },
  {
    name: "doctor",
    description: "检查缺字段、重复、过期未处理、无关联的资产",
    inputSchema: { type: "object", properties: {} },
    run: async (api) => (await api("GET", "/api/doctor")).issues,
  },
  {
    name: "audit_log",
    description: "最近的操作日志",
    inputSchema: { type: "object", properties: { asset_id: { type: "string" }, limit: { type: "number" } } },
    run: async (api, a) => (await api("GET", `/api/audit?limit=${a.limit ?? 30}${a.asset_id ? `&assetId=${enc(a.asset_id)}` : ""}`)).entries,
  },
  {
    name: "undo",
    description: "撤销一条操作日志对应的资产改动",
    inputSchema: { type: "object", properties: { audit_id: { type: "number" } }, required: ["audit_id"] },
    run: (api, a) => api("POST", `/api/audit/${Number(a.audit_id)}/undo`),
  },
  {
    name: "pending_plans",
    description: "列出等待在网页里批准的资产变更计划",
    inputSchema: { type: "object", properties: {} },
    run: async (api) => (await api("GET", "/api/changesets?status=pending")).changesets,
  },
];

async function handleRpc(api: CallApi, msg: RpcReq): Promise<Record<string, unknown> | null> {
  const isNotification = msg.id === undefined;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });

  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fangcun", version: APP_VERSION },
        instructions: "方寸个人资产台账与待办面板。资产价格按实付手填、不换算；支付卡只存末四位。待办支持 assignee=me/agent 和关联 assetIds；可用 list_todos(status='active', assignee='agent') 拉取指派给 Agent 的任务，用 update_todo/complete_todo 推进并记录结果。",
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: SERVER_MCP_TOOLS.map(({ run: _r, ...t }) => t) });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const tool = SERVER_MCP_TOOLS.find((t) => t.name === name);
      if (!tool) return error(-32602, `未知工具 ${name}`);
      try {
        const out = await tool.run(api, (msg.params?.arguments ?? {}) as Record<string, any>);
        return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `错误：${(e as Error).message}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return error(-32601, `method not found: ${msg.method}`);
  }
}

export function mountMcp(app: Hono<any>) {
  const makeApi = (c: Context): CallApi => async (method, path, payload, contentType) => {
    const headers: Record<string, string> = { "x-fangcun": "1" };
    const auth = c.req.header("authorization");
    const cookie = c.req.header("cookie");
    if (auth) headers["authorization"] = auth;
    if (cookie) headers["cookie"] = cookie;
    let bodyInit: string | undefined;
    if (payload !== undefined) {
      headers["content-type"] = contentType ?? "application/json";
      bodyInit = typeof payload === "string" ? payload : JSON.stringify(payload);
    }
    const res = await app.fetch(new Request(`http://mcp.internal${path}`, { method, headers, body: bodyInit }));
    const text = await res.text();
    let parsed: any;
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { error: text }; }
    if (!res.ok) throw new Error(parsed?.error || `HTTP ${res.status}`);
    return parsed;
  };

  app.post("/mcp", async (c) => {
    // Verify authentication upfront using /api/auth/state (Bearer token or session cookie)
    const api = makeApi(c);
    const state = await api("GET", "/api/auth/state").catch(() => null);
    if (!state || (!state.user && !state.token)) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "未认证：请提供 Authorization: Bearer <方寸令牌>" } }, 401);
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    }

    if (Array.isArray(raw)) {
      const replies: Record<string, unknown>[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object" || typeof (item as any).method !== "string") {
          replies.push({ jsonrpc: "2.0", id: (item as any)?.id ?? null, error: { code: -32600, message: "invalid request" } });
          continue;
        }
        const r = await handleRpc(api, item as RpcReq);
        if (r) replies.push(r);
      }
      if (!replies.length) return c.body(null, 202);
      return c.json(replies);
    }

    if (!raw || typeof raw !== "object" || typeof (raw as any).method !== "string") {
      return c.json({ jsonrpc: "2.0", id: (raw as any)?.id ?? null, error: { code: -32600, message: "invalid request" } }, 400);
    }
    const res = await handleRpc(api, raw as RpcReq);
    if (!res) return c.body(null, 202);
    return c.json(res);
  });

  app.get("/mcp", (c) => c.json({ error: "Streamable HTTP MCP endpoint only accepts POST JSON-RPC 2.0 requests" }, 405, { Allow: "POST, DELETE" }));
  app.delete("/mcp", (c) => c.body(null, 204));
}
