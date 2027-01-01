import { buildAtollView, buildCloudflareView, compareTodos, DEFAULT_SETTINGS, focusPatch, normalizeAsset, normalizeTodo, prefFor, type CpaPref, renewAsset, restoreKomariField, markOverrides, type AtollSnapshot, type AtollView, type CfSection, type CfSectionState, type CfSnapshot, type CfView, type PingState, type Settings, type Todo, type TodoInput } from "@fangcun/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { demoAssets, demoAtollInfo, demoAtollSnapshot, demoCfInfo, demoCfSnapshot, demoCliproxy, demoKomariInfo, demoSettings, demoStatus, DEMO_TODAY } from "../data/mock";
import type { Asset, CliproxyConnection, QuotaAccount, StatusMap } from "../data/types";
import { api, get, post } from "./api";
import { getToday, setToday } from "./fmt";

export interface KomariInfo { url: string; hasKey: boolean; version: string | null; lastSync: string | null; lastError: string | null; nodes: number | null }
export interface AtollInfo {
  enabled: boolean; url: string; hasKey: boolean; lastSync: string | null; lastError: string | null;
  projects: number | null; servers: number | null;
  key: { readOnly: boolean | null; permissions?: string[]; projectScoped?: boolean; checkedAt: string } | null;
}
export interface CfInfo {
  enabled: boolean; hasToken: boolean; hasAccountId: boolean; lastSync: string | null; lastError: string | null;
  token: { kind: "user" | "account"; status: string; expiresOn?: string | null; readOnly: boolean | null; permissions?: string[]; checkedAt: string } | null;
  sections: Record<CfSection, CfSectionState> | null;
  counts: { accounts: number; zones: number; records: number; tunnels: number } | null;
}
export interface Me { username: string; totpEnabled: boolean }

export const isDemo = () => new URLSearchParams(location.search).get("demo") === "1" || import.meta.env.VITE_DEMO === "1";

export type Cpx = { connections: CliproxyConnection[]; accounts: QuotaAccount[]; prefs: CpaPref[] };

type WriteResult = { status: "applied" | "pending" | "unchanged"; assets?: Asset[]; message?: string };

interface Ctx {
  demo: boolean;
  me: Me | null;
  assets: Asset[];
  todos: Todo[];
  settings: Settings;
  status: StatusMap;
  statusAt: string | null;
  /** Whether Komari gave latency data; null until the first status answer. */
  pingState: PingState | null;
  komari: KomariInfo | null;
  atoll: AtollInfo | null;
  atollSnap: AtollSnapshot | null;
  /** Links between assets and Atoll, derived on the fly (never stored on assets). */
  atollView: AtollView;
  reloadAtoll: () => Promise<void>;
  cf: CfInfo | null;
  cfSnap: CfSnapshot | null;
  /** Links between assets and Cloudflare (zones, records, tunnels), derived on the fly; never stored on assets. */
  cfView: CfView;
  reloadCloudflare: () => Promise<void>;
  /** CLIProxyAPI connections (no tokens) and every account they read. */
  cpx: Cpx;
  reloadCliproxy: () => Promise<void>;
  setCpx: (v: Cpx) => void;
  /** 关注 / 绑定 one CLIProxyAPI account (stored in 方寸 only). assetId null unbinds. */
  setCpaPref: (acc: QuotaAccount, patch: { starred?: boolean; assetId?: string | null; member?: string | null }) => Promise<void>;
  loading: boolean;
  backupError: string | null;
  reload: () => Promise<void>;
  reloadTodos: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  createTodo: (input: TodoInput) => Promise<Todo | null>;
  updateTodo: (id: string, patch: Partial<Todo>) => Promise<Todo | null>;
  completeTodo: (id: string, note?: string) => Promise<Todo | null>;
  reopenTodo: (id: string) => Promise<Todo | null>;
  deleteTodo: (id: string) => Promise<void>;
  create: (a: Partial<Asset>) => Promise<Asset | null>;
  update: (id: string, patch: Partial<Asset>) => Promise<Asset | null>;
  renew: (id: string, opts?: { amount?: number; note?: string }) => Promise<void>;
  /** 关注 / 置顶 one asset. 取消关注 also 取消置顶; 置顶 also 关注. */
  setFocus: (id: string, f: { starred?: boolean; pinned?: boolean }) => Promise<void>;
  /** 归档 / 取消归档：永久留档但不再提醒续费或计入循环支出。 */
  archive: (id: string) => Promise<void>;
  unarchive: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  restoreField: (id: string, key: string) => Promise<void>;
  saveSettings: (s: Settings) => Promise<void>;
  toast: (msg: string, tone?: "ok" | "err") => void;
  setMe: (m: Me | null) => void;
}

