import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../test/db-helpers";
import { handleStrengthExport } from "./strengthExport";
import { loadStrengthSessions } from "./strengthSessions";

// Separate file: the parser is replaced for every test here.
vi.mock("./strength", async (original) => ({
  ...(await original<typeof import("./strength")>()),
  parseStrengthSets: () => {
    throw new TypeError("private detail");
  },
}));

let t: TestDb;

beforeEach(async () => {
  t = createTestDb();
  await t.db.activity.create({
    data: {
      garminActivityId: "1",
      sport: "strength_training",
      startTime: new Date("2026-06-10T08:00:00Z"),
      lastSyncedAt: new Date("2026-06-17T00:00:00Z"),
      fitFile: Uint8Array.from([1]),
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  return t.cleanup();
});

describe("a failure that is not a bad FIT file", () => {
  it("is not reported as an unreadable file", async () => {
    await expect(loadStrengthSessions(t.db)).rejects.toThrow(TypeError);
  });

  it("makes the export answer a generic 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await handleStrengthExport(
      new Request("http://x/api/strength-sets?format=json", { headers: { host: "localhost" } }),
      { db: () => t.db },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal error" });
  });
});
