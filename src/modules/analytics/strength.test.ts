import { describe, expect, it } from "vitest";
import type { StrengthSession, StrengthSessions, StrengthSet } from "../activities";
import { aggregateStrength, buildStrengthView } from "./strength";
import { sportLabel } from "./view";

const set = (extra: Partial<StrengthSet> = {}): StrengthSet => ({
  type: "active",
  durationSeconds: null,
  repetitions: 10,
  weightKg: 20,
  category: "bench_press",
  categorySubtype: null,
  exerciseName: null,
  startTime: null,
  ...extra,
});
const session = (day: string, ...sets: StrengthSet[]): StrengthSession => ({
  day,
  name: null,
  sets,
});
const data = (extra: Partial<StrengthSessions> = {}): StrengthSessions => ({
  sessions: [],
  missingFit: 0,
  unparseableFit: 0,
  truncated: false,
  ...extra,
});

describe("aggregateStrength", () => {
  it("totals active sets per Monday week and category, excluding rest sets", () => {
    const rows = aggregateStrength([
      session("2026-06-15", set()),
      // Sunday belongs to the week that started on Monday the 8th.
      session("2026-06-14", set({ category: "squat" }), set({ type: "rest" })),
      session("2026-06-08", set(), set({ repetitions: 5, weightKg: 40 })),
      session("2026-06-10", set({ weightKg: 0 })),
    ]);
    expect(rows.map((r) => [r.week, r.category, r.sets, r.reps, r.volumeKg])).toEqual([
      ["2026-06-08", "bench_press", 3, 25, 400],
      ["2026-06-08", "squat", 1, 10, 200],
      ["2026-06-15", "bench_press", 1, 10, 200],
    ]);
    expect(rows[0]).toMatchObject({ repsKnown: 3, volumeKnown: 3 });
  });

  it("counts sets without reps or weight but leaves them out of volume", () => {
    const [row] = aggregateStrength([
      session("2026-06-08", set(), set({ repetitions: null }), set({ weightKg: null })),
    ]);
    expect(row).toMatchObject({ sets: 3, reps: 20, repsKnown: 2, volumeKg: 200, volumeKnown: 1 });
  });
});

describe("aggregateStrength boundaries", () => {
  it("keeps a week spanning New Year together and orders categories within it", () => {
    const rows = aggregateStrength([
      session("2026-01-04", set({ category: "squat" })),
      session("2025-12-29", set()),
      session("2025-12-28", set()),
    ]);
    expect(rows.map((r) => [r.week, r.category, r.sets])).toEqual([
      ["2025-12-22", "bench_press", 1],
      ["2025-12-29", "bench_press", 1],
      ["2025-12-29", "squat", 1],
    ]);
  });

  it("treats zero reps and zero weight as known values", () => {
    const [row] = aggregateStrength([
      session("2026-06-08", set({ repetitions: 0 }), set({ weightKg: 0 })),
    ]);
    expect(row).toMatchObject({ reps: 10, repsKnown: 2, volumeKg: 0, volumeKnown: 2 });
  });

  it("splits a category by exercise name, unnamed first", () => {
    const rows = aggregateStrength([
      session(
        "2026-06-08",
        set({ exerciseName: "Incline press" }),
        set(),
        set({ exerciseName: "Floor press" }),
        set({ exerciseName: "Incline press" }),
      ),
    ]);
    expect(rows.map((r) => [r.exerciseName, r.sets, r.volumeKg])).toEqual([
      [null, 1, 200],
      ["Floor press", 1, 200],
      ["Incline press", 2, 400],
    ]);
  });

  it("never merges categories that share a name or lack one", () => {
    const rows = aggregateStrength([
      session(
        "2026-06-08",
        set({ category: "squat" }),
        set(),
        set({ category: "squat", exerciseName: "Hold" }),
        set({ exerciseName: "Hold" }),
      ),
    ]);
    expect(rows.map((r) => [r.category, r.exerciseName])).toEqual([
      ["bench_press", null],
      ["bench_press", "Hold"],
      ["squat", null],
      ["squat", "Hold"],
    ]);
  });

  it("has no row for a session with only rest sets", () => {
    expect(aggregateStrength([session("2026-06-08", set({ type: "rest" }))])).toEqual([]);
  });
});

