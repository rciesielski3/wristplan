import { describe, expect, it } from "vitest";
import { BASE, encodeFit, fitCrc, wrapFit } from "../../../test/fit-helpers";
import {
  FitParseError,
  MAX_STRENGTH_FIT_BYTES,
  parseStrengthSets,
  type StrengthSet,
} from "./strength";

const marker = "SECRETMARKER";
const markerBytes = [...Buffer.from(marker)];

const le16 = (value: number) => [value & 0xff, value >> 8];

// set message (225): duration, repetitions, weight, set_type, start_time, category[2], subtype[2]
const SET_DEFINITION = [
  ...[0x40, 0, 0, 225, 0, 7],
  ...[0, 4, BASE.uint32],
  ...[3, 2, BASE.uint16],
  ...[4, 2, BASE.uint16],
  ...[5, 1, BASE.enum],
  ...[6, 4, BASE.uint32],
  ...[7, 4, BASE.uint16],
  ...[8, 4, BASE.uint16],
];
const SET_RECORD = [0, 16, 39, 0, 0, 8, 0, 160, 0, 1, 0, 202, 154, 59, 5, 0, 7, 0, 1, 0, 2, 0];
const SET_DATA = [...SET_DEFINITION, ...SET_RECORD, ...SET_RECORD, ...SET_RECORD];

const SET_FIELDS = [
  "set_type",
  "duration",
  "repetitions",
  "weight",
  "start_time",
  "category",
  "category_subtype",
] as const;

const DEV_TYPES = [
  { type: "a string", baseType: 7, bytes: [...Buffer.from("heavy\0")] },
  { type: "a uint8", baseType: 2, bytes: [5] },
  { type: "a uint8 array", baseType: 2, bytes: [0, 0] },
  { type: "a uint16", baseType: BASE.uint16, bytes: [3, 0] },
  { type: "a uint32", baseType: BASE.uint32, bytes: [1, 0, 0, 0] },
  { type: "an unknown base type", baseType: 0x1f, bytes: [1] },
];

// field_description (206) naming developer field 0 of developer 0
function description(name: string, baseType: number): number[] {
  const text = [...Buffer.from(`${name}\0`)];
  return [
    ...[0x41, 0, 0, 206, 0, 4, 0, 1, 2, 1, 1, 2, 2, 1, 2, 3, text.length, 7],
    ...[0x01, 0, 0, baseType, ...text],
  ];
}

// The seed set definition and record, extended with one developer field.
function developerSetData(name: string, baseType: number, bytes: readonly number[]): number[] {
  return [
    ...description(name, baseType),
    ...[0x60, ...SET_DEFINITION.slice(1), 1, 0, bytes.length, 0],
    ...SET_RECORD,
    ...bytes,
  ];
}

const DEVELOPER_SEEDS = SET_FIELDS.flatMap((name) =>
  DEV_TYPES.map(({ baseType, bytes }) => developerSetData(name, baseType, bytes)),
);

function shortHeaderFit(data: readonly number[]): Uint8Array {
  const body = [
    12,
    0x20,
    ...le16(2100),
    ...le16(data.length),
    0,
    0,
    ...Buffer.from(".FIT"),
    ...data,
  ];
  return Uint8Array.from([...body, ...le16(fitCrc(body))]);
}

function declaredSizeFit(dataLength: number): Uint8Array {
  const bytes = wrapFit(SET_DATA);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, dataLength, true);
  view.setUint16(12, fitCrc(bytes.subarray(0, 12)), true);
  return bytes;
}

// mulberry32: seeded so every run exercises the same inputs.
function prng(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return (((t ^ (t >>> 14)) >>> 0) % below) | 0;
  };
}

function expectSafeRejection(bytes: Uint8Array): void {
  let thrown: unknown;
  try {
    parseStrengthSets(bytes);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(FitParseError);
  expectNoLeak(thrown as FitParseError);
}

function expectNoLeak(error: FitParseError): void {
  expect(error.message).toBe("invalid fit file");
  expect(error.stack).not.toContain(marker);
  expect(Object.keys(error)).toEqual(["name"]);
  expect(error).not.toHaveProperty("cause");
}

const nullOr = (value: unknown, check: (v: unknown) => boolean) => value === null || check(value);
const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);

function isStrengthSet(set: StrengthSet): boolean {
  return (
    (set.type === "active" || set.type === "rest") &&
    nullOr(set.durationSeconds, isNumber) &&
    nullOr(set.repetitions, isNumber) &&
    nullOr(set.weightKg, isNumber) &&
    nullOr(set.category, (v) => typeof v === "string") &&
    nullOr(set.categorySubtype, isNumber) &&
    nullOr(set.startTime, (v) => v instanceof Date && !Number.isNaN(v.getTime()))
  );
}

