import { autoRollAsset, todayIso, type Op } from "@fangcun/core";
import { tx } from "./db";
import type { Store } from "./store";

/** 自动顺延：开了 autoRoll 的资产到期日一过就往后推一轮。启动时跑一次，之后每小时一次。 */
export class AutoRollService {
  private timer?: ReturnType<typeof setInterval>;
  constructor(private store: Store) {}

  run(today = todayIso()): number {
    const ops: Op[] = [];
    for (const before of this.store.list()) {
      if (before.archivedAt) continue;
      const rolled = autoRollAsset(before, today);
      if (rolled) ops.push({ op: "put", id: before.id, before, after: rolled });
    }
    if (!ops.length) return 0;
    tx(this.store.db, () => this.store.applyOps("自动顺延", ops, "renew", "到期自动顺延", null));
    return ops.length;
  }

  start() {
    const tick = () => { try { this.run(); } catch (e) { console.error("自动顺延失败", (e as Error).message); } };
    tick();
    this.timer = setInterval(tick, 60 * 60_000);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); }
}