describe("buildStrengthView", () => {
  it("explains n of m when only volume is incomplete", () => {
    const view = buildStrengthView(
      data({ sessions: [session("2026-06-08", set({ weightKg: null }))] }),
    );
    expect(view?.rows[0]).toMatchObject({ reps: "10", volume: "— (0 of 1)" });
    expect(view?.hasUnknown).toBe(true);
  });

  it("shows complete totals without n of m, rounded to one decimal", () => {
    const view = buildStrengthView(
      data({ sessions: [session("2026-06-08", set({ repetitions: 3, weightKg: 2.0625 }))] }),
    );
    expect(view?.rows[0]).toMatchObject({ sets: "1", reps: "3", volume: "6.2 kg" });
    expect(view?.hasUnknown).toBe(false);
  });

  it("formats cells with n of m and labels a null category Unknown", () => {
    const view = buildStrengthView(
      data({
        sessions: [
          session(
            "2026-06-08",
            set({ category: null, weightKg: 2.5 }),
            set({ category: null, weightKg: null }),
          ),
          session("2026-06-08", set({ category: "squat", repetitions: null })),
        ],
      }),
    );
    expect(view?.rows).toEqual([
      {
        key: '["2026-06-08","squat",null]',
        week: "Mon 2026-06-08",
        exercise: "squat",
        category: "squat",
        sets: "1",
        reps: "— (0 of 1)",
        volume: "— (0 of 1)",
      },
      {
        key: '["2026-06-08","unknown",null]',
        week: "Mon 2026-06-08",
        exercise: "Unknown",
        category: "Unknown",
        sets: "2",
        reps: "20",
        volume: "25 kg (1 of 2)",
      },
    ]);
    expect(view?.hasUnknown).toBe(true);
    expect(view?.notices).toEqual([]);
  });

  it("reports skipped files and the cap", () => {
    expect(buildStrengthView(data({ missingFit: 1, unparseableFit: 2 }))?.notices).toEqual([
      "Not included: 1 strength activity without a FIT file.",
      "Not included: 2 strength activities with an unreadable FIT file.",
    ]);
    expect(buildStrengthView(data({ truncated: true }))?.notices).toEqual([
      expect.stringContaining("More than 500 strength activities"),
    ]);
    expect(buildStrengthView(data())).toEqual({ rows: [], hasUnknown: false, notices: [] });
  });

  it("labels a row with the exercise name and keeps its category", () => {
    const view = buildStrengthView(
      data({ sessions: [session("2026-06-08", set({ exerciseName: "Incline press" }))] }),
    );
    expect(view?.rows.map((r) => [r.exercise, r.category])).toEqual([
      ["Incline press", "bench_press"],
    ]);
  });

  it("keeps row keys unique when a name equals its category", () => {
    const view = buildStrengthView(
      data({
        sessions: [
          session(
            "2026-06-08",
            set({ category: "squat", repetitions: null }),
            set({ category: "squat", exerciseName: "squat" }),
          ),
        ],
      }),
    );
    expect(view?.rows.map((r) => [r.exercise, r.category, r.reps])).toEqual([
      ["squat", "squat", "— (0 of 1)"],
      ["squat", "squat", "10"],
    ]);
    expect(new Set(view?.rows.map((r) => r.key)).size).toBe(2);
  });

  it("is null when loading failed", () => {
    expect(buildStrengthView(null)).toBeNull();
  });
});

describe("sportLabel", () => {
  it("labels treadmill runs", () => {
    expect(sportLabel("treadmill_running")).toBe("Treadmill running");
  });
});
