import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  adm,
  createInstance,
  deleteInstance,
  di,
  requestPanel,
  setSetting,
  setupSecurityWorld,
  u1,
  u2,
  waitFor,
  world
} from "../lib";

// Instance resource history (openspec change instance-trend-charts): access
// rule of GET /protected_instance/trend, the administrator-only merged list
// GET /service/instance_trend_list, and history removal on instance delete.
//
// Real daemon + panel, real sessions. The instances here are not Docker, so the
// daemon records no rows for them; the delete case writes rows into the
// daemon's real trend database and checks that the delete API removes them.

const MINUTE = 60_000;

function trendOf(session: { cookie: string; token: string }, uuid: string) {
  const to = Date.now();
  return requestPanel({
    method: "GET",
    path: "/protected_instance/trend",
    cookie: session.cookie,
    token: session.token,
    query: { daemonId: di(), uuid, from: to - 60 * MINUTE, to, bucket: 1 }
  });
}

function listAs(session: { cookie: string; token: string }) {
  return requestPanel({
    method: "GET",
    path: "/service/instance_trend_list",
    cookie: session.cookie,
    token: session.token,
    query: { daemonId: "all", page: 1, page_size: 10 }
  });
}

function trendDatabase() {
  return new DatabaseSync(path.join(world.workDir, "daemon/data/InstanceTrend/trend.db"));
}

describe("instance trend: setup", () => {
  it("ensure admin/u1/u2 and a main instance owned by u1", async () => {
    await setupSecurityWorld();
  });
});

describe("instance trend: history access", () => {
  it("an administrator reads any instance's history", async () => {
    // The panel reads the node's features right after auth.
    let r = await trendOf(adm(), world.instance.uuid!);
    await waitFor(
      async () => {
        r = await trendOf(adm(), world.instance.uuid!);
        return r.httpStatus === 200;
      },
      { timeout: 20000, interval: 500, msg: "admin trend 200" }
    );
    expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 200)).toBe(200);
    expect(Array.isArray(r.data?.buckets)).toBe(true);
    expect(Array.isArray(r.data?.stoppedPeriods)).toBe(true);
    expect(r.data?.instanceUuid).toBe(world.instance.uuid);
    expect(typeof r.data?.recordingSince).toBe("number");
  });

  it("an assigned user is refused with 403 while the setting is off", async () => {
    await setSetting({ allowUserInstanceTrend: false });
    const r = await trendOf(u1(), world.instance.uuid!);
    expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 200)).toBe(403);
    expect(r.data?.buckets).toBeUndefined();
  });

  it("an assigned user is allowed while the setting is on", async () => {
    await setSetting({ allowUserInstanceTrend: true });
    const r = await trendOf(u1(), world.instance.uuid!);
    expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 200)).toBe(200);
    expect(Array.isArray(r.data?.buckets)).toBe(true);
  });

  it("a user who does not own the instance is refused with 403 whatever the setting", async () => {
    const on = await trendOf(u2(), world.instance.uuid!);
    expect(on.httpStatus).toBe(403);
    await setSetting({ allowUserInstanceTrend: false });
    const off = await trendOf(u2(), world.instance.uuid!);
    expect(off.httpStatus).toBe(403);
  });

  it("invalid input is rejected with 400", async () => {
    const r = await requestPanel({
      method: "GET",
      path: "/protected_instance/trend",
      cookie: adm().cookie,
      token: adm().token,
      query: { daemonId: di(), uuid: world.instance.uuid, from: 2, to: 1, bucket: 7 }
    });
    expect(r.httpStatus).toBe(400);
  });
});

describe("instance trend: merged list", () => {
  it("is refused with 403 for a regular user", async () => {
    const r = await listAs(u1());
    expect(r.httpStatus).toBe(403);
  });

  it("lists the node's instances for an administrator", async () => {
    const r = await listAs(adm());
    expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 200)).toBe(200);
    expect(r.data).toMatchObject({ page: 1, pageSize: 10 });
    expect(r.data.total).toBeGreaterThanOrEqual(1);
    const entry = r.data.data.find((e: any) => e.instanceUuid === world.instance.uuid);
    expect(entry).toMatchObject({ daemonId: di(), supportsTrend: true });
    expect(typeof entry.nodeName).toBe("string");
  });
});

describe("instance trend: deletion", () => {
  it("deleting the instance leaves no history", async () => {
    const target = await createInstance("mcsm-it-trend-delete");
    const now = Date.now() - (Date.now() % MINUTE);
    const db = trendDatabase();
    try {
      const insert = db.prepare(
        `INSERT OR REPLACE INTO samples (instance_uuid, ts, seconds, cpu, mem_pct, mem_bytes,
           mem_limit, rx, tx, rx_total, tx_total, container_id)
         VALUES (?, ?, 60, 10, 10, 1, 10, 1, 1, 1, 1, 'c0ffee012345')`
      );
      insert.run(target, now - 2 * MINUTE);
      insert.run(target, now - MINUTE);
      insert.run(world.instance.uuid!, now - MINUTE);
      const count = (uuid: string) =>
        (db.prepare("SELECT COUNT(*) AS n FROM samples WHERE instance_uuid = ?").get(uuid) as {
          n: number;
        }).n;
      expect(count(target)).toBe(2);

      const del = await deleteInstance(target);
      expect(del.httpStatus, JSON.stringify(del.raw).slice(0, 200)).toBe(200);
      await waitFor(() => count(target) === 0, {
        timeout: 15000,
        interval: 300,
        msg: "history of the deleted instance removed"
      });
      expect(count(world.instance.uuid!)).toBe(1);
    } finally {
      db.close();
    }
  });
});
