import FitParser, {
  FitEncoder,
  type FitRawMessage,
  getFitBaseTypeId,
  readFitMessages,
  readFitUnsignedField,
} from "fit-file-parser";

// The decoder builds every record before any count check, so only this cap bounds memory and
// time. Real strength files are about 120 KB.
export const MAX_STRENGTH_FIT_BYTES = 1024 * 1024;
// Limits the size of the result, not the parsing work.
export const MAX_STRENGTH_SETS = 10_000;
export const MAX_EXERCISE_TITLES = 1000;
export const MAX_EXERCISE_NAME_LENGTH = 100;
const SET_MESSAGE = 225;
const SET_TYPE_FIELD = 5;
const SET_CATEGORY_FIELD = 7;
const TITLE_MESSAGE = 264;
const UINT16 = 0x84;
const STRING_TYPE_ID = 7;
const INVISIBLE_ONLY = /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u;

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
  readonly exerciseName: string | null;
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

const fieldOf = (message: FitRawMessage, number: number) =>
  message.fields.find((f) => f.fieldNumber === number);

const exerciseKey = (category: number, exercise: number) => `${category}:${exercise}`;

// Not `readFitStringField`: it decodes the padding after the first NUL as part of the name.
function titleName(title: FitRawMessage): string | null {
  const field = fieldOf(title, 2);
  if (!field || getFitBaseTypeId(field.baseType) !== STRING_TYPE_ID) return null;
  const end = field.bytes.indexOf(0);
  const bytes = end < 0 ? field.bytes : field.bytes.subarray(0, end);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const clean = text.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, "").trim();
  const name = Array.from(clean).slice(0, MAX_EXERCISE_NAME_LENGTH).join("").trim();
  return INVISIBLE_ONLY.test(name) ? null : name;
}

function titleKey(title: FitRawMessage): string | null {
  const read = (number: number) =>
    readFitUnsignedField(fieldOf(title, number), UINT16, 2, title.littleEndian);
  try {
    const category = read(0);
    const exercise = read(1);
    if (category === undefined || exercise === undefined) return null;
    return exerciseKey(category, exercise);
  } catch {
    // A field of the wrong size or base type.
    return null;
  }
}

function exerciseNames(titles: readonly FitRawMessage[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const title of titles.slice(0, MAX_EXERCISE_TITLES)) {
    const key = titleKey(title);
    const name = titleName(title);
    if (key !== null && name !== null && !names.has(key)) names.set(key, name);
  }
  return names;
}

// A separate pass: selecting titles makes the reader validate their definitions, and names are
// optional, so that must never reject a file whose sets are readable.
function readExerciseNames(bytes: Uint8Array): ReadonlyMap<string, string> {
  try {
    return exerciseNames(readFitMessages(bytes, { messageNumbers: [TITLE_MESSAGE] }).messages);
  } catch {
    return new Map();
  }
}

// The profile decoder turns categories into names, but titles are keyed by the number.
function categoryNumber(set: FitRawMessage, index: number): number | null {
  const field = fieldOf(set, SET_CATEGORY_FIELD);
  if (field?.baseType !== UINT16) return null;
  const { buffer, byteOffset, byteLength } = field.bytes;
  return new DataView(buffer, byteOffset, byteLength).getUint16(index * 2, set.littleEndian);
}

function decode(bytes: Uint8Array) {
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
  return { data, typed, names: readExerciseNames(bytes) };
}

const finiteNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const validDate = (value: unknown) =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;

function toStrengthSets({ data, typed, names }: ReturnType<typeof decode>): StrengthSet[] {
  // The decoder yields one set per rebuilt message, in order.
  return (data.sets ?? []).flatMap((set, position) => {
    const type = set.set_type;
    if (type !== "active" && type !== "rest") return [];
    // Values missing from the library's profile arrive as numbers despite its types.
    const categories: unknown[] = Array.isArray(set.category) ? set.category : [];
    const subtypes: unknown[] = Array.isArray(set.category_subtype) ? set.category_subtype : [];
    // FIT pairs category and subtype by array position.
    const chosen = categories.findIndex((c) => typeof c === "string");
    const category = categories[chosen];
    const categorySubtype = finiteNumber(subtypes[chosen]);
    const raw = typed[position];
    const number = raw && categorySubtype !== null ? categoryNumber(raw, chosen) : null;
    const exerciseName =
      number === null || categorySubtype === null
        ? null
        : (names.get(exerciseKey(number, categorySubtype)) ?? null);
    return {
      type,
      durationSeconds: finiteNumber(set.duration),
      repetitions: finiteNumber(set.repetitions),
      weightKg: finiteNumber(set.weight),
      category: typeof category === "string" ? category : null,
      categorySubtype,
      exerciseName,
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
