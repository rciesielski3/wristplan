import FitParser from "fit-file-parser";
import { MAX_FIT_BYTES } from "../garmin";

export class FitParseError extends Error {
  override readonly name = "FitParseError";
}

export interface StrengthSet {
  readonly type: "active" | "rest";
  readonly durationSeconds: number | null;
  readonly repetitions: number | null;
  readonly weightKg: number | null;
  readonly category: string | null;
  readonly categorySubtype: number | null;
  readonly startTime: Date | null;
}

type FitData = Parameters<Parameters<FitParser["parse"]>[1]>[1];

function decode(bytes: Uint8Array): NonNullable<FitData> {
  // The library defaults (`force`) skip CRC checks and tolerate truncation.
  const parser = new FitParser({ force: false, strict: true, mode: "list" });
  let data: FitData;
  try {
    parser.parse(Uint8Array.from(bytes).buffer, (_error, result) => {
      data = result;
    });
  } catch {
    data = undefined;
  }
  // Library messages can echo file content, so they are never forwarded, not even as `cause`.
  if (!data) throw new FitParseError("invalid fit file");
  return data;
}

/** Sets with a `set_type` other than active or rest are dropped. */
export function parseStrengthSets(bytes: Uint8Array): StrengthSet[] {
  if (bytes.length > MAX_FIT_BYTES) throw new FitParseError("fit file exceeds size limit");
  return (decode(bytes).sets ?? []).flatMap((set) => {
    const type = set.set_type;
    if (type !== "active" && type !== "rest") return [];
    return {
      type,
      durationSeconds: set.duration ?? null,
      repetitions: set.repetitions ?? null,
      weightKg: set.weight ?? null,
      // Values missing from the library's profile arrive as numbers despite its types.
      category: set.category?.find((c) => typeof c === "string") ?? null,
      categorySubtype: set.category_subtype?.find((s) => typeof s === "number") ?? null,
      startTime: set.start_time ?? null,
    };
  });
}
