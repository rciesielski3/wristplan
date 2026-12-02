import FitParser, { FitEncoder, type FitRawMessage, readFitMessages } from "fit-file-parser";

// The decoder builds every record before any count check, so only this cap bounds memory and
// time. Real strength files are about 120 KB.
export const MAX_STRENGTH_FIT_BYTES = 1024 * 1024;
// Limits the size of the result, not the parsing work.
export const MAX_STRENGTH_SETS = 10_000;
const SET_MESSAGE = 225;
const SET_TYPE_FIELD = 5;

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

/*
 * fit-file-parser merges developer fields into the message under names chosen by the file, which
 * overwrites native values. The raw reader keeps the two apart, so the profile decoder is only
 * given a file rebuilt from the native fields.
 */
function nativeSetsFile(messages: readonly FitRawMessage[]): Uint8Array {
  const data: number[] = [];
  for (const { littleEndian, fields } of messages) {
    const global = littleEndian ? [SET_MESSAGE, 0] : [0, SET_MESSAGE];
    data.push(0x40, 0, littleEndian ? 0 : 1, ...global, fields.length);
    for (const field of fields) data.push(field.fieldNumber, field.size, field.baseType);
    data.push(0);
    for (const field of fields) data.push(...field.bytes);
  }
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, data.length, true);
  const body = [12, 0x20, 0, 0, ...size, ...Buffer.from(".FIT")].concat(data);
  const crc = FitEncoder.calculateCRC(body);
  return Uint8Array.from(body.concat(crc & 0xff, crc >> 8));
}

function decode(bytes: Uint8Array): NonNullable<FitData> {
  // Rejects bad checksums, truncation, trailing bytes and zero-size fields.
  const { messages } = readFitMessages(bytes, { messageNumbers: [SET_MESSAGE] });
  // Sets without a type are dropped anyway, so they do not count towards the limit.
  const typed = messages.filter((m) => m.fields.some((f) => f.fieldNumber === SET_TYPE_FIELD));
  if (typed.length > MAX_STRENGTH_SETS) throw new FitParseError("fit file exceeds size limit");
  // The library defaults (`force`) skip CRC checks and tolerate truncation.
  const parser = new FitParser({ force: false, strict: true, mode: "list" });
  let data: FitData;
  parser.parse(nativeSetsFile(typed).slice().buffer, (_error, result) => {
    data = result;
  });
  if (!data) throw new Error("fit decoder returned no data");
  return data;
}

const finiteNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const validDate = (value: unknown) =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;

function toStrengthSets(data: NonNullable<FitData>): StrengthSet[] {
  return (data.sets ?? []).flatMap((set) => {
    const type = set.set_type;
    if (type !== "active" && type !== "rest") return [];
    // Values missing from the library's profile arrive as numbers despite its types.
    const categories: unknown[] = Array.isArray(set.category) ? set.category : [];
    const subtypes: unknown[] = Array.isArray(set.category_subtype) ? set.category_subtype : [];
    // FIT pairs category and subtype by array position.
    const chosen = categories.findIndex((c) => typeof c === "string");
    const category = categories[chosen];
    return {
      type,
      durationSeconds: finiteNumber(set.duration),
      repetitions: finiteNumber(set.repetitions),
      weightKg: finiteNumber(set.weight),
      category: typeof category === "string" ? category : null,
      categorySubtype: finiteNumber(subtypes[chosen]),
      startTime: validDate(set.start_time),
    };
  });
}

/** Sets with a `set_type` other than active or rest are dropped. */
export function parseStrengthSets(bytes: Uint8Array): StrengthSet[] {
  if (bytes.length > MAX_STRENGTH_FIT_BYTES) {
    throw new FitParseError("fit file exceeds size limit");
  }
  try {
    return toStrengthSets(decode(bytes));
  } catch (error) {
    if (error instanceof FitParseError) throw error;
    // Library messages can echo file content, so they are never forwarded, not even as `cause`.
    throw new FitParseError("invalid fit file");
  }
}
