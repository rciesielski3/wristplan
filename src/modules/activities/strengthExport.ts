import type { Db } from "../../lib/db";
import { guarded, HttpError, json } from "../../lib/http";
import {
  loadStrengthSessions,
  STRENGTH_ACTIVITY_LIMIT,
  type StrengthSessions,
} from "./strengthSessions";

const COLUMNS = [
  "date",
  "activityName",
  "setOrder",
  "type",
  "category",
  "categorySubtype",
  "repetitions",
  "weightKg",
  "durationSeconds",
  "exerciseName",
] as const;

export type StrengthExportRow = Record<(typeof COLUMNS)[number], string | number | null>;

export function strengthRows({ sessions }: StrengthSessions): StrengthExportRow[] {
  return sessions.flatMap(({ day, name, sets }) =>
    sets.map((set, i) => ({
      date: day,
      activityName: name,
      setOrder: i + 1,
      type: set.type,
      category: set.category,
      categorySubtype: set.categorySubtype,
      repetitions: set.repetitions,
      weightKg: set.weightKg,
      durationSeconds: set.durationSeconds,
      exerciseName: set.exerciseName,
    })),
  );
}

// Spreadsheets run a cell starting with these as a formula, even when quoted:
// https://owasp.org/www-community/attacks/CSV_Injection
// Leading whitespace can be trimmed on import, so it does not hide the formula character. NEL,
// the Mongolian vowel separator and the zero-width space are not covered by `\s`.
const FORMULA_START =
  /^(?:[\t\r\n]|[\s\u0085\u180e\u200b]*[=+\-@＝＋－＠\u2212\ufe62\ufe63\ufe66])/;

function csvField(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function toStrengthCsv(rows: readonly StrengthExportRow[]): string {
  const lines = rows.map((row) => COLUMNS.map((c) => csvField(row[c])).join(","));
  return [COLUMNS.join(","), ...lines].map((line) => `${line}\r\n`).join("");
}

export interface StrengthExportDeps {
  readonly db: () => Db;
  readonly allowedHosts?: string | undefined;
}

const attachment = (
  body: string,
  type: string,
  extension: string,
  extra: Record<string, string> = {},
) =>
  new Response(body, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="strength-sets.${extension}"`,
      "Cache-Control": "no-store",
      ...extra,
    },
  });

function toResponse(err: unknown): Response {
  if (err instanceof HttpError) return json({ error: err.publicMessage }, err.status);
  console.error(`strength export failed: ${err instanceof Error ? err.name : "UnknownError"}`);
  return json({ error: "internal error" }, 500);
}

export function handleStrengthExport(
  request: Request,
  deps: StrengthExportDeps,
): Promise<Response> {
  return guarded(
    request,
    deps.allowedHosts,
    false,
    async () => {
      const format = new URL(request.url).searchParams.get("format");
      if (format !== "csv" && format !== "json") {
        throw new HttpError(400, "format must be csv or json");
      }
      const data = await loadStrengthSessions(deps.db());
      const sets = strengthRows(data);
      if (format === "csv") {
        // The CSV body has no place for this without breaking spreadsheet imports.
        return attachment(toStrengthCsv(sets), "text/csv; charset=utf-8", "csv", {
          "X-Strength-Truncated": String(data.truncated),
          "X-Strength-Missing-Fit": String(data.missingFit),
          "X-Strength-Unparseable-Fit": String(data.unparseableFit),
        });
      }
      const body = {
        sets,
        activities: {
          parsed: data.sessions.length,
          missingFit: data.missingFit,
          unparseableFit: data.unparseableFit,
        },
        truncated: data.truncated,
        activityLimit: STRENGTH_ACTIVITY_LIMIT,
      };
      return attachment(JSON.stringify(body), "application/json; charset=utf-8", "json");
    },
    toResponse,
  );
}
