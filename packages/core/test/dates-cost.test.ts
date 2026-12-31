import { describe, expect, it } from "vitest";
import {
  addMonths, daysUntil, displayTotal, dueLabel, monthlyByCurrency, monthlyCost, nextExpiry, normalizeAsset, paidSoFar,
  renewAsset, urgency, DEFAULT_SETTINGS,
} from "../src";

const T = "2026-11-15";
const asset = (over: Record<string, unknown> = {}) => normalizeAsset({ type: "server", name: "hk-01", price: 24, currency: "USD", cycle: "month", ...over } as never, "2026-01-01T00:00:00.000Z");

describe("到期计算", () => {
  it("daysUntil / urgency thresholds: 红 ≤7、橙 ≤14", () => {
    expect(daysUntil("2026-11-22", T)).toBe(7);
    expect(urgency("2026-11-22", T)).toBe("crit");
    expect(urgency("2026-11-29", T)).toBe("warn");
    expect(urgency("2026-11-30", T)).toBe("ok");
    expect(urgency("2026-11-10", T)).toBe("crit");
    expect(urgency(null, T)).toBe("none");
    expect(daysUntil(undefined, T)).toBe(Infinity);
  });
  it("dueLabel", () => {
    expect(dueLabel("2026-11-15", T)).toBe("今天");
    expect(dueLabel("2026-11-12", T)).toBe("已过期 3 天");
    expect(dueLabel("2026-12-03", T)).toBe("18 天");
    expect(dueLabel("2027-06-11", T)).toBe("7 个月");
    expect(dueLabel(null, T)).toBe("长期");
  });
  it("addMonths clamps to month end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
  it("nextExpiry advances one cycle, and from today when long lapsed", () => {
    expect(nextExpiry({ expiresAt: "2026-11-22", cycle: "month" }, T)).toBe("2026-12-22");
    expect(nextExpiry({ expiresAt: "2026-11-22", cycle: "year" }, T)).toBe("2027-11-22");
    expect(nextExpiry({ expiresAt: "2026-05-01", cycle: "month" }, T)).toBe("2026-12-15");
    expect(nextExpiry({ expiresAt: null, cycle: "quarter" }, T)).toBe("2027-02-15");
  });
  it("renewAsset pushes expiry and records the renewal", () => {
    const a = asset({ expiresAt: "2026-11-22" });
    const r = renewAsset(a, T);
    expect(r.expiresAt).toBe("2026-12-22");
    expect(r.renewals[0]).toMatchObject({ date: T, amount: 24, from: "2026-11-22", to: "2026-12-22" });
    expect(a.expiresAt).toBe("2026-11-22"); // input untouched
  });
  it("team renewal only renews the earliest workspace", () => {
    const a = asset({
      type: "subscription", name: "ChatGPT Team",
      team: { owner: "o@x", workspaces: [
        { id: "a", name: "研发", seats: 5, price: 820, currency: "CNY", cycle: "month", expiresAt: "2026-11-26", members: [] },
        { id: "b", name: "内容", seats: 3, price: 560, currency: "CNY", cycle: "month", expiresAt: "2026-12-09", members: [] },
      ] },
    });
    expect(a.price).toBe(1380);
    expect(a.currency).toBe("CNY");
    expect(a.expiresAt).toBe("2026-11-26");
    const r = renewAsset(a, T);
    expect(r.team!.workspaces[0].expiresAt).toBe("2026-12-26");
    expect(r.team!.workspaces[1].expiresAt).toBe("2026-12-09");
    expect(r.expiresAt).toBe("2026-12-09");
    expect(r.renewals[0].amount).toBe(820);
  });
});

describe("费用计算", () => {
  it("monthly cost per cycle, no conversion", () => {
    expect(monthlyCost({ price: 24, cycle: "month" })).toBe(24);
    expect(monthlyCost({ price: 36, cycle: "year" })).toBe(3);
    expect(monthlyCost({ price: 30, cycle: "quarter" })).toBe(10);
    expect(monthlyCost({ price: 99, cycle: "once" })).toBe(0);
  });
  it("totals stay per currency; display total only uses hand-typed rates", () => {
    const list = [asset(), asset({ id: "b", price: 72, currency: "CNY", cycle: "month" }), asset({ id: "c", price: 10, currency: "XYZ" })];
    const by = monthlyByCurrency(list);
    expect(by).toEqual({ USD: 24, CNY: 72, XYZ: 10 });
    const d = displayTotal(by, DEFAULT_SETTINGS.display);
    expect(d.total).toBeCloseTo(34);
    expect(d.unconverted).toEqual({ XYZ: 10 });
  });
  it("closed payment cards are not billed", () => {
    const card = normalizeAsset({ type: "payment", name: "U 卡", price: 2, currency: "USD", cycle: "month", payment: { issuer: "某平台", last4: "4242", status: "closed" } } as never);
    expect(monthlyByCurrency([card])).toEqual({});
  });
  it("paidSoFar counts started cycles", () => {
    expect(paidSoFar({ price: 24, cycle: "month", purchasedAt: "2026-08-15" }, T)).toBe(72);
    expect(paidSoFar({ price: 36, cycle: "year", purchasedAt: "2026-03-14" }, T)).toBe(36);
  });
});

import { assetDueLabel, assetUrgency, remindAt, remindDays, renewOpen, renewOpensAt, compareAssets, toIcs } from "../src";

describe("手动续期窗口", () => {
  const free = { expiresAt: "2027-05-01", autoRenew: false, renewWindowDays: 180 };
  it("提醒按窗口打开日算", () => {
    expect(renewOpensAt(free)).toBe("2026-11-02");
    expect(remindAt(free)).toBe("2026-11-02");
    expect(remindDays(free, "2026-10-26")).toBe(7);
    expect(assetUrgency(free, "2026-10-26")).toBe("crit");
    expect(assetDueLabel(free, "2026-10-20")).toBe("13 天");
  });
  it("窗口打开后为可续期、保持红色，到期后显示已过期", () => {
    expect(renewOpen(free, "2026-11-15")).toBe(true);
    expect(assetDueLabel(free, "2026-11-15")).toBe("可续期");
    expect(assetUrgency(free, "2026-11-15")).toBe("crit");
    expect(assetDueLabel(free, "2027-05-03")).toBe("已过期 2 天");
  });
  it("自动续费或没设窗口时照旧按到期日", () => {
    expect(renewOpensAt({ ...free, autoRenew: true })).toBeNull();
    expect(remindAt({ expiresAt: "2027-05-01", autoRenew: false })).toBe("2027-05-01");
    expect(assetUrgency({ expiresAt: "2027-05-01" }, "2026-11-15")).toBe("ok");
  });
  it("排序把已可续期的排到前面", () => {
    const a = { name: "a", pinned: false, expiresAt: "2026-12-01", autoRenew: true };
    const b = { name: "b", pinned: false, ...free };
    expect(compareAssets(a, b, "2026-11-15")).toBeGreaterThan(0);
  });
  it("日历多一条「可以续期了」", () => {
    const ics = toIcs([{ id: "x", type: "domain", name: "free.dpdns.org", price: 0, currency: "USD", cycle: "year", tags: [], details: [], related: [], renewals: [], starred: false, pinned: false, createdAt: "", updatedAt: "", ...free } as never]);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261102");
    expect(ics).toContain("可以续期了");
  });
});

describe("顺延", () => {
  const phone = (over: Record<string, unknown> = {}) => normalizeAsset({ type: "phone", name: "Voxi", price: 0, currency: "GBP", cycle: "month", expiresAt: "2027-05-20", rollDays: 150, ...over } as never);
  it("按顺延天数从原到期日推", () => {
    expect(nextExpiry(phone(), T)).toBe("2027-10-17");
  });
  it("起算为标记那天时从今天推", () => {
    expect(nextExpiry(phone({ rollFrom: "done" }), T)).toBe("2027-04-14");
    expect(renewAsset(phone({ rollFrom: "done" }), T).expiresAt).toBe("2027-04-14");
  });
  it("没开顺延仍按周期", () => {
    expect(nextExpiry(phone({ rollDays: null }), T)).toBe("2027-06-20");
  });
  it("自动顺延：到期日过了才推，推到不早于今天", async () => {
    const { autoRollAsset } = await import("../src");
    expect(autoRollAsset(phone({ autoRoll: true }), T)).toBeNull();
    const r = autoRollAsset(phone({ autoRoll: true, expiresAt: "2026-03-01" }), T)!;
    expect(r.expiresAt).toBe("2026-12-26");
    expect(r.renewals).toHaveLength(2);
    expect(r.renewals[0].to).toBe("2026-12-26");
    expect(autoRollAsset(phone({ expiresAt: "2026-03-01" }), T)).toBeNull();
    const sub = normalizeAsset({ type: "subscription", name: "x", price: 20, currency: "USD", cycle: "month", expiresAt: "2026-11-10", autoRenew: true, autoRoll: true } as never);
    const s = autoRollAsset(sub, T)!;
    expect(s.expiresAt).toBe("2026-12-10");
    expect(s.renewals[0].amount).toBe(20);
  });
  it("付款卡不支持顺延字段", () => {
    const c = normalizeAsset({ type: "payment", name: "card", price: 0, currency: "USD", cycle: "year", rollDays: 30, autoRoll: true, payment: { last4: "1234", issuer: "Wise" } } as never);
    expect(c.rollDays).toBeNull();
    expect(c.autoRoll).toBeUndefined();
  });
});