/** Returns how many inputs parsed and how many were rejected; fails on any other outcome. */
function fuzz(inputs: Iterable<Uint8Array>) {
  const outcome = { parsed: 0, rejected: 0 };
  let index = 0;
  for (const bytes of inputs) {
    try {
      const sets = parseStrengthSets(bytes);
      if (!sets.every(isStrengthSet)) expect.fail(`mistyped set for input ${index}`);
      outcome.parsed++;
    } catch (err) {
      if (!(err instanceof FitParseError)) throw err;
      expectNoLeak(err);
      outcome.rejected++;
    }
    index++;
  }
  return outcome;
}

function* mutations(seed: number, count: number, seeds: readonly (readonly number[])[]) {
  const next = prng(seed);
  for (let i = 0; i < count; i++) {
    const data = [...(seeds[i % seeds.length] ?? [])];
    for (let edits = 1 + next(4); edits > 0; edits--) {
      const at = next(data.length);
      const kind = next(4);
      if (kind === 0) data[at] = next(256);
      else if (kind === 1) data.splice(at, 0, next(256));
      else if (kind === 2) data.splice(at, 1);
      else data.length = at + 1;
    }
    yield wrapFit(data);
  }
}

describe("parseStrengthSets with hostile input", () => {
  it("decodes the seed file used for mutation", () => {
    const sets = parseStrengthSets(wrapFit(SET_DATA));

    expect(sets).toHaveLength(3);
    expect(sets[0]).toMatchObject({ type: "active", durationSeconds: 10, weightKg: 10 });
  });

  it("yields typed sets or a typed error for mutated records with valid checksums", () => {
    const outcome = fuzz(mutations(1, 3000, [SET_DATA]));

    expect(outcome.parsed).toBeGreaterThan(100);
    expect(outcome.rejected).toBeGreaterThan(100);
  });

  it("yields typed sets or a typed error for mutated developer structures", () => {
    const outcome = fuzz(mutations(4, 4000, DEVELOPER_SEEDS));

    expect(outcome.parsed).toBeGreaterThan(100);
    expect(outcome.rejected).toBeGreaterThan(100);
  });

  it("yields typed sets or a typed error for random records behind a valid header", () => {
    const next = prng(2);
    const inputs = Array.from({ length: 1000 }, () =>
      wrapFit([...SET_DEFINITION, ...Array.from({ length: next(80) }, () => next(256))]),
    );

    expect(fuzz(inputs).rejected).toBeGreaterThan(0);
  });

  it("rejects random bytes", () => {
    const next = prng(3);
    const inputs = Array.from({ length: 500 }, () =>
      Uint8Array.from({ length: next(200) }, () => next(256)),
    );

    expect(fuzz(inputs)).toEqual({ parsed: 0, rejected: 500 });
  });

  it("rejects every truncation and every single-byte corruption", () => {
    const file = wrapFit(SET_DATA);
    const truncated = Array.from({ length: file.length }, (_, length) => file.slice(0, length));
    const flipped = Array.from(file, (byte, at) => {
      const copy = file.slice();
      copy[at] = byte ^ 0x01;
      return copy;
    });

    expect(fuzz([...truncated, ...flipped])).toEqual({ parsed: 0, rejected: file.length * 2 });
  });

  it.each([
    ["a header crc mismatch", () => declaredCrc(0x1234)],
    ["a maximal declared data size", () => declaredSizeFit(0xffffffff)],
    ["a declared data size past the input", () => declaredSizeFit(SET_DATA.length + 1)],
    ["a declared data size short of the input", () => declaredSizeFit(SET_DATA.length - 1)],
    ["a definition declaring 255 missing fields", () => wrapFit([0x40, 0, 0, 225, 0, 255])],
    ["a definition cut mid-header", () => wrapFit([0x40, 0, 0])],
    [
      "a field declaring more bytes than remain",
      () => wrapFit([0x40, 0, 0, 225, 0, 1, 3, 255, BASE.uint16, 0x00, ...markerBytes]),
    ],
    ["255 missing developer fields", () => wrapFit([0x60, 0, 0, 225, 0, 0, 255, ...markerBytes])],
    ["a compressed timestamp without a reference", () => wrapFit([...SET_DEFINITION, 0x80])],
    ["a zero-size native field", () => wrapFit([0x40, 0, 0, 225, 0, 1, 5, 0, BASE.enum, 0])],
    [
      "a zero-size developer field",
      () => wrapFit([0x60, 0, 0, 225, 0, 1, 5, 1, BASE.enum, 1, 0, 0, 0, 0x00, 1]),
    ],
    ["a second concatenated file", () => Uint8Array.from([...encodeFit([]), ...encodeFit([])])],
  ])("rejects %s", (_label, build) => {
    expectSafeRejection(build());
  });

  it("treats input exactly at the size limit as content, not as oversize", () => {
    expectSafeRejection(new Uint8Array(MAX_STRENGTH_FIT_BYTES));
  });

  it("returns an empty list for many tiny records without a set type", () => {
    const records = new Array<number>(100_000).fill(0);

    expect(parseStrengthSets(wrapFit([0x40, 0, 0, 225, 0, 0, ...records]))).toEqual([]);
  });

  it("accepts a 12 byte header without a header checksum", () => {
    expect(parseStrengthSets(shortHeaderFit(SET_DATA))).toEqual(
      parseStrengthSets(wrapFit(SET_DATA)),
    );
  });

  it("keeps zero duration and repetitions instead of reporting them absent", () => {
    const bytes = encodeFit([
      {
        global: 225,
        fields: [
          { num: 0, base: BASE.uint32, values: [0] },
          { num: 3, base: BASE.uint16, values: [0] },
          { num: 5, base: BASE.enum, values: [1] },
          { num: 8, base: BASE.uint16, values: [0] },
        ],
      },
    ]);

    expect(parseStrengthSets(bytes)).toStrictEqual([
      {
        type: "active",
        durationSeconds: 0,
        repetitions: 0,
        weightKg: null,
        category: null,
        categorySubtype: null,
        exerciseName: null,
        startTime: null,
      },
    ]);
  });

  it("drops a set whose type is the invalid sentinel", () => {
    const bytes = encodeFit([
      { global: 225, fields: [{ num: 5, base: BASE.enum, values: [255] }] },
    ]);

    expect(parseStrengthSets(bytes)).toEqual([]);
  });

  it("does not modify the caller's bytes", () => {
    const bytes = wrapFit(SET_DATA);
    const before = bytes.slice();

    parseStrengthSets(bytes);

    expect(bytes).toEqual(before);
  });
});