const C = createContext<Ctx | null>(null);
export const useData = () => {
  const c = useContext(C);
  if (!c) throw new Error("DataProvider missing");
  return c;
};

export function DataProvider({ me: initialMe, children }: { me: Me | null; children: ReactNode }) {
  const demo = isDemo();
  if (demo) setToday(DEMO_TODAY);
  const [me, setMe] = useState<Me | null>(initialMe);
  const [assets, setAssets] = useState<Asset[]>(demo ? demoAssets : []);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [settings, setSettings] = useState<Settings>(demo ? demoSettings : DEFAULT_SETTINGS);
  const [status, setStatus] = useState<StatusMap>(demo ? demoStatus : {});
  const [statusAt, setStatusAt] = useState<string | null>(demo ? demoKomariInfo.lastSync : null);
  const [pingState, setPingState] = useState<PingState | null>(demo ? "ok" : null);
  const [komari, setKomari] = useState<KomariInfo | null>(demo ? demoKomariInfo : null);
  const [atoll, setAtoll] = useState<AtollInfo | null>(demo ? demoAtollInfo : null);
  const [atollSnap, setAtollSnap] = useState<AtollSnapshot | null>(demo ? demoAtollSnapshot : null);
  const [cf, setCf] = useState<CfInfo | null>(demo ? demoCfInfo : null);
  const [cfSnap, setCfSnap] = useState<CfSnapshot | null>(demo ? demoCfSnapshot : null);
  const [cpx, setCpxRaw] = useState<Cpx>(demo ? demoCliproxy : { connections: [], accounts: [], prefs: [] });
  const setCpx = useCallback((v: Cpx) => setCpxRaw({ ...v, prefs: v.prefs ?? [] }), []);
  const [loading, setLoading] = useState(!demo);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<{ id: number; msg: string; tone: "ok" | "err" }[]>([]);

  const toast = useCallback((msg: string, tone: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "err" ? 6000 : 3500);
  }, []);

  const reloadAtoll = useCallback(async () => {
    if (demo) return;
    const [i, s] = await Promise.all([
      get<AtollInfo>("/api/atoll/info").catch(() => null),
      get<{ snapshot: AtollSnapshot | null }>("/api/atoll/snapshot").catch(() => null),
    ]);
    setAtoll(i);
    setAtollSnap(s?.snapshot ?? null);
  }, [demo]);

  const reloadCloudflare = useCallback(async () => {
    if (demo) return;
    const [i, s] = await Promise.all([
      get<CfInfo>("/api/cloudflare/info").catch(() => null),
      get<{ snapshot: CfSnapshot | null }>("/api/cloudflare/snapshot").catch(() => null),
    ]);
    setCf(i);
    setCfSnap(s?.snapshot ?? null);
  }, [demo]);

  const reloadCliproxy = useCallback(async () => {
    if (demo) return;
    const r = await get<Cpx>("/api/cliproxyapi").catch(() => null);
    if (r) setCpx(r);
  }, [demo, setCpx]);

  const setCpaPref = useCallback(async (acc: QuotaAccount, patch: { starred?: boolean; assetId?: string | null; member?: string | null }) => {
    const cur = prefFor(acc, cpx.prefs);
    const next: CpaPref = { connectionId: acc.connectionId, accountId: acc.id, provider: acc.provider, ...(acc.email ? { email: acc.email } : {}),
      starred: patch.starred ?? cur?.starred ?? false,
      assetId: patch.assetId !== undefined ? patch.assetId : cur?.assetId ?? null,
      member: patch.assetId !== undefined ? (patch.assetId ? patch.member ?? null : null) : cur?.member ?? null };
    const others = cpx.prefs.filter((p) => p !== cur);
    const optimistic = next.starred || next.assetId ? [...others, next] : others;
    setCpxRaw((c) => ({ ...c, prefs: optimistic }));
    if (demo) return;
    try {
      const r = await api<{ prefs: CpaPref[] }>("PUT", `/api/cliproxyapi/accounts/${encodeURIComponent(acc.connectionId)}/${encodeURIComponent(acc.id)}`, patch);
      setCpxRaw((c) => ({ ...c, prefs: r.prefs }));
    } catch (e) {
      toast((e as Error).message, "err");
      setCpxRaw((c) => ({ ...c, prefs: cpx.prefs }));
    }
  }, [demo, cpx.prefs, toast]);

  const reloadTodos = useCallback(async () => {
    if (demo) return;
    const r = await get<{ todos: Todo[] }>("/api/todos").catch(() => null);
    if (r) setTodos(r.todos);
  }, [demo]);

  const reload = useCallback(async () => {
    if (demo) return;
    reloadAtoll().catch(() => {});
    reloadCliproxy().catch(() => {});
    reloadCloudflare().catch(() => {});
    const [a, t, s, k, b] = await Promise.all([
      get<{ assets: Asset[]; today: string }>("/api/assets"),
      get<{ todos: Todo[] }>("/api/todos").catch(() => ({ todos: [] })),
      get<{ settings: Settings }>("/api/settings"),
      get<KomariInfo>("/api/komari/info").catch(() => null),
      get<{ lastError: string | null }>("/api/backup/status").catch(() => null),
    ]);
    setToday(a.today);
    setAssets(a.assets);
    setTodos(t.todos);
    setSettings(s.settings);
    setKomari(k);
    setBackupError(b?.lastError ?? null);
    setLoading(false);
  }, [demo, reloadAtoll, reloadCloudflare, reloadCliproxy]);

  const refreshStatus = useCallback(async () => {
    if (demo) return;
    if (!assets.some((a) => !a.archivedAt && a.komari)) return;
    try {
      const r = await get<{ at: string; nodes: StatusMap; ping?: PingState | null }>("/api/komari/status");
      setStatus(r.nodes);
      setStatusAt(r.at);
      setPingState(r.ping ?? null);
    } catch { /* probe unreachable: keep last values */ }
  }, [demo, assets]);

  useEffect(() => { reload().catch((e) => { toast(e.message, "err"); setLoading(false); }); }, [reload, toast]);

  const applyResult = useCallback((r: WriteResult) => {
    if (r.status === "pending") { toast(r.message ?? "已生成变更计划，等待批准"); return null; }
    if (r.assets?.length) {
      setAssets((list) => {
        const next = [...list];
        for (const a of r.assets!) {
          const i = next.findIndex((x) => x.id === a.id);
          if (a.deletedAt) { if (i >= 0) next.splice(i, 1); }
          else if (i >= 0) next[i] = a;
          else next.push(a);
        }
        return next;
      });
      return r.assets[0];
    }
    return null;
  }, [toast]);

  // ---- demo mode: same operations, in memory ----
  const demoPut = (a: Asset) => { setAssets((l) => (l.some((x) => x.id === a.id) ? l.map((x) => (x.id === a.id ? a : x)) : [...l, a])); return a; };

  const create = useCallback(async (input: Partial<Asset>) => {
    if (demo) return demoPut(normalizeAsset(input as Asset));
    return applyResult(await post<WriteResult>("/api/assets", input));
  }, [demo, applyResult]);

  const update = useCallback(async (id: string, patch: Partial<Asset>) => {
    if (demo) {
      const before = assets.find((a) => a.id === id)!;
      return demoPut(markOverrides(before, normalizeAsset({ ...before, ...focusPatch(patch) } as Asset), demoSettings.komari) as Asset);
    }
    return applyResult(await api<WriteResult>("PATCH", `/api/assets/${encodeURIComponent(id)}`, patch));
  }, [demo, assets, applyResult]);

  const renew = useCallback(async (id: string, opts: { amount?: number; note?: string } = {}) => {
    if (demo) { demoPut(renewAsset(assets.find((a) => a.id === id)!, getToday(), opts)); toast("已标记续费"); return; }
    const r = applyResult(await post<WriteResult>(`/api/assets/${encodeURIComponent(id)}/renew`, opts));
    if (r) toast(`已续费，下次到期 ${r.expiresAt ?? "长期"}`);
  }, [demo, assets, applyResult, toast]);

  const setFocus = useCallback(async (id: string, f: { starred?: boolean; pinned?: boolean }) => {
    const before = assets.find((a) => a.id === id);
    if (demo) { if (before) demoPut(normalizeAsset({ ...before, ...focusPatch(f) } as Asset) as Asset); return; }
    try {
      applyResult(await post<WriteResult>(`/api/assets/${encodeURIComponent(id)}/focus`, f));
    } catch (e) { toast((e as Error).message, "err"); }
  }, [demo, assets, applyResult, toast]);

  const archive = useCallback(async (id: string) => {
    const before = assets.find((a) => a.id === id);
    if (demo) { if (before) demoPut({ ...before, archivedAt: new Date().toISOString() }); toast("已归档，不再提醒续费"); return; }
    try {
      const r = applyResult(await post<WriteResult>(`/api/assets/${encodeURIComponent(id)}/archive`));
      if (r) toast("已归档，不再提醒续费");
    } catch (e) { toast((e as Error).message, "err"); }
  }, [demo, assets, applyResult, toast]);

  const unarchive = useCallback(async (id: string) => {
    const before = assets.find((a) => a.id === id);
    if (demo) { if (before) demoPut({ ...before, archivedAt: null }); toast("已取消归档"); return; }
    try {
      const r = applyResult(await post<WriteResult>(`/api/assets/${encodeURIComponent(id)}/unarchive`));
      if (r) toast("已取消归档");
    } catch (e) { toast((e as Error).message, "err"); }
  }, [demo, assets, applyResult, toast]);

  const remove = useCallback(async (id: string) => {
    if (demo) { setAssets((l) => l.filter((a) => a.id !== id)); toast("已移到回收站"); return; }
    await api<WriteResult>("DELETE", `/api/assets/${encodeURIComponent(id)}`);
    setAssets((l) => l.filter((a) => a.id !== id));
    toast("已移到回收站，30 天内可恢复");
  }, [demo, toast]);

  const restoreField = useCallback(async (id: string, key: string) => {
    if (demo) { demoPut(restoreKomariField(assets.find((a) => a.id === id)!, key) as Asset); return; }
    applyResult(await post<WriteResult>(`/api/assets/${encodeURIComponent(id)}/komari/restore`, { key }));
    toast("已恢复为 Komari 的值");
  }, [demo, assets, applyResult, toast]);

  const upsertTodoState = useCallback((t: Todo) => {
    setTodos((list) => {
      const next = list.some((x) => x.id === t.id) ? list.map((x) => (x.id === t.id ? t : x)) : [...list, t];
      return next.sort(compareTodos);
    });
    return t;
  }, []);

  const createTodo = useCallback(async (input: TodoInput) => {
    if (demo) {
      const t = upsertTodoState(normalizeTodo({ ...input, source: "web" }));
      toast("已添加待办");
      return t;
    }
    try {
      const r = await post<{ todo: Todo }>("/api/todos", input);
      toast("已添加待办");
      return upsertTodoState(r.todo);
    } catch (e) {
      toast((e as Error).message, "err");
      return null;
    }
  }, [demo, upsertTodoState, toast]);

  const updateTodo = useCallback(async (id: string, patch: Partial<Todo>) => {
    if (demo) {
      const before = todos.find((x) => x.id === id);
      if (!before) return null;
      return upsertTodoState(normalizeTodo({ ...before, ...patch, id: before.id, createdAt: before.createdAt }));
    }
    try {
      const r = await api<{ todo: Todo }>("PATCH", `/api/todos/${encodeURIComponent(id)}`, patch);
      return upsertTodoState(r.todo);
    } catch (e) {
      toast((e as Error).message, "err");
      return null;
    }
  }, [demo, todos, upsertTodoState, toast]);

  const completeTodo = useCallback(async (id: string, note?: string) => {
    if (demo) {
      const before = todos.find((x) => x.id === id);
      if (!before) return null;
      const mergedNote = note?.trim() ? (before.note ? `${before.note}\n\n${note.trim()}` : note.trim()) : before.note;
      const t = upsertTodoState(normalizeTodo({ ...before, status: "done", note: mergedNote }));
      toast("已完成待办");
      return t;
    }
    try {
      const r = await post<{ todo: Todo }>(`/api/todos/${encodeURIComponent(id)}/done`, note ? { note } : {});
      toast("已完成待办");
      return upsertTodoState(r.todo);
    } catch (e) {
      toast((e as Error).message, "err");
      return null;
    }
  }, [demo, todos, upsertTodoState, toast]);

  const reopenTodo = useCallback(async (id: string) => {
    if (demo) {
      const before = todos.find((x) => x.id === id);
      if (!before) return null;
      const t = upsertTodoState(normalizeTodo({ ...before, status: "todo", completedAt: null }));
      toast("已重开待办");
      return t;
    }
    try {
      const r = await post<{ todo: Todo }>(`/api/todos/${encodeURIComponent(id)}/reopen`);
      toast("已重开待办");
      return upsertTodoState(r.todo);
    } catch (e) {
      toast((e as Error).message, "err");
      return null;
    }
  }, [demo, todos, upsertTodoState, toast]);

  const deleteTodo = useCallback(async (id: string) => {
    if (demo) {
      setTodos((list) => list.filter((x) => x.id !== id));
      toast("已删除待办");
      return;
    }
    try {
      await api("DELETE", `/api/todos/${encodeURIComponent(id)}`);
      setTodos((list) => list.filter((x) => x.id !== id));
      toast("已删除待办");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }, [demo, toast]);

  const saveSettings = useCallback(async (s: Settings) => {
    if (demo) { setSettings(s); return; }
    const r = await api<{ settings: Settings }>("PUT", "/api/settings", s);
    setSettings(r.settings);
    toast("设置已保存");
  }, [demo, toast]);

  const atollView = useMemo(() => buildAtollView(assets, settings.atoll.enabled ? atollSnap : null), [assets, atollSnap, settings.atoll.enabled]);
  const cfView = useMemo(() => buildCloudflareView(assets, settings.cloudflare.enabled ? cfSnap : null, atollView), [assets, cfSnap, settings.cloudflare.enabled, atollView]);

  const value = useMemo<Ctx>(() => ({
    demo, me, assets, todos, settings, status, statusAt, pingState, komari, atoll, atollSnap, atollView, reloadAtoll, cf, cfSnap, cfView, reloadCloudflare, cpx, reloadCliproxy, setCpx, setCpaPref, loading, backupError, reload, reloadTodos, refreshStatus,
    create, update, renew, setFocus, archive, unarchive, remove, restoreField, createTodo, updateTodo, completeTodo, reopenTodo, deleteTodo, saveSettings, toast, setMe,
  }), [demo, me, assets, todos, settings, status, statusAt, pingState, komari, atoll, atollSnap, atollView, reloadAtoll, cf, cfSnap, cfView, reloadCloudflare, cpx, reloadCliproxy, setCpx, setCpaPref, loading, backupError, reload, reloadTodos, refreshStatus, create, update, renew, setFocus, archive, unarchive, remove, restoreField, createTodo, updateTodo, completeTodo, reopenTodo, deleteTodo, saveSettings, toast]);

  return (
    <C.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-5 bottom-5 z-[60] flex flex-col items-end gap-2 max-md:bottom-18 max-md:right-3 max-md:left-3">
        {toasts.map((t) => (
          <button key={t.id} type="button" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
            className={`fc-animate-toast pointer-events-auto flex max-w-[420px] cursor-pointer items-center gap-2 rounded-md px-3.5 py-2.5 text-left text-[13px] font-medium shadow-lg transition-opacity hover:opacity-90 ${t.tone === "err" ? "bg-crit text-white" : "bg-ink text-bg"}`}>
            <span className={`size-1.5 shrink-0 rounded-full ${t.tone === "err" ? "bg-white" : "bg-ok"}`} />
            <span>{t.msg}</span>
          </button>
        ))}
      </div>
    </C.Provider>
  );
}

/** Components showing live node data call this while mounted: 10-second polling while the tab is visible. */
export function useLiveStatus() {
  const { refreshStatus } = useData();
  const ref = useRef(refreshStatus);
  ref.current = refreshStatus;
  useEffect(() => {
    ref.current();
    const t = setInterval(() => { if (document.visibilityState === "visible") ref.current(); }, 10_000);
    return () => clearInterval(t);
  }, []);
}
