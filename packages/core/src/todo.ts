import { isIsoDate } from "./dates";
import { newId, ValidationError } from "./asset";

export const TODO_STATUSES = ["todo", "doing", "done"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export const TODO_STATUS_LABEL: Record<TodoStatus, string> = { todo: "待处理", doing: "进行中", done: "已完成" };

export const TODO_PRIORITIES = ["high", "normal", "low"] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];
export const TODO_PRIORITY_LABEL: Record<TodoPriority, string> = { high: "高", normal: "普通", low: "低" };

export const TODO_ASSIGNEES = ["me", "agent"] as const;
export type TodoAssignee = (typeof TODO_ASSIGNEES)[number];
export const TODO_ASSIGNEE_LABEL: Record<TodoAssignee, string> = { me: "我自己", agent: "Agent" };

export interface Todo {
  id: string;
  title: string;
  note?: string;
  status: TodoStatus;
  priority: TodoPriority;
  dueAt?: string | null;
  assignee: TodoAssignee;
  assetIds: string[];
  tags: string[];
  source?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
}

export type TodoInput = Partial<Omit<Todo, "createdAt" | "updatedAt">> & { title: string };

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
const str = (v: unknown, max = 500) => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s ? s.slice(0, max) : undefined;
};

export function normalizeTodo(input: TodoInput & Partial<Todo>, now = new Date().toISOString()): Todo {
  if (!input || typeof input !== "object") throw new ValidationError("待办数据无效");
  const title = str(input.title, 200);
  if (!title) throw new ValidationError("待办标题不能为空");
  const status = (input.status ?? "todo") as TodoStatus;
  if (!TODO_STATUSES.includes(status)) throw new ValidationError(`未知待办状态 ${String(input.status)}`);
  const priority = (input.priority ?? "normal") as TodoPriority;
  if (!TODO_PRIORITIES.includes(priority)) throw new ValidationError(`未知优先级 ${String(input.priority)}`);
  const assignee = (input.assignee ?? "me") as TodoAssignee;
  if (!TODO_ASSIGNEES.includes(assignee)) throw new ValidationError(`未知执行人 ${String(input.assignee)}`);

  let dueAt: string | null = null;
  if (input.dueAt !== undefined && input.dueAt !== null && input.dueAt !== "") {
    const d = String(input.dueAt).trim();
    if (!isIsoDate(d)) throw new ValidationError(`截止日格式应为 YYYY-MM-DD（收到 ${d}）`);
    dueAt = d;
  }

  const completedAt = status === "done"
    ? (str(input.completedAt, 40) ?? now)
    : null;

  return {
    id: str(input.id, 64) ?? newId("t"),
    title,
    note: str(input.note, 10_000),
    status,
    priority,
    dueAt,
    assignee,
    assetIds: uniq((input.assetIds ?? []).map(String)).slice(0, 30),
    tags: uniq((input.tags ?? []).map(String)).slice(0, 30),
    source: str(input.source, 80),
    createdAt: str(input.createdAt, 40) ?? now,
    updatedAt: now,
    completedAt,
  };
}

export function normalizeTodos(raw: unknown): Todo[] {
  if (!Array.isArray(raw)) return [];
  const out: Todo[] = [];
  for (const x of raw) {
    try {
      const t = x as Partial<Todo>;
      out.push(normalizeTodo(t as TodoInput & Partial<Todo>, t?.updatedAt));
    } catch { /* skip corrupt backup entry */ }
  }
  return out;
}

const PRIO_RANK: Record<TodoPriority, number> = { high: 0, normal: 1, low: 2 };
const STATUS_RANK: Record<TodoStatus, number> = { doing: 0, todo: 1, done: 2 };

export function compareTodos(a: Todo, b: Todo): number {
  const doneDiff = Number(a.status === "done") - Number(b.status === "done");
  if (doneDiff) return doneDiff;
  if (a.status === "done") {
    return (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt);
  }
  // Active: earliest dueAt first (missing dueAt goes after dated items), then priority, then doing before todo, then newest
  const da = a.dueAt ?? "9999-12-31";
  const db = b.dueAt ?? "9999-12-31";
  if (da !== db) return da.localeCompare(db);
  const pr = PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
  if (pr) return pr;
  const sr = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (sr) return sr;
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function isTodoDueOrOverdue(t: Pick<Todo, "status" | "dueAt">, today: string): boolean {
  return t.status !== "done" && Boolean(t.dueAt && t.dueAt <= today);
}

export function searchTodos(list: Todo[], q: string, assetNameById?: Map<string, string>): Todo[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return list;
  return list.filter((t) => {
    const hay = [
      t.id, t.title, t.note, t.source, TODO_ASSIGNEE_LABEL[t.assignee], TODO_STATUS_LABEL[t.status],
      ...t.tags,
      ...t.assetIds.flatMap((id) => [id, assetNameById?.get(id) ?? ""]),
    ].filter(Boolean).join(" ").toLowerCase();
    return terms.every((term) => hay.includes(term.replace(/^#/, "")));
  });
}
