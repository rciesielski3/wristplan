import { describe, expect, it } from "vitest";
import {
  BASE,
  encodeFit,
  FIT_EPOCH_MS,
  type FitField,
  type FitMessage,
  wrapFit,
} from "../../../test/fit-helpers";
import {
  FitParseError,
  MAX_STRENGTH_FIT_BYTES,
  MAX_STRENGTH_SETS,
  parseStrengthSets,
} from "./strength";

// Field numbers and scales: message 225 in fit-file-parser/dist/profile.js.
const field = (num: number, base: FitField["base"], ...values: number[]): FitField => ({
  num,
  base,
  values,
});
const duration = (raw: number) => field(0, BASE.uint32, raw);
const repetitions = (raw: number) => field(3, BASE.uint16, raw);
const weight = (raw: number) => field(4, BASE.uint16, raw);
const setType = (raw: number) => field(5, BASE.enum, raw);
const startTime = (raw: number) => field(6, BASE.uint32, raw);
const category = (...raw: number[]) => field(7, BASE.uint16, ...raw);
const subtype = (...raw: number[]) => field(8, BASE.uint16, ...raw);
const set = (...fields: FitField[]): FitMessage => ({ global: 225, fields });

const REST = 0;
const ACTIVE = 1;
const NONE16 = 0xffff;
const NONE32 = 0xffffffff;

const empty = {
  durationSeconds: null,
  repetitions: null,
  weightKg: null,
  category: null,
  categorySubtype: null,
  startTime: null,
};

const valid = encodeFit([set(setType(ACTIVE), repetitions(12))]);
const marker = "SECRETMARKER";
const corrupted = valid.slice();
corrupted[corrupted.length - 3] = 13;

describe("parseStrengthSets", () => {
  it("returns typed sets in file order", () => {
    const bytes = encodeFit([
      set(
        setType(ACTIVE),
        duration(42_500),
        repetitions(12),
        weight(360),
        startTime(1_000_000_000),
        category(NONE16, 0, 5),
        subtype(NONE16, 7, 9),
      ),
      set(setType(REST), duration(60_000)),
      set(setType(ACTIVE), weight(0), category(5)),
    ]);

    expect(parseStrengthSets(bytes)).toStrictEqual([
      {
        type: "active",
        durationSeconds: 42.5,
        repetitions: 12,
        weightKg: 22.5,
        category: "bench_press",
        categorySubtype: 7,
        startTime: new Date(FIT_EPOCH_MS + 1_000_000_000_000),
      },
      { ...empty, type: "rest", durationSeconds: 60 },
      { ...empty, type: "active", weightKg: 0, category: "core" },
    ]);
  });

  it("maps invalid sentinel values to null", () => {
    const bytes = encodeFit([
      set(
        setType(REST),
        duration(NONE32),
        repetitions(NONE16),
        weight(NONE16),
        startTime(NONE32),
        category(NONE16, NONE16),
        subtype(NONE16, NONE16),
      ),
    ]);

    expect(parseStrengthSets(bytes)).toStrictEqual([{ ...empty, type: "rest" }]);
  });

  it("skips category values unknown to the profile", () => {
    const bytes = encodeFit([set(setType(ACTIVE), category(60_000, 5))]);

    expect(parseStrengthSets(bytes)).toStrictEqual([
      { ...empty, type: "active", category: "core" },
    ]);
  });

  it("takes the subtype from the position of the chosen category", () => {
    const bytes = encodeFit([
      set(setType(ACTIVE), category(60_000, 5), subtype(7, 9)),
      set(setType(ACTIVE), category(NONE16, 5), subtype(7, NONE16)),
    ]);

    expect(parseStrengthSets(bytes)).toStrictEqual([
      { ...empty, type: "active", category: "core", categorySubtype: 9 },
      { ...empty, type: "active", category: "core" },
    ]);
  });

  it("drops sets without an active or rest type", () => {
    const bytes = encodeFit([
      set(setType(7), repetitions(1)),
      set(repetitions(2)),
      set(setType(ACTIVE), repetitions(3)),
    ]);

    expect(parseStrengthSets(bytes)).toStrictEqual([{ ...empty, type: "active", repetitions: 3 }]);
  });

  it("returns an empty list when the file has no sets", () => {
    const fileId = { global: 0, fields: [field(0, BASE.enum, 4)] };

    expect(parseStrengthSets(encodeFit([fileId]))).toEqual([]);
    expect(parseStrengthSets(encodeFit([]))).toEqual([]);
  });

  it("reads a view into a larger buffer", () => {
    const padded = Uint8Array.from([9, 9, ...valid, 9]);

    expect(parseStrengthSets(padded.subarray(2, -1))).toStrictEqual([
      { ...empty, type: "active", repetitions: 12 },
    ]);
  });

  it.each([
    ["empty input", new Uint8Array()],
    ["non-fit bytes", new TextEncoder().encode(marker.repeat(4))],
    ["a truncated header", valid.slice(0, 10)],
    ["truncated data", valid.slice(0, -5)],
    ["a missing crc", valid.slice(0, -2)],
    ["a crc mismatch", corrupted],
    ["trailing bytes", Uint8Array.from([...valid, ...Buffer.from(marker)])],
    ["a record without a definition", wrapFit([...Buffer.from(`\x05${marker}`)])],
    ["a record past the data end", wrapFit([...valid.slice(14, -3)])],
  ])("rejects %s without echoing content", (_label, bytes) => {
    let thrown: unknown;
    try {
      parseStrengthSets(bytes);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(FitParseError);
    expect(thrown).toMatchObject({ message: "invalid fit file" });
    expect(thrown).not.toHaveProperty("cause");
  });

  it("rejects input over the size limit", () => {
    expect(() => parseStrengthSets(new Uint8Array(MAX_STRENGTH_FIT_BYTES + 1))).toThrow(
      new FitParseError("fit file exceeds size limit"),
    );
  });

  it("limits the number of sets", () => {
    const sets = (count: number) =>
      encodeFit(Array.from({ length: count }, () => set(setType(ACTIVE))));

    expect(parseStrengthSets(sets(MAX_STRENGTH_SETS))).toHaveLength(MAX_STRENGTH_SETS);
    expect(() => parseStrengthSets(sets(MAX_STRENGTH_SETS + 1))).toThrow(
      new FitParseError("fit file exceeds size limit"),
    );
  });
});
