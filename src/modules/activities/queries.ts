import type { Db } from "../../lib/db";

export const ACTIVITY_LIST_LIMIT = 500;

export function listActivities(db: Db) {
  return db.activity.findMany({
    take: ACTIVITY_LIST_LIMIT,
    orderBy: { startTime: "desc" },
    select: {
      garminActivityId: true,
      name: true,
      sport: true,
      startTime: true,
      durationSeconds: true,
      distanceMeters: true,
      syncStatus: true,
      lastSyncedAt: true,
      fitDownloadedAt: true,
    },
  });
}

export function latestSyncRun(db: Db) {
  return db.syncRun.findFirst({
    orderBy: { startedAt: "desc" },
    select: {
      status: true,
      startedAt: true,
      finishedAt: true,
      imported: true,
      updated: true,
      failed: true,
      errorMessage: true,
    },
  });
}

export const STRENGTH_SPORT = "strength_training";

/** Newest first, without the FIT blobs. `from` and `before` bound `startTime`. */
export function listStrengthActivities(db: Db, take: number, from?: Date, before?: Date) {
  return db.activity.findMany({
    where: {
      sport: STRENGTH_SPORT,
      startTime: { ...(from ? { gte: from } : {}), ...(before ? { lt: before } : {}) },
    },
    orderBy: [{ startTime: "desc" }, { garminActivityId: "desc" }],
    take,
    select: { garminActivityId: true, name: true, startTime: true },
  });
}

export async function readFitFile(db: Db, garminActivityId: string) {
  const row = await db.activity.findUnique({
    where: { garminActivityId },
    select: { fitFile: true },
  });
  return row?.fitFile ?? null;
}
