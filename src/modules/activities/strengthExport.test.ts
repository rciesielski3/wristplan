import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../test/db-helpers";
import {
  ACTIVE,
  category,
  duration,
  encodeFit,
  exerciseTitle,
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
  "date,activityName,setOrder,type,category,categorySubtype,repetitions,weightKg,durationSeconds,exerciseName";
const fit = Uint8Array.from(
  encodeFit([
    exerciseTitle(0, 1, "=Bench, wide"),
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
  vi.unstubAllEnvs();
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

  const seedAtMinutes = (rows: readonly { id: string; minute: number }[]) =>
    t.db.activity.createMany({
      data: rows.map(({ id, minute }) => ({
        garminActivityId: id,
        name: id,
        sport: "strength_training",
        startTime: new Date(Date.UTC(2026, 0, 1, 0, minute)),
        lastSyncedAt: new Date("2026-06-17T00:00:00Z"),
        fitFile: fit,
      })),
    });
  const filler = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `fill${i}`, minute: 10 + i }));
  // Decoding hundreds of files is not what the cap tests are about.
  const stubBlobs = () =>
    vi.spyOn(t.db.activity, "findUnique").mockResolvedValue({ fitFile: null } as never);

  it("drops the oldest activity at the cap, breaking a start time tie by id", async () => {
    await seedAtMinutes([
      { id: "tie-b", minute: 0 },
      { id: "tie-a", minute: 0 },
      ...filler(STRENGTH_ACTIVITY_LIMIT - 1),
    ]);
    const read = stubBlobs();

    const data = await loadStrengthSessions(t.db);

    const ids = read.mock.calls.map(([args]) => args.where.garminActivityId);
    expect(data.truncated).toBe(true);
    expect(ids).toHaveLength(STRENGTH_ACTIVITY_LIMIT);
    expect(ids[0]).toBe("tie-b");
    expect(ids.at(-1)).toBe(`fill${STRENGTH_ACTIVITY_LIMIT - 2}`);
    expect(ids).not.toContain("tie-a");
  });

  it("does not report truncation at exactly the cap, ignoring activities outside the range", async () => {
    await seedAtMinutes(filler(STRENGTH_ACTIVITY_LIMIT));
    await activity("2025-12-31T23:59:59Z");
    stubBlobs();

    const data = await loadStrengthSessions(t.db, { from: "2026-01-01", to: "2026-01-01" });

    expect(data).toMatchObject({ truncated: false, missingFit: STRENGTH_ACTIVITY_LIMIT });
  });

  it("reads one FIT blob at a time and never with the activity list", async () => {
    await activity("2026-06-08T08:00:00Z");
    await activity("2026-06-09T08:00:00Z");
    await activity("2026-06-10T08:00:00Z");
    const list = vi.spyOn(t.db.activity, "findMany");
    let open = 0;
    let mostOpen = 0;
    vi.spyOn(t.db.activity, "findUnique").mockImplementation((async () => {
      mostOpen = Math.max(mostOpen, ++open);
      await new Promise((resolve) => setImmediate(resolve));
      open -= 1;
      return { fitFile: fit };
    }) as never);

    const data = await loadStrengthSessions(t.db);

    expect(data.sessions).toHaveLength(3);
    expect(mostOpen).toBe(1);
    expect(list.mock.calls[0]?.[0]?.select).not.toHaveProperty("fitFile");
  });

  it("counts an empty file as unreadable, not missing", async () => {
    await activity("2026-06-08T08:00:00Z", { fitFile: new Uint8Array(0) });

    expect(await loadStrengthSessions(t.db)).toMatchObject({ missingFit: 0, unparseableFit: 1 });
  });

  it("applies the day range when loading for a page", async () => {
    await activity("2026-06-07T12:00:00Z");
    await activity("2026-06-08T12:00:00Z");

    const data = await tryLoadStrengthSessions(t.db, { from: "2026-06-08", to: "2026-06-08" });

    expect(data?.sessions.map((s) => s.day)).toEqual(["2026-06-08"]);
  });

  it("returns null when reading a blob fails instead of counting the file as missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await activity("2026-06-08T08:00:00Z");
    vi.spyOn(t.db.activity, "findUnique").mockRejectedValue(new Error("private detail"));

    expect(
      await tryLoadStrengthSessions(t.db, { from: "2026-06-08", to: "2026-06-08" }),
    ).toBeNull();
  });

  it("logs UnknownError for a thrown non-error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.db.activity, "findMany").mockRejectedValue("private detail");

    expect(
      await tryLoadStrengthSessions(t.db, { from: "2026-06-08", to: "2026-06-14" }),
    ).toBeNull();
    expect((await get("?format=csv")).status).toBe(500);
    expect(log.mock.calls).toEqual([
      ["strength load failed: UnknownError"],
      ["strength export failed: UnknownError"],
    ]);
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
        '"2026-06-10","Push, day",1,"active","bench_press",1,10,0,30,"\'=Bench, wide"',
        '"2026-06-10","Push, day",2,"rest",,,,,,',
        "",
      ].join("\r\n"),
    );
  });

  it("dates rows by UTC day whatever the server time zone", async () => {
    vi.stubEnv("TZ", "Pacific/Auckland");
    await activity("2026-06-10T23:30:00Z");
    await activity("2026-06-12T00:30:00Z");

    const body = await (await get("?format=json")).json();

    expect([...new Set(body.sets.map((s: { date: string }) => s.date))]).toEqual([
      "2026-06-10",
      "2026-06-12",
    ]);
  });

  it("exports the header alone when there are no strength activities", async () => {
    const response = await get("?format=csv");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`${HEADER}\r\n`);
  });

  it("answers a generic 500 for CSV when reading a blob fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await activity("2026-06-10T08:00:00Z");
    vi.spyOn(t.db.activity, "findUnique").mockRejectedValue(new Error("private detail"));

    const response = await get("?format=csv");

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(await response.json()).toEqual({ error: "internal error" });
  });

  it("accepts a configured extra host", async () => {
    const response = await handleStrengthExport(
      new Request("http://x/api/strength-sets?format=csv", { headers: { host: "box.lan" } }),
      { db: () => t.db, allowedHosts: "box.lan" },
    );
    expect(response.status).toBe(200);
  });

  // A download link or a typed URL, like the other read-only GET routes.
  it.each(["none", "cross-site"])("allows a GET with sec-fetch-site %s", async (site) => {
    const response = await handleStrengthExport(
      new Request("http://x/api/strength-sets?format=csv", {
        headers: { host: "localhost", "sec-fetch-site": site },
      }),
      { db: () => t.db },
    );
    expect(response.status).toBe(200);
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
    expect(body.sets.map((s: { exerciseName: unknown }) => s.exerciseName)).toEqual([
      "=Bench, wide",
      null,
    ]);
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

describe("CSV completeness headers", () => {
  const read = (response: Response) =>
    ["truncated", "missing-fit", "unparseable-fit"].map((name) =>
      response.headers.get(`x-strength-${name}`),
    );

  it("reports a complete export", async () => {
    await activity("2026-06-10T08:00:00Z");
    expect(read(await get("?format=csv"))).toEqual(["false", "0", "0"]);
  });

  it("reports skipped files without adding lines to the body", async () => {
    await activity("2026-06-10T08:00:00Z", { fitFile: null });
    await activity("2026-06-11T08:00:00Z", { fitFile: null });
    await activity("2026-06-12T08:00:00Z", { fitFile: Uint8Array.from([0]) });
    const response = await get("?format=csv");
    expect(read(response)).toEqual(["false", "2", "1"]);
    expect(await response.text()).toBe(`${HEADER}\r\n`);
  });

  it("reports truncation at the cap", async () => {
    await t.db.activity.createMany({
      data: Array.from({ length: STRENGTH_ACTIVITY_LIMIT + 1 }, (_, i) => ({
        garminActivityId: `${i}`,
        sport: "strength_training",
        startTime: new Date(Date.UTC(2026, 0, 1, 0, i)),
        lastSyncedAt: new Date("2026-06-17T00:00:00Z"),
      })),
    });
    expect(read(await get("?format=csv"))).toEqual(["true", `${STRENGTH_ACTIVITY_LIMIT}`, "0"]);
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
    exerciseName: null,
  });
  const nameField = (name: string) =>
    toStrengthCsv([row(name)])
      .slice(`${HEADER}\r\n"2026-06-10",`.length)
      .replace(',1,"active",,,,,,\r\n', "");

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

  it.each([
    " =1",
    "   +1",
    "\u00a0-1",
    "\u3000@x",
    "\ufeff=1",
    "\v=1",
    "\f=1",
    "\u2028=1",
    "\u0085=1",
    "\u180e=1",
    "\u200b=1",
    " \u00a0\t=1",
    " ＝1",
    "\u22121",
    "\ufe621",
    "\ufe631",
    "\ufe661",
    " \u22121",
  ])("neutralises a formula behind whitespace or a lookalike sign: %j", (name) => {
    expect(nameField(name)).toBe(`"'${name}"`);
  });

  it.each([" Leg day", "\u00a0Push = pull", "  "])("leaves %j unchanged", (name) => {
    expect(nameField(name)).toBe(`"${name}"`);
  });

  it("writes only the header for no rows", () => {
    expect(toStrengthCsv([])).toBe(`${HEADER}\r\n`);
  });
});
