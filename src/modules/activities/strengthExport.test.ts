import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../test/db-helpers";
import {
  ACTIVE,
  category,
  duration,
  encodeFit,
  REST,
  repetitions,
  set,
  setType,
  subtype,
  weight,
} from "../../../test/fit-helpers";
import { handleStrengthExport, toStrengthCsv } from "./strengthExport";
import {
  loadStrengthSessions,
  STRENGTH_ACTIVITY_LIMIT,
  tryLoadStrengthSessions,
} from "./strengthSessions";

const HEADER =
  "date,activityName,setOrder,type,category,categorySubtype,repetitions,weightKg,durationSeconds";
const fit = Uint8Array.from(
  encodeFit([
    set(setType(ACTIVE), duration(30_000), repetitions(10), weight(0), category(0), subtype(1)),
    set(setType(REST)),
  ]),
);

let t: TestDb;
let seq = 0;
const activity = (startTime: string, extra: object = {}) =>
  t.db.activity.create({
    data: {
      garminActivityId: `${1000 + seq++}`,
      sport: "strength_training",
      startTime: new Date(startTime),
      lastSyncedAt: new Date("2026-06-17T00:00:00Z"),
      fitFile: fit,
      ...extra,
    },
  });

const get = (query: string, host = "localhost:3100", db = () => t.db) =>
  handleStrengthExport(
    new Request(`http://localhost/api/strength-sets${query}`, { headers: { host } }),
    { db },
  );

beforeEach(() => {
  t = createTestDb();
});
afterEach(() => {
  vi.restoreAllMocks();
  return t.cleanup();
});

describe("loadStrengthSessions", () => {
  it("loads strength activities only, within the UTC day range, oldest first", async () => {
    await activity("2026-06-14T23:59:59Z", { name: "last day" });
    await activity("2026-06-08T00:00:00Z", { name: "first day" });
    await activity("2026-06-07T23:59:59Z", { name: "before" });
    await activity("2026-06-15T00:00:00Z", { name: "after" });
    await activity("2026-06-10T08:00:00Z", { name: "run", sport: "running" });
    const read = vi.spyOn(t.db.activity, "findUnique");

    const data = await loadStrengthSessions(t.db, { from: "2026-06-08", to: "2026-06-14" });

    expect(data.sessions.map((s) => [s.day, s.name])).toEqual([
      ["2026-06-08", "first day"],
      ["2026-06-14", "last day"],
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(data).toMatchObject({ missingFit: 0, unparseableFit: 0, truncated: false });
  });

  it("counts missing and unparseable files and keeps the rest", async () => {
    await activity("2026-06-08T08:00:00Z", { fitFile: null });
    await activity("2026-06-09T08:00:00Z", { fitFile: Uint8Array.from([1, 2, 3]) });
    await activity("2026-06-10T08:00:00Z");

    const data = await loadStrengthSessions(t.db);

    expect(data).toMatchObject({ missingFit: 1, unparseableFit: 1 });
    expect(data.sessions).toHaveLength(1);
  });

  it("keeps the newest activities at the cap and reports the truncation", async () => {
    const rows = Array.from({ length: STRENGTH_ACTIVITY_LIMIT + 1 }, (_, i) => ({
      garminActivityId: `${i}`,
      name: `n${i}`,
      sport: "strength_training",
      startTime: new Date(Date.UTC(2026, 0, 1, 0, i)),
      lastSyncedAt: new Date("2026-06-17T00:00:00Z"),
    }));
    await t.db.activity.createMany({ data: rows });

    const data = await loadStrengthSessions(t.db);

    expect(data.truncated).toBe(true);
    expect(data.missingFit).toBe(STRENGTH_ACTIVITY_LIMIT);
    const body = await (await get("?format=json")).json();
    expect(body).toMatchObject({ truncated: true, activityLimit: STRENGTH_ACTIVITY_LIMIT });
  });

  it("returns null and logs only the error name when the database fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.db.activity, "findMany").mockRejectedValue(new TypeError("private detail"));

    expect(
      await tryLoadStrengthSessions(t.db, { from: "2026-06-08", to: "2026-06-14" }),
    ).toBeNull();
    expect(log.mock.calls).toEqual([["strength load failed: TypeError"]]);
  });
});

describe("handleStrengthExport", () => {
  it("exports CSV rows with empty absent values and zeros kept", async () => {
    await activity("2026-06-10T23:30:00Z", { name: "Push, day" });

    const response = await get("?format=csv");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="strength-sets.csv"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(
      [
        HEADER,
        '"2026-06-10","Push, day",1,"active","bench_press",1,10,0,30',
        '"2026-06-10","Push, day",2,"rest",,,,,',
        "",
      ].join("\r\n"),
    );
  });

  it("exports JSON with nulls and the skipped-file counts", async () => {
    await activity("2026-06-10T08:00:00Z");
    await activity("2026-06-11T08:00:00Z", { fitFile: null });
    await activity("2026-06-12T08:00:00Z", { fitFile: Uint8Array.from([0]) });

    const response = await get("?format=json");

    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="strength-sets.json"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.activities).toEqual({ parsed: 1, missingFit: 1, unparseableFit: 1 });
    expect(body.truncated).toBe(false);
    expect(body.sets).toHaveLength(2);
    expect(body.sets[0]).toMatchObject({ date: "2026-06-10", activityName: null, weightKg: 0 });
    expect(body.sets[1]).toMatchObject({ setOrder: 2, repetitions: null, category: null });
  });

  it.each(["", "?format=", "?format=xml", "?format=CSV"])("rejects %j with 400", async (query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "format must be csv or json" });
  });

  it("rejects a foreign host before touching the database", async () => {
    const db = vi.fn(() => t.db);
    const response = await get("?format=csv", "attacker.example", db);
    expect(response.status).toBe(403);
    expect(db).not.toHaveBeenCalled();
  });

  it("answers a generic 500 without echoing the error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await get("?format=json", "localhost", () => {
      throw new RangeError("private detail");
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal error" });
    expect(log.mock.calls).toEqual([["strength export failed: RangeError"]]);
  });
});

describe("toStrengthCsv", () => {
  const row = (activityName: string) => ({
    date: "2026-06-10",
    activityName,
    setOrder: 1,
    type: "active",
    category: null,
    categorySubtype: null,
    repetitions: null,
    weightKg: null,
    durationSeconds: null,
  });
  const nameField = (name: string) =>
    toStrengthCsv([row(name)])
      .slice(`${HEADER}\r\n"2026-06-10",`.length)
      .replace(',1,"active",,,,,\r\n', "");

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", "\nx", "＝1", "＋1", "－1", "＠x"])(
    "neutralises a name starting like a formula: %j",
    (name) => {
      expect(nameField(name)).toBe(`"'${name}"`);
    },
  );

  it("quotes commas, quotes and newlines and keeps an empty name distinct from null", () => {
    expect(nameField('a,"b"\r\nc')).toBe('"a,""b""\r\nc"');
    expect(nameField('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(nameField("")).toBe('""');
    expect(nameField("Leg day = fun")).toBe('"Leg day = fun"');
  });

  it("writes only the header for no rows", () => {
    expect(toStrengthCsv([])).toBe(`${HEADER}\r\n`);
  });
});
