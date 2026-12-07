import {
  STRENGTH_ACTIVITY_LIMIT,
  type StrengthSession,
  type StrengthSessions,
} from "../activities";
import { weekStart } from "../calendar/grid";
import { withKnown } from "./format";

export interface StrengthWeekStats {
  readonly week: string;
  readonly category: string;
  readonly exerciseName: string | null;
  readonly sets: number;
  readonly reps: number;
  readonly repsKnown: number;
  readonly volumeKg: number;
  readonly volumeKnown: number;
}

type MutableStats = { -readonly [K in keyof StrengthWeekStats]: StrengthWeekStats[K] };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Active sets only, per Monday week, category and exercise name, oldest week first. */
export function aggregateStrength(sessions: readonly StrengthSession[]): StrengthWeekStats[] {
  const rows = new Map<string, MutableStats>();
  for (const { day, sets } of sessions) {
    const week = weekStart(day);
    for (const set of sets) {
      if (set.type !== "active") continue;
      const category = set.category ?? "unknown";
      const { exerciseName } = set;
      const key = JSON.stringify([week, category, exerciseName]);
      let row = rows.get(key);
      if (!row) {
        row = {
          week,
          category,
          exerciseName,
          sets: 0,
          reps: 0,
          repsKnown: 0,
          volumeKg: 0,
          volumeKnown: 0,
        };
        rows.set(key, row);
      }
      row.sets += 1;
      if (set.repetitions === null) continue;
      row.reps += set.repetitions;
      row.repsKnown += 1;
      if (set.weightKg === null) continue;
      row.volumeKg += set.repetitions * set.weightKg;
      row.volumeKnown += 1;
    }
  }
  return [...rows.values()].sort(
    (a, b) =>
      compare(a.week, b.week) ||
      compare(a.category, b.category) ||
      compare(a.exerciseName ?? "", b.exerciseName ?? ""),
  );
}

const activities = (n: number) => `${n} strength ${n === 1 ? "activity" : "activities"}`;

/** `data` is null when the strength data could not be loaded. */
export function buildStrengthView(data: StrengthSessions | null) {
  if (data === null) return null;
  const stats = aggregateStrength(data.sessions);
  const notices: string[] = [];
  if (data.missingFit > 0) {
    notices.push(`Not included: ${activities(data.missingFit)} without a FIT file.`);
  }
  if (data.unparseableFit > 0) {
    notices.push(`Not included: ${activities(data.unparseableFit)} with an unreadable FIT file.`);
  }
  if (data.truncated) {
    notices.push(
      `More than ${STRENGTH_ACTIVITY_LIMIT} strength activities in this range; the oldest are omitted. Choose a shorter range.`,
    );
  }
  return {
    rows: stats.map((s) => {
      const category = s.category === "unknown" ? "Unknown" : s.category;
      return {
        // The labels alone can repeat: a name may equal its category.
        key: JSON.stringify([s.week, s.category, s.exerciseName]),
        week: `Mon ${s.week}`,
        exercise: s.exerciseName ?? category,
        category,
        sets: String(s.sets),
        reps: withKnown(String(s.reps), s.repsKnown, s.sets),
        volume: withKnown(`${Number(s.volumeKg.toFixed(1))} kg`, s.volumeKnown, s.sets),
      };
    }),
    hasUnknown: stats.some((s) => s.repsKnown < s.sets || s.volumeKnown < s.sets),
    notices,
  };
}
