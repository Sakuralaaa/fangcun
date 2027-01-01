import {
  addDays, daysUntil, searchTodos, TODO_PRIORITY_LABEL,
  type Todo, type TodoAssignee, type TodoPriority, type TodoStatus,
} from "@fangcun/core";
import clsx from "clsx";
import {
  ArrowRight, Bot, Calendar, Check, CheckCircle2, Circle, Columns3, Copy,
  Flag, Link2, List, Play, Plus, RotateCcw, Search, Trash2, User, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Asset } from "../data/types";
import { getToday, ymd } from "../lib/fmt";
import { useData } from "../lib/store";
import { Button, Field, Modal, Pill, SegmentedControl, Select, TextArea, TextInput, TypeIcon } from "./ui";

type ViewMode = "board" | "list";
type AssigneeFilter = "all" | TodoAssignee;
type PriorityFilter = "all" | TodoPriority;

const VIEW_KEY = "fc-todo-view";

const COLUMNS: { id: TodoStatus; title: string; dot: string; empty: string }[] = [
  { id: "todo", title: "待处理", dot: "bg-subtle", empty: "暂无待处理任务" },
  { id: "doing", title: "进行中", dot: "bg-accent", empty: "把正在做的任务拖到这里" },
  { id: "done", title: "已完成", dot: "bg-ok", empty: "完成的待办会收在这里" },
];

