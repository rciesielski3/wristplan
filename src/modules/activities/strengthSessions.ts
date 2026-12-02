import type { Db } from "../../lib/db";
import { dayOf } from "../calendar/pairing";
import { listStrengthActivities, readFitFile } from "./queries";
import { FitParseError, parseStrengthSets, type StrengthSet } from "./strength";

// Roughly three years at three sessions a week; each one costs a blob read and a FIT decode.
export const STRENGTH_ACTIVITY_LIMIT = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DayRange {
  readonly from: string;
  readonly to: string;
}

export interface StrengthSession {
  readonly day: string;
  readonly name: string | null;
  readonly sets: readonly StrengthSet[];
}

export interface StrengthSessions {
  /** Oldest first. */
  readonly sessions: readonly StrengthSession[];
  readonly missingFit: number;
  readonly unparseableFit: number;
  /** True when older activities were left out by `STRENGTH_ACTIVITY_LIMIT`. */
  readonly truncated: boolean;
}

const startOfDay = (day: string) => new Date(`${day}T00:00:00.000Z`);

export async function loadStrengthSessions(db: Db, range?: DayRange): Promise<StrengthSessions> {
  const activities = await listStrengthActivities(
    db,
    STRENGTH_ACTIVITY_LIMIT + 1,
    range && startOfDay(range.from),
    range && new Date(startOfDay(range.to).getTime() + DAY_MS),
  );
  const truncated = activities.length > STRENGTH_ACTIVITY_LIMIT;
  if (truncated) activities.pop();

  const sessions: StrengthSession[] = [];
  let missingFit = 0;
  let unparseableFit = 0;
  // Sequential on purpose: only one FIT blob is held in memory at a time.
  for (const activity of activities.reverse()) {
    const fit = await readFitFile(db, activity.garminActivityId);
    if (!fit) {
      missingFit += 1;
      continue;
    }
    try {
      sessions.push({ day: dayOf(activity), name: activity.name, sets: parseStrengthSets(fit) });
    } catch (error) {
      if (!(error instanceof FitParseError)) throw error;
      unparseableFit += 1;
    }
  }
  return { sessions, missingFit, unparseableFit, truncated };
}

/** Null instead of a throw, so a page can keep rendering and say the data is unavailable. */
export async function tryLoadStrengthSessions(
  db: Db,
  range: DayRange,
): Promise<StrengthSessions | null> {
  try {
    return await loadStrengthSessions(db, range);
  } catch (error) {
    console.error(`strength load failed: ${error instanceof Error ? error.name : "UnknownError"}`);
    return null;
  }
}