describe("parseStrengthSets with developer fields", () => {
  const native = parseStrengthSets(wrapFit([...SET_DEFINITION, ...SET_RECORD]));

  it.each(SET_FIELDS.flatMap((name) => DEV_TYPES.map((dev) => ({ name, ...dev }))))(
    "keeps native values when $type developer field is named $name",
    ({ name, baseType, bytes }) => {
      const file = wrapFit(developerSetData(name, baseType, bytes));

      expect(parseStrengthSets(file)).toStrictEqual(native);
    },
  );

  it("parses a Connect IQ style file with its own developer field", () => {
    const file = wrapFit(developerSetData("bar_speed", BASE.uint16, [42, 0]));

    expect(native).toMatchObject([{ type: "active", weightKg: 10, categorySubtype: 1 }]);
    expect(parseStrengthSets(file)).toStrictEqual(native);
  });

  it("does not take values from a developer field the set has no native field for", () => {
    const file = wrapFit([
      ...description("weight", BASE.uint16),
      ...[0x60, 0, 0, 225, 0, 1, 5, 1, BASE.enum, 1, 0, 2, 0],
      ...[0x00, 1, 99, 0],
    ]);

    expect(parseStrengthSets(file)).toMatchObject([{ type: "active", weightKg: null }]);
  });

  // exercise_title for the seed set's first category and subtype, plus one developer string.
  const titled = (nativeName: readonly number[]) =>
    wrapFit([
      ...description("wkt_step_name", 7),
      ...[0x60, 0, 0, 8, 1, nativeName.length ? 3 : 2, 0, 2, BASE.uint16, 1, 2, BASE.uint16],
      ...(nativeName.length ? [2, nativeName.length, 7] : []),
      ...[1, 0, 4, 0],
      ...[0x00, 5, 0, 1, 0, ...nativeName, ...Buffer.from("Dev\0")],
      ...SET_DEFINITION,
      ...SET_RECORD,
    ]);

  it.each([
    ["overrides a native exercise name", [...Buffer.from("Row\0")], "Row"],
    ["supplies a missing exercise name", [], null],
  ])("never %s from a developer field", (_label, nativeName, expected) => {
    expect(parseStrengthSets(titled(nativeName))).toMatchObject([{ exerciseName: expected }]);
  });

  it("reads big-endian sets", () => {
    const file = wrapFit([0x40, 0, 1, 0, 225, 2, 4, 2, BASE.uint16, 5, 1, BASE.enum, 0, 0, 160, 1]);

    expect(parseStrengthSets(file)).toMatchObject([{ type: "active", weightKg: 10 }]);
  });
});

function declaredCrc(crc: number): Uint8Array {
  const bytes = wrapFit(SET_DATA);
  const view = new DataView(bytes.buffer);
  view.setUint16(12, crc, true);
  // The file CRC covers the header, so it is recomputed to isolate the header check.
  view.setUint16(bytes.length - 2, fitCrc(bytes.subarray(0, -2)), true);
  return bytes;
}
