import { describe, expect, it } from "vitest";
import { AutoRollService } from "../src/autoroll";
import { openDb } from "../src/db";
import { Store } from "../src/store";

describe("自动顺延服务", () => {
  it("把过期且开了自动顺延的资产推到今天之后，并写日志", () => {
    const store = new Store(openDb(":memory:"));
    const owner = { kind: "user", name: "me", stepUpOk: true } as const;
    store.commit(owner, [store.createOp({ id: "p1", type: "phone", name: "Voxi", price: 0, currency: "GBP", cycle: "month", expiresAt: "2026-11-01", rollDays: 150, autoRoll: true })], "建");
    store.commit(owner, [store.createOp({ id: "p2", type: "phone", name: "other", price: 0, currency: "GBP", cycle: "month", expiresAt: "2026-11-01" })], "建");
    const svc = new AutoRollService(store);
    expect(svc.run("2026-11-15")).toBe(1);
    expect(store.get("p1")!.expiresAt).toBe("2027-03-31");
    expect(store.get("p2")!.expiresAt).toBe("2026-11-01");
    expect(store.auditList({ assetId: "p1" })[0].summary).toContain("自动顺延");
    expect(svc.run("2026-11-15")).toBe(0);
  });
});