export function Todos({
  onSelectAsset,
  onNav,
  autoCreate,
  onAutoCreateHandled,
}: {
  onSelectAsset: (id: string) => void;
  onNav: (path: string) => void;
  autoCreate?: boolean;
  onAutoCreateHandled?: () => void;
}) {
  const { assets, todos, createTodo, updateTodo, completeTodo, reopenTodo, deleteTodo } = useData();
  const today = getToday();

  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board"));
  const [assigneeFilter, setAssigneeFilter] = useState<AssigneeFilter>("all");
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [q, setQ] = useState("");
  const [showDoneInList, setShowDoneInList] = useState(false);

  // Quick-add state
  const [quickTitle, setQuickTitle] = useState("");
  const [quickAssignee, setQuickAssignee] = useState<TodoAssignee>("me");
  const [quickPriority, setQuickPriority] = useState<TodoPriority>("normal");
  const [quickDue, setQuickDue] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);

  // Modals & Drag
  const [editing, setEditing] = useState<{ todo?: Todo; presetAssetIds?: string[] } | null>(null);
  const [agentGuideOpen, setAgentGuideOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TodoStatus | null>(null);

  useEffect(() => {
    if (autoCreate) {
      setEditing({});
      onAutoCreateHandled?.();
    }
  }, [autoCreate, onAutoCreateHandled]);

  const setViewPersisted = (v: ViewMode) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ }
  };

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const assetNameMap = useMemo(() => new Map(assets.map((a) => [a.id, a.name])), [assets]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const t of todos) for (const tag of t.tags) s.add(tag);
    return [...s].sort();
  }, [todos]);

  const counts = useMemo(() => {
    let todo = 0, doing = 0, done = 0, agentActive = 0, overdue = 0;
    for (const t of todos) {
      if (t.status === "todo") todo++;
      else if (t.status === "doing") doing++;
      else done++;
      if (t.status !== "done" && t.assignee === "agent") agentActive++;
      if (t.status !== "done" && t.dueAt && t.dueAt < today) overdue++;
    }
    return { todo, doing, done, active: todo + doing, agentActive, overdue };
  }, [todos, today]);

  const filtered = useMemo(() => {
    let list = todos;
    if (assigneeFilter !== "all") list = list.filter((t) => t.assignee === assigneeFilter);
    if (priorityFilter !== "all") list = list.filter((t) => t.priority === priorityFilter);
    if (tagFilter !== "all") list = list.filter((t) => t.tags.includes(tagFilter));
    if (q.trim()) list = searchTodos(list, q.trim(), assetNameMap);
    return list;
  }, [todos, assigneeFilter, priorityFilter, tagFilter, q, assetNameMap]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = quickTitle.trim();
    if (!title || quickBusy) return;
    setQuickBusy(true);
    const created = await createTodo({
      title,
      assignee: quickAssignee,
      priority: quickPriority,
      dueAt: quickDue || null,
    });
    setQuickBusy(false);
    if (created) {
      setQuickTitle("");
      setQuickDue("");
      setQuickPriority("normal");
    }
  };

  const moveStatus = async (todo: Todo, target: TodoStatus) => {
    if (todo.status === target) return;
    if (target === "done") await completeTodo(todo.id);
    else if (todo.status === "done" && target === "todo") await reopenTodo(todo.id);
    else await updateTodo(todo.id, { status: target });
  };

  const onDropCol = async (col: TodoStatus) => {
    const id = dragId;
    setDragId(null);
    setDragOverCol(null);
    if (!id) return;
    const t = todos.find((x) => x.id === id);
    if (t) await moveStatus(t, col);
  };

  // List view groupings
  const listGroups = useMemo(() => {
    const overdue: Todo[] = [];
    const dueToday: Todo[] = [];
    const planned: Todo[] = [];
    const undated: Todo[] = [];
    const done: Todo[] = [];
    for (const t of filtered) {
      if (t.status === "done") { done.push(t); continue; }
      if (!t.dueAt) undated.push(t);
      else if (t.dueAt < today) overdue.push(t);
      else if (t.dueAt === today) dueToday.push(t);
      else planned.push(t);
    }
    return { overdue, dueToday, planned, undated, done };
  }, [filtered, today]);

  const hasFilter = assigneeFilter !== "all" || priorityFilter !== "all" || tagFilter !== "all" || q.trim() !== "";

  return (
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="page flex flex-col gap-4">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div>
            <h1 className="text-[24px] font-bold tracking-tight max-md:text-[21px]">待办面板</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted tnum">
              <span>{counts.todo} 待处理</span>
              <span className="text-subtle">·</span>
              <span>{counts.doing} 进行中</span>
              {counts.agentActive > 0 && (
                <>
                  <span className="text-subtle">·</span>
                  <span className="inline-flex items-center gap-1 font-medium text-accent"><Bot size={12} />{counts.agentActive} 交给 Agent</span>
                </>
              )}
              {counts.overdue > 0 && (
                <>
                  <span className="text-subtle">·</span>
                  <span className="font-medium text-crit">{counts.overdue} 已逾期</span>
                </>
              )}
              <span className="text-subtle">·</span>
              <span>{counts.done} 已完成</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              size="sm"
              value={view}
              onChange={setViewPersisted}
              options={[
                { value: "board", label: <span className="inline-flex items-center gap-1.5"><Columns3 size={13} />看板</span> },
                { value: "list", label: <span className="inline-flex items-center gap-1.5"><List size={13} />清单</span> },
              ]}
            />
            <Button icon={<Bot size={14} />} onClick={() => setAgentGuideOpen(true)}>Agent 接入</Button>
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setEditing({})}>新建待办</Button>
          </div>
        </div>

        {/* Quick-Add Bar */}
        <form onSubmit={handleQuickAdd} className="surface-card flex flex-wrap items-center gap-2 px-3 py-2.5">
          <Plus size={16} className="ml-1 shrink-0 text-subtle" />
          <input
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            placeholder="快速记一条待办… 例如：排查新加坡节点延迟、给 Bybit 充值（回车保存）"
            className="h-8 min-w-[200px] flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-subtle"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setQuickAssignee((a) => (a === "me" ? "agent" : "me"))}
              title="切换执行人：我自己 / 交给 Agent"
              className={clsx(
                "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border px-2 text-xs font-medium transition-colors",
                quickAssignee === "agent"
                  ? "border-accent/35 bg-accent-soft text-accent"
                  : "border-line bg-field text-muted hover:text-ink",
              )}
            >
              {quickAssignee === "agent" ? <Bot size={13} /> : <User size={13} />}
              <span>{quickAssignee === "agent" ? "交给 Agent" : "我自己"}</span>
            </button>

            <button
              type="button"
              onClick={() => setQuickPriority((p) => (p === "normal" ? "high" : p === "high" ? "low" : "normal"))}
              title="点击切换优先级"
              className={clsx(
                "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border px-2 text-xs font-medium transition-colors",
                quickPriority === "high"
                  ? "border-crit/30 bg-crit-soft text-crit"
                  : quickPriority === "low"
                    ? "border-line bg-field text-subtle"
                    : "border-line bg-field text-muted hover:text-ink",
              )}
            >
              <Flag size={12} />
              <span>{TODO_PRIORITY_LABEL[quickPriority]}优先</span>
            </button>

            <label className="relative inline-flex h-7 items-center gap-1 rounded-[7px] border border-line bg-field px-2 text-xs text-muted hover:text-ink">
              <Calendar size={12} className="shrink-0" />
              <input
                type="date"
                value={quickDue}
                onChange={(e) => setQuickDue(e.target.value)}
                aria-label="截止日期"
                className="w-[106px] cursor-pointer bg-transparent text-xs text-ink outline-none tnum"
              />
            </label>

            <Button type="submit" variant="primary" className="h-7 px-3 text-xs" disabled={!quickTitle.trim() || quickBusy}>
              添加
            </Button>
          </div>
        </form>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-[9px] border border-line bg-panel p-0.5">
            {(
              [
                ["all", `全部 ${todos.length}`],
                ["me", "我自己"],
                ["agent", `交给 Agent${counts.agentActive ? ` · ${counts.agentActive}` : ""}`],
              ] as [AssigneeFilter, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setAssigneeFilter(k)}
                className={clsx(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-xs transition-colors",
                  assigneeFilter === k ? "bg-field font-semibold text-ink" : "text-muted hover:text-ink",
                )}
              >
                {k === "agent" && <Bot size={12} className={assigneeFilter === k ? "text-accent" : ""} />}
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setPriorityFilter((p) => (p === "high" ? "all" : "high"))}
            className={clsx(
              "inline-flex h-8 cursor-pointer items-center gap-1 rounded-sm border px-2.5 text-xs font-medium transition-colors",
              priorityFilter === "high"
                ? "border-crit/35 bg-crit-soft text-crit"
                : "border-line bg-panel text-muted hover:bg-field hover:text-ink",
            )}
          >
            <Flag size={12} />只看高优先
          </button>

          {allTags.length > 0 && (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              aria-label="按标签筛选"
              className="h-8 rounded-sm border border-line bg-panel px-2.5 text-xs text-ink outline-none hover:bg-field"
            >
              <option value="all">全部标签</option>
              {allTags.map((t) => <option key={t} value={t}>#{t}</option>)}
            </select>
          )}

          <div className="relative ml-auto flex h-8 min-w-[180px] flex-1 items-center sm:max-w-[260px]">
            <Search size={14} className="pointer-events-none absolute left-2.5 text-subtle" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索待办、标签或关联资产…"
              className="h-8 w-full rounded-sm border border-line bg-panel pr-7 pl-8 text-xs text-ink outline-none placeholder:text-subtle focus:border-ink/40"
            />
            {q && (
              <button type="button" onClick={() => setQ("")} className="absolute right-2 cursor-pointer text-subtle hover:text-ink" aria-label="清空搜索">
                <X size={13} />
              </button>
            )}
          </div>

          {hasFilter && (
            <button
              type="button"
              onClick={() => { setAssigneeFilter("all"); setPriorityFilter("all"); setTagFilter("all"); setQ(""); }}
              className="cursor-pointer text-xs text-muted hover:text-ink"
            >
              重置筛选
            </button>
          )}
        </div>

        {/* Content: Kanban Board or List */}
        {view === "board" ? (
          <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-3">
            {COLUMNS.map((col) => {
              const items = filtered.filter((t) => t.status === col.id);
              const isOver = dragOverCol === col.id;
              return (
                <section
                  key={col.id}
                  onDragOver={(e) => { e.preventDefault(); if (dragOverCol !== col.id) setDragOverCol(col.id); }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverCol(null); }}
                  onDrop={() => void onDropCol(col.id)}
                  className={clsx(
                    "surface-card flex min-h-[260px] flex-col overflow-hidden transition-shadow",
                    isOver && "ring-2 ring-accent/45",
                  )}
                >
                  <header className="flex h-11 shrink-0 items-center justify-between border-b border-line px-4">
                    <div className="flex items-center gap-2">
                      <span className={clsx("size-2 rounded-full", col.dot)} />
                      <h2 className="text-[13.5px] font-semibold">{col.title}</h2>
                      <span className="rounded-full bg-field px-2 py-0.5 text-[11px] font-medium text-muted tnum">{items.length}</span>
                    </div>
                    {col.id !== "done" && (
                      <button
                        type="button"
                        onClick={() => setEditing({ todo: { status: col.id } as Todo })}
                        title={`在「${col.title}」新建待办`}
                        className="grid size-6 cursor-pointer place-items-center rounded-[6px] text-subtle transition-colors hover:bg-field hover:text-ink"
                      >
                        <Plus size={14} />
                      </button>
                    )}
                  </header>

                  <div className="flex flex-1 flex-col gap-2.5 p-3">
                    {items.length ? items.map((t) => (
                      <TodoBoardCard
                        key={t.id}
                        todo={t}
                        today={today}
                        assetMap={assetMap}
                        dragging={dragId === t.id}
                        onDragStart={() => setDragId(t.id)}
                        onDragEnd={() => { setDragId(null); setDragOverCol(null); }}
                        onEdit={() => setEditing({ todo: t })}
                        onMove={(s) => void moveStatus(t, s)}
                        onSelectAsset={onSelectAsset}
                      />
                    )) : (
                      <div className="grid flex-1 place-items-center py-8 text-center text-xs text-subtle">
                        {col.empty}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {listGroups.overdue.length > 0 && (
              <ListGroup
                title="已逾期"
                dot="bg-crit"
                tone="crit"
                items={listGroups.overdue}
                today={today}
                assetMap={assetMap}
                onEdit={(t) => setEditing({ todo: t })}
                onMove={moveStatus}
                onSelectAsset={onSelectAsset}
              />
            )}
            {listGroups.dueToday.length > 0 && (
              <ListGroup
                title="今天"
                dot="bg-spark"
                tone="warn"
                items={listGroups.dueToday}
                today={today}
                assetMap={assetMap}
                onEdit={(t) => setEditing({ todo: t })}
                onMove={moveStatus}
                onSelectAsset={onSelectAsset}
              />
            )}
            {listGroups.planned.length > 0 && (
              <ListGroup
                title="计划中"
                dot="bg-accent"
                items={listGroups.planned}
                today={today}
                assetMap={assetMap}
                onEdit={(t) => setEditing({ todo: t })}
                onMove={moveStatus}
                onSelectAsset={onSelectAsset}
              />
            )}
            {listGroups.undated.length > 0 && (
              <ListGroup
                title="随时可做"
                dot="bg-subtle"
                items={listGroups.undated}
                today={today}
                assetMap={assetMap}
                onEdit={(t) => setEditing({ todo: t })}
                onMove={moveStatus}
                onSelectAsset={onSelectAsset}
              />
            )}
            {listGroups.overdue.length === 0 && listGroups.dueToday.length === 0 && listGroups.planned.length === 0 && listGroups.undated.length === 0 && (
              <div className="surface-card grid place-items-center py-12 text-[13px] text-muted">
                {hasFilter ? "没有符合筛选条件的未完成待办" : "太棒了，当前没有未完成的待办"}
              </div>
            )}
            {listGroups.done.length > 0 && (
              <section className="surface-card overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowDoneInList((v) => !v)}
                  className="flex h-10 w-full cursor-pointer items-center justify-between px-4 text-left text-xs font-medium text-muted transition-colors hover:bg-field/50"
                >
                  <span className="flex items-center gap-2">
                    <span className="size-2 rounded-full bg-ok" />
                    已完成 <span className="text-subtle tnum">{listGroups.done.length}</span>
                  </span>
                  <span>{showDoneInList ? "收起" : "展开"}</span>
                </button>
                {showDoneInList && (
                  <div className="divide-y divide-line border-t border-line">
                    {listGroups.done.map((t) => (
                      <TodoListRow
                        key={t.id}
                        todo={t}
                        today={today}
                        assetMap={assetMap}
                        onEdit={() => setEditing({ todo: t })}
                        onMove={(s) => void moveStatus(t, s)}
                        onSelectAsset={onSelectAsset}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>

      {editing && (
        <TodoModal
          todo={editing.todo?.id ? editing.todo : undefined}
          defaultStatus={editing.todo?.status}
          defaultAssetIds={editing.presetAssetIds}
          onClose={() => setEditing(null)}
          onDelete={editing.todo?.id ? async () => { await deleteTodo(editing.todo!.id); setEditing(null); } : undefined}
        />
      )}

      {agentGuideOpen && (
        <AgentGuideModal
          onClose={() => setAgentGuideOpen(false)}
          onOpenTokens={() => { setAgentGuideOpen(false); onNav("/settings/tokens"); }}
        />
      )}
    </main>
  );
}

function TodoBoardCard({
  todo: t,
  today,
  assetMap,
  dragging,
  onDragStart,
  onDragEnd,
  onEdit,
  onMove,
  onSelectAsset,
}: {
  todo: Todo;
  today: string;
  assetMap: Map<string, Asset>;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onEdit: () => void;
  onMove: (s: TodoStatus) => void;
  onSelectAsset: (id: string) => void;
}) {
  const done = t.status === "done";
  const linked = t.assetIds.map((id) => assetMap.get(id)).filter(Boolean) as Asset[];
  const dueBadge = todoDueBadge(t, today);

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onEdit}
      className={clsx(
        "group cursor-pointer rounded-[10px] border border-line bg-bg/65 p-3 transition-[border-color,background-color,opacity,transform] hover:border-ink/25 hover:bg-panel",
        dragging && "opacity-45",
        done && "opacity-75",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onMove(done ? "todo" : "done"); }}
          title={done ? "重开待办" : "标记已完成"}
          aria-label={done ? "重开待办" : "标记已完成"}
          className={clsx(
            "mt-0.5 grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full border transition-colors",
            done
              ? "border-ok bg-ok text-white"
              : t.status === "doing"
                ? "border-accent text-accent hover:bg-accent-soft"
                : "border-muted/60 text-transparent hover:border-ink hover:text-ink/40",
          )}
        >
          <Check size={11} strokeWidth={2.8} />
        </button>

        <div className="min-w-0 flex-1">
          <div className={clsx("text-[13.5px] leading-snug font-medium break-words", done && "text-muted line-through")}>
            {t.title}
          </div>
          {t.note && (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{t.note}</p>
          )}
        </div>
      </div>

      {/* Meta badges */}
      {(t.priority !== "normal" || dueBadge || t.assignee === "agent" || linked.length > 0 || t.tags.length > 0) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-[26px]">
          {t.assignee === "agent" && (
            <span className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-accent-soft px-1.5 text-[11px] font-semibold text-accent">
              <Bot size={11} />Agent
            </span>
          )}
          {t.priority === "high" && !done && (
            <span className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-crit-soft px-1.5 text-[11px] font-semibold text-crit">
              <Flag size={10} />高优先
            </span>
          )}
          {t.priority === "low" && !done && (
            <span className="inline-flex h-5 items-center rounded-[5px] bg-field px-1.5 text-[11px] text-subtle">低优先</span>
          )}
          {dueBadge && (
            <span
              className={clsx(
                "inline-flex h-5 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium tnum",
                dueBadge.tone === "crit" ? "bg-crit-soft text-crit" : dueBadge.tone === "warn" ? "bg-warn-soft text-warn" : "bg-field text-muted",
              )}
              title={t.dueAt ? ymd(t.dueAt) : undefined}
            >
              <Calendar size={10} />{dueBadge.text}
            </span>
          )}
          {linked.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={(e) => { e.stopPropagation(); onSelectAsset(a.id); }}
              title={`查看关联资产「${a.name}」`}
              className="inline-flex h-5 max-w-[160px] cursor-pointer items-center gap-1 rounded-[5px] border border-line bg-panel px-1.5 text-[11px] text-ink transition-colors hover:bg-field"
            >
              <Link2 size={10} className="shrink-0 text-subtle" />
              <span className="truncate">{a.name}</span>
            </button>
          ))}
          {t.tags.map((tag) => (
            <span key={tag} className="inline-flex h-5 items-center rounded-[5px] bg-field px-1.5 text-[11px] text-subtle">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {/* Footer quick transitions */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/70 pt-2 pl-[26px] text-[11px] text-subtle">
        <span className="truncate">
          {t.source && t.source !== "web" ? t.source : done && t.completedAt ? `${ymd(t.completedAt)} 完成` : ymd(t.createdAt)}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {t.status === "todo" && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onMove("doing"); }}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium text-muted transition-colors hover:bg-field hover:text-ink"
            >
              <Play size={10} />开始
            </button>
          )}
          {t.status === "doing" && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onMove("done"); }}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] bg-ok-soft px-2 text-[11.5px] font-medium text-ok transition-colors hover:brightness-95"
            >
              <Check size={11} />完成
            </button>
          )}
          {t.status === "done" && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onMove("todo"); }}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium text-muted transition-colors hover:bg-field hover:text-ink"
            >
              <RotateCcw size={10} />重开
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ListGroup({
  title,
  dot,
  tone,
  items,
  today,
  assetMap,
  onEdit,
  onMove,
  onSelectAsset,
}: {
  title: string;
  dot: string;
  tone?: "crit" | "warn";
  items: Todo[];
  today: string;
  assetMap: Map<string, Asset>;
  onEdit: (t: Todo) => void;
  onMove: (t: Todo, s: TodoStatus) => Promise<void>;
  onSelectAsset: (id: string) => void;
}) {
  return (
    <section className="surface-card overflow-hidden">
      <header className={clsx("flex h-9 items-center gap-2 border-b border-line px-4 text-xs font-semibold", tone === "crit" ? "bg-crit-soft/65 text-crit" : tone === "warn" ? "bg-warn-soft/60 text-warn" : "bg-bg/50 text-muted")}>
        <span className={clsx("size-1.5 rounded-full", dot)} />
        <span>{title}</span>
        <span className="font-normal opacity-75 tnum">{items.length}</span>
      </header>
      <div className="divide-y divide-line">
        {items.map((t) => (
          <TodoListRow
            key={t.id}
            todo={t}
            today={today}
            assetMap={assetMap}
            onEdit={() => onEdit(t)}
            onMove={(s) => void onMove(t, s)}
            onSelectAsset={onSelectAsset}
          />
        ))}
      </div>
    </section>
  );
}

function TodoListRow({
  todo: t,
  today,
  assetMap,
  onEdit,
  onMove,
  onSelectAsset,
}: {
  todo: Todo;
  today: string;
  assetMap: Map<string, Asset>;
  onEdit: () => void;
  onMove: (s: TodoStatus) => void;
  onSelectAsset: (id: string) => void;
}) {
  const done = t.status === "done";
  const linked = t.assetIds.map((id) => assetMap.get(id)).filter(Boolean) as Asset[];
  const dueBadge = todoDueBadge(t, today);

  return (
    <div
      onClick={onEdit}
      className="flex min-h-[50px] cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-field/55"
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onMove(done ? "todo" : "done"); }}
        title={done ? "重开待办" : "标记已完成"}
        className={clsx(
          "grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full border transition-colors",
          done ? "border-ok bg-ok text-white" : "border-muted/60 text-transparent hover:border-ink hover:text-ink/40",
        )}
      >
        <Check size={11} strokeWidth={2.8} />
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={clsx("text-[13.5px] font-medium", done && "text-muted line-through")}>{t.title}</span>
          {t.status === "doing" && <Pill tone="spark" className="h-5 px-2 text-[10.5px]">进行中</Pill>}
          {t.assignee === "agent" && (
            <span className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-accent-soft px-1.5 text-[10.5px] font-semibold text-accent">
              <Bot size={10} />Agent
            </span>
          )}
          {t.priority === "high" && !done && (
            <span className="inline-flex h-5 items-center gap-0.5 rounded-[5px] bg-crit-soft px-1.5 text-[10.5px] font-semibold text-crit">
              高优先
            </span>
          )}
        </div>
        {(t.note || linked.length > 0 || t.tags.length > 0) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-subtle">
            {linked.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={(e) => { e.stopPropagation(); onSelectAsset(a.id); }}
                className="inline-flex cursor-pointer items-center gap-1 rounded bg-field px-1.5 py-px text-[11px] text-muted hover:text-ink"
              >
                <Link2 size={10} />{a.name}
              </button>
            ))}
            {t.tags.map((tag) => <span key={tag} className="text-[11px]">#{tag}</span>)}
            {t.note && <span className="truncate">{t.note}</span>}
          </div>
        )}
      </div>

      {!done && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onMove(t.status === "doing" ? "todo" : "doing"); }}
          title={t.status === "doing" ? "移回待处理" : "标记进行中"}
          className="hidden h-6 shrink-0 cursor-pointer items-center rounded-[6px] border border-line bg-panel px-2 text-[11px] text-muted hover:bg-field hover:text-ink sm:inline-flex"
        >
          {t.status === "doing" ? "暂停" : "开始"}
        </button>
      )}

      {dueBadge && (
        <span className={clsx("shrink-0 text-xs whitespace-nowrap tnum", dueBadge.tone === "crit" ? "font-semibold text-crit" : dueBadge.tone === "warn" ? "font-semibold text-warn" : "text-muted")}>
          {dueBadge.text}
        </span>
      )}
    </div>
  );
}

/** Reusable modal for creating or editing a Todo (also used from AssetDetail). */
export function TodoModal({
  todo,
  defaultStatus = "todo",
  defaultAssetIds = [],
  onClose,
  onDelete,
}: {
  todo?: Todo;
  defaultStatus?: TodoStatus;
  defaultAssetIds?: string[];
  onClose: () => void;
  onDelete?: () => Promise<void>;
}) {
  const { assets, createTodo, updateTodo } = useData();
  const today = getToday();
  const [title, setTitle] = useState(todo?.title ?? "");
  const [note, setNote] = useState(todo?.note ?? "");
  const [status, setStatus] = useState<TodoStatus>(todo?.status ?? defaultStatus);
  const [priority, setPriority] = useState<TodoPriority>(todo?.priority ?? "normal");
  const [assignee, setAssignee] = useState<TodoAssignee>(todo?.assignee ?? "me");
  const [dueAt, setDueAt] = useState(todo?.dueAt ?? "");
  const [assetIds, setAssetIds] = useState<string[]>(todo?.assetIds ?? defaultAssetIds);
  const [tagsRaw, setTagsRaw] = useState((todo?.tags ?? []).join(", "));
  const [assetQuery, setAssetQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const activeAssets = useMemo(() => assets.filter((a) => !a.archivedAt), [assets]);
  const assetCandidates = useMemo(() => {
    const q = assetQuery.trim().toLowerCase();
    return activeAssets
      .filter((a) => !assetIds.includes(a.id))
      .filter((a) => !q || `${a.name} ${a.subtitle ?? ""} ${a.provider ?? ""}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [activeAssets, assetIds, assetQuery]);

  const submit = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    const tags = tagsRaw.split(/[,，\s]+/).map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
    const payload = {
      title: title.trim(),
      note: note.trim() || undefined,
      status,
      priority,
      assignee,
      dueAt: dueAt.trim() || null,
      assetIds,
      tags,
    };
    const res = todo?.id ? await updateTodo(todo.id, payload) : await createTodo(payload);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Modal
      title={todo?.id ? "编辑待办" : "新建待办"}
      onClose={onClose}
      width={540}
      footer={
        <div className="flex w-full items-center gap-2">
          {onDelete && (
            <Button
              variant="danger"
              icon={<Trash2 size={14} />}
              onClick={() => { if (confirm(`确定删除待办「${todo?.title}」？`)) void onDelete(); }}
            >
              删除
            </Button>
          )}
          <div className="flex-1" />
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!title.trim() || busy}>
            {todo?.id ? "保存" : "创建"}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field label="标题">
          <TextInput value={title} onChange={setTitle} placeholder="要做什么？例如：检查东京节点晚高峰丢包" autoFocus />
        </Field>

        <div className="grid grid-cols-3 gap-2.5">
          <Field label="状态">
            <Select
              value={status}
              onChange={setStatus}
              options={[["todo", "待处理"], ["doing", "进行中"], ["done", "已完成"]]}
            />
          </Field>
          <Field label="优先级">
            <Select
              value={priority}
              onChange={setPriority}
              options={[["high", "高"], ["normal", "普通"], ["low", "低"]]}
            />
          </Field>
          <Field label="执行人">
            <Select
              value={assignee}
              onChange={setAssignee}
              options={[["me", "我自己"], ["agent", "交给 Agent"]]}
            />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Field label="截止日期" hint="可选">
            <div className="flex flex-col gap-1.5">
              <TextInput type="date" value={dueAt} onChange={setDueAt} />
              <div className="flex items-center gap-1.5 text-[11px] text-muted">
                <button type="button" onClick={() => setDueAt(today)} className="cursor-pointer rounded bg-field px-1.5 py-0.5 hover:text-ink">今天</button>
                <button type="button" onClick={() => setDueAt(addDays(today, 1))} className="cursor-pointer rounded bg-field px-1.5 py-0.5 hover:text-ink">明天</button>
                <button type="button" onClick={() => setDueAt(addDays(today, 7))} className="cursor-pointer rounded bg-field px-1.5 py-0.5 hover:text-ink">下周</button>
                {dueAt && <button type="button" onClick={() => setDueAt("")} className="cursor-pointer rounded bg-field px-1.5 py-0.5 hover:text-ink">清空</button>}
              </div>
            </div>
          </Field>
          <Field label="标签" hint="逗号或空格分隔">
            <TextInput value={tagsRaw} onChange={setTagsRaw} placeholder="运维, 续费, 代理" />
          </Field>
        </div>

        <Field label="备注与上下文" hint="Agent 可读取并追加执行结果">
          <TextArea value={note} onChange={setNote} rows={4} placeholder="写清背景、期望结果或命令说明；交给 Agent 时这里就是任务说明书…" />
        </Field>

        {/* Linked Assets picker */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">关联方寸资产 <span className="font-normal text-subtle">可选</span></span>
          {assetIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {assetIds.map((id) => {
                const a = assetMap.get(id);
                return (
                  <span key={id} className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-line bg-bg px-2 text-xs text-ink">
                    {a && <TypeIcon type={a.type} size="sm" tinted />}
                    <span className="max-w-[180px] truncate">{a?.name ?? id}</span>
                    <button type="button" onClick={() => setAssetIds((xs) => xs.filter((x) => x !== id))} className="cursor-pointer text-subtle hover:text-ink" aria-label="移除关联">
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
          <div className="relative">
            <TextInput value={assetQuery} onChange={setAssetQuery} placeholder="输入资产名称搜索并添加关联…" />
            {assetQuery.trim() && assetCandidates.length > 0 && (
              <div className="mt-1 max-h-40 overflow-y-auto rounded-sm border border-line bg-panel py-1 shadow-sm">
                {assetCandidates.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => { setAssetIds((xs) => [...xs, a.id]); setAssetQuery(""); }}
                    className="flex h-8 w-full cursor-pointer items-center gap-2 px-3 text-left text-xs hover:bg-field"
                  >
                    <TypeIcon type={a.type} size="sm" tinted />
                    <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
                    {a.provider && <span className="shrink-0 text-subtle">{a.provider}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AgentGuideModal({ onClose, onOpenTokens }: { onClose: () => void; onOpenTokens: () => void }) {
  const mcpUrl = `${location.origin}/mcp`;
  const [copied, setCopied] = useState<string | null>(null);

  const snippet = JSON.stringify({
    mcpServers: {
      fangcun: {
        url: mcpUrl,
        headers: {
          Authorization: "Bearer <你的方寸令牌>",
        },
      },
    },
  }, null, 2);

  const copy = (label: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 1800);
  };

  return (
    <Modal
      title={<span className="flex items-center gap-2"><Bot size={17} className="text-accent" />接入 AI Agent</span>}
      onClose={onClose}
      width={560}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button onClick={onOpenTokens} icon={<ArrowRight size={14} />}>管理访问令牌</Button>
          <Button variant="primary" onClick={onClose}>知道了</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-[13px] leading-relaxed text-muted">
        <p>
          方寸已内置远程 <strong className="text-ink">MCP (Streamable HTTP)</strong> 与 REST API。你可以把任意支持 MCP 的 Agent（Claude / Cursor / Antigravity / Codex 等）直接连到方寸，读取并推进标为 <strong className="text-accent">「交给 Agent」</strong> 的待办。
        </p>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-ink">
            <span>MCP 端点地址</span>
            <button type="button" onClick={() => copy("url", mcpUrl)} className="inline-flex cursor-pointer items-center gap-1 text-accent hover:underline">
              <Copy size={12} />{copied === "url" ? "已复制" : "复制地址"}
            </button>
          </div>
          <div className="rounded-sm border border-line bg-field px-3 py-2 font-mono text-xs text-ink select-all">{mcpUrl}</div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-ink">
            <span>MCP 客户端配置示例</span>
            <button type="button" onClick={() => copy("json", snippet)} className="inline-flex cursor-pointer items-center gap-1 text-accent hover:underline">
              <Copy size={12} />{copied === "json" ? "已复制" : "复制 JSON"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-sm border border-line bg-field p-3 font-mono text-[11.5px] leading-relaxed text-ink">{snippet}</pre>
        </div>

        <div className="rounded-sm border border-line bg-bg/60 p-3 text-xs">
          <div className="mb-1.5 font-semibold text-ink">可用待办工具（共 6 个）</div>
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            <li><code className="font-mono text-ink">list_todos</code> — 按状态 / assignee / 资产筛选</li>
            <li><code className="font-mono text-ink">get_todo</code> — 查看待办详情与上下文</li>
            <li><code className="font-mono text-ink">create_todo</code> — 新建待办并关联资产</li>
            <li><code className="font-mono text-ink">update_todo</code> — 认领为 doing / 补充备注</li>
            <li><code className="font-mono text-ink">complete_todo</code> — 标记完成并写回结论</li>
            <li><code className="font-mono text-ink">delete_todo</code> — 删除待办</li>
          </ul>
        </div>
      </div>
    </Modal>
  );
}

export function todoDueBadge(t: Pick<Todo, "status" | "dueAt">, today: string): { text: string; tone: "crit" | "warn" | "neutral" } | null {
  if (!t.dueAt) return null;
  if (t.status === "done") return { text: ymd(t.dueAt), tone: "neutral" };
  const d = daysUntil(t.dueAt, today);
  if (d < 0) return { text: `逾期 ${-d} 天`, tone: "crit" };
  if (d === 0) return { text: "今天截止", tone: "warn" };
  if (d === 1) return { text: "明天截止", tone: "warn" };
  if (d <= 7) return { text: `${d} 天后`, tone: "neutral" };
  return { text: t.dueAt.slice(5), tone: "neutral" };
}

/** Compact Overview card showing active todos + inline quick capture. */
export function OverviewTodosCard({ onSelectAsset, onNav }: { onSelectAsset: (id: string) => void; onNav: (path: string) => void }) {
  const { assets, todos, createTodo, completeTodo } = useData();
  const today = getToday();
  const [text, setText] = useState("");
  const [asAgent, setAsAgent] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const active = useMemo(() => todos.filter((t) => t.status !== "done"), [todos]);
  const agentCount = useMemo(() => active.filter((t) => t.assignee === "agent").length, [active]);
  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = text.trim();
    if (!title) return;
    const created = await createTodo({ title, assignee: asAgent ? "agent" : "me" });
    if (created) {
      setText("");
      setAsAgent(false);
    }
  };

  return (
    <section className="surface-card overflow-hidden">
      <header className="flex h-11 items-center justify-between border-b border-line px-4">
        <div className="flex items-center gap-2">
          <CheckCircle2 size={14} strokeWidth={2} className="text-accent" />
          <h2 className="text-[14px] font-semibold">待办</h2>
          <span className="rounded-full bg-field px-2 py-0.5 text-[11px] font-medium text-muted tnum">
            {active.length} 项进行中
          </span>
          {agentCount > 0 && (
            <span className="inline-flex h-5 items-center gap-1 rounded-full bg-accent-soft px-2 text-[11px] font-medium text-accent tnum">
              <Bot size={11} />{agentCount} 交给 Agent
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onNav("/todos")}
          className="flex cursor-pointer items-center gap-1 text-xs font-medium text-muted transition-colors hover:text-ink"
        >
          打开看板<ArrowRight size={13} />
        </button>
      </header>

      {active.length > 0 && (
        <div className="divide-y divide-line">
          {active.slice(0, 5).map((t) => {
            const due = todoDueBadge(t, today);
            const firstAsset = t.assetIds[0] ? assetMap.get(t.assetIds[0]) : undefined;
            return (
              <div key={t.id} className="flex min-h-11 items-center gap-3 px-4 py-2 text-[13px] transition-colors hover:bg-field/50">
                <button
                  type="button"
                  onClick={() => void completeTodo(t.id)}
                  title="标记已完成"
                  className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full border border-muted/60 text-transparent transition-colors hover:border-ok hover:bg-ok-soft hover:text-ok"
                >
                  <Check size={11} strokeWidth={2.8} />
                </button>
                <button type="button" onClick={() => onNav("/todos")} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left">
                  <span className="truncate font-medium text-ink">{t.title}</span>
                  {t.status === "doing" && <span className="shrink-0 rounded bg-spark-soft px-1.5 py-px text-[10.5px] font-medium text-spark">进行中</span>}
                  {t.assignee === "agent" && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-accent-soft px-1.5 py-px text-[10.5px] font-semibold text-accent">
                      <Bot size={10} />Agent
                    </span>
                  )}
                  {t.priority === "high" && <span className="shrink-0 rounded bg-crit-soft px-1.5 py-px text-[10.5px] font-semibold text-crit">高</span>}
                </button>
                {firstAsset && (
                  <button
                    type="button"
                    onClick={() => onSelectAsset(firstAsset.id)}
                    className="hidden max-w-[140px] shrink-0 cursor-pointer items-center gap-1 truncate rounded bg-field px-1.5 py-0.5 text-[11px] text-muted hover:text-ink sm:inline-flex"
                  >
                    <Link2 size={10} className="shrink-0" />
                    <span className="truncate">{firstAsset.name}</span>
                  </button>
                )}
                {due && (
                  <span className={clsx("shrink-0 text-xs whitespace-nowrap tnum", due.tone === "crit" ? "font-semibold text-crit" : due.tone === "warn" ? "font-semibold text-warn" : "text-muted")}>
                    {due.text}
                  </span>
                )}
              </div>
            );
          })}
          {active.length > 5 && (
            <button
              type="button"
              onClick={() => onNav("/todos")}
              className="flex h-9 w-full cursor-pointer items-center justify-center text-xs text-muted transition-colors hover:bg-field/50 hover:text-ink"
            >
              还有 {active.length - 5} 项待办，去待办面板查看 →
            </button>
          )}
        </div>
      )}

      <form onSubmit={submit} className={clsx("flex items-center gap-2 bg-bg/45 px-4 py-2", active.length > 0 && "border-t border-line")}>
        <Circle size={14} className="shrink-0 text-subtle" />
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={active.length ? "快速添加一条待办…" : "还没有待办，输入一条回车添加，或指派给 Agent…"}
          className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-subtle"
        />
        <button
          type="button"
          onClick={() => setAsAgent((v) => !v)}
          className={clsx(
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition-colors",
            asAgent ? "border-accent/35 bg-accent-soft text-accent" : "border-line bg-panel text-muted hover:text-ink",
          )}
        >
          <Bot size={11} />{asAgent ? "给 Agent" : "自己"}
        </button>
        <Button type="submit" variant="default" className="h-6 px-2.5 text-xs" disabled={!text.trim()}>
          添加
        </Button>
      </form>
    </section>
  );
}
