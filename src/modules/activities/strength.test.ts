import { describe, expect, it } from "vitest";
import {
  ACTIVE,
  BASE,
  category,
  duration,
  encodeFit,
  exerciseTitle,
  FIT_EPOCH_MS,
  field,
  NONE16,
  NONE32,
  REST,
  repetitions,
  set,
  setType,
  startTime,
  subtype,
  text,
  title,
  weight,
  wrapFit,
} from "../../../test/fit-helpers";
import {
  FitParseError,
  MAX_EXERCISE_NAME_LENGTH,
  MAX_EXERCISE_TITLES,
  MAX_STRENGTH_FIT_BYTES,
  MAX_STRENGTH_SETS,
  parseStrengthSets,
} from "./strength";

const empty = {
  durationSeconds: null,
  repetitions: null,
  weightKg: null,
  category: null,
  categorySubtype: null,
  exerciseName: null,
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
        exerciseName: null,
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

describe("parseStrengthSets exercise names", () => {
  const active = (cat: number[], sub: number[]) =>
    set(setType(ACTIVE), category(...cat), subtype(...sub));
  const names = (...messages: Parameters<typeof encodeFit>[0]) =>
    parseStrengthSets(encodeFit(messages)).map((s) => s.exerciseName);
  const nameOf = (...titles: Parameters<typeof encodeFit>[0]) =>
    names(...titles, active([0], [1]))[0];
  const uint16 = (num: number, value: number) => field(num, BASE.uint16, value);
  const raw = (num: number, ...bytes: number[]) => field(num, BASE.string, ...bytes);

  it("joins on category and subtype, wherever the titles are in the file", () => {
    expect(
      names(
        exerciseTitle(0, 1, "Bench"),
        active([0], [1]),
        active([5], [1]),
        active([0], [2]),
        exerciseTitle(5, 1, "Zażółć 🏋"),
      ),
    ).toEqual(["Bench", "Zażółć 🏋", null]);
  });

  it("joins each set to its own raw message after a dropped set", () => {
    const dropped = set(setType(7), category(5), subtype(9));

    expect(
      names(dropped, exerciseTitle(0, 1, "Bench"), exerciseTitle(5, 9, "Plank"), active([0], [1])),
    ).toEqual(["Bench"]);
  });

  it("keeps names aligned after sets without a valid type", () => {
    const untyped = set(setType(255), category(5), subtype(9));
    const titles = [exerciseTitle(0, 1, "Bench"), exerciseTitle(5, 9, "Plank")];

    expect(names(...titles, untyped, active([0], [1]), untyped, active([5], [9]))).toEqual([
      "Bench",
      "Plank",
    ]);
  });

  it("uses the position of the chosen category", () => {
    const titles = [exerciseTitle(60_000, 7, "unused"), exerciseTitle(5, 9, "Plank")];

    expect(names(...titles, active([60_000, 5], [7, 9]), active([NONE16, 5], [7, 9]))).toEqual([
      "Plank",
      "Plank",
    ]);
  });

  it("has no name without a subtype, a category or a title", () => {
    expect(
      names(
        exerciseTitle(0, 1, "Bench"),
        active([0], [NONE16]),
        active([NONE16], [1]),
        set(setType(ACTIVE), category(0)),
        set(setType(ACTIVE), subtype(1)),
      ),
    ).toEqual([null, null, null, null]);
    expect(nameOf()).toBeNull();
  });

  it("has no name when the set category is not a uint16 field", () => {
    const narrow = set(setType(ACTIVE), field(7, BASE.enum, 0), subtype(1));

    expect(names(exerciseTitle(0, 1, "Bench"), narrow)).toEqual([null]);
  });

  it("has no name when the set category lacks the standard uint16 base type", () => {
    // Base type 0x04 is uint16 without the endian flag; the profile decoder still accepts it.
    const file = wrapFit([
      ...[0x40, 0, 0, 8, 1, 3, 0, 2, BASE.uint16, 1, 2, BASE.uint16, 2, 4, BASE.string],
      ...[0x00, 0, 0, 1, 0, ...Buffer.from("Row\0")],
      ...[0x40, 0, 0, 225, 0, 3, 5, 1, BASE.enum, 7, 2, 0x04, 8, 2, BASE.uint16],
      ...[0x00, 1, 0, 0, 1, 0],
    ]);

    expect(parseStrengthSets(file)).toMatchObject([
      { category: "bench_press", exerciseName: null },
    ]);
  });

  it("reads big-endian sets and titles", () => {
    const file = wrapFit([
      ...[0x40, 0, 1, 1, 8, 3, 0, 2, BASE.uint16, 1, 2, BASE.uint16, 2, 4, BASE.string],
      ...[0x00, 0, 5, 1, 2, ...Buffer.from("Row\0")],
      ...[0x40, 0, 1, 0, 225, 3, 5, 1, BASE.enum, 7, 2, BASE.uint16, 8, 2, BASE.uint16],
      ...[0x00, 1, 0, 5, 1, 2],
    ]);

    expect(parseStrengthSets(file)).toMatchObject([{ category: "core", exerciseName: "Row" }]);
  });

  it.each([
    ["an empty name", text(2, "")],
    ["only spaces and control characters", text(2, " \t\n ")],
    ["invalid UTF-8", raw(2, 0xff, 0xfe, 0)],
    ["a truncated UTF-8 sequence", raw(2, 0x41, 0xc5)],
    ["a name that is not a string", uint16(2, 65)],
  ])("ignores a title with %s", (_label, nameField) => {
    expect(nameOf(title(uint16(0, 0), uint16(1, 1), nameField))).toBeNull();
  });

  it.each([
    ["no category", [uint16(1, 1)]],
    ["no exercise", [uint16(0, 0)]],
    ["an invalid category", [uint16(0, NONE16), uint16(1, 1)]],
    ["a uint32 category", [field(0, BASE.uint32, 0), uint16(1, 1)]],
    ["an enum exercise", [uint16(0, 0), field(1, BASE.enum, 1)]],
    ["a category array", [field(0, BASE.uint16, 0, 0), uint16(1, 1)]],
  ])("ignores a title with %s", (_label, ids) => {
    expect(nameOf(title(...ids, text(2, "Bench")))).toBeNull();
  });

  it("ignores a title without a name field", () => {
    expect(nameOf(title(uint16(0, 0), uint16(1, 1)))).toBeNull();
  });

  it.each([
    ["a uint16 of 3 bytes", [3, 3, BASE.uint16]],
    ["an unknown base type", [3, 1, 0x1f]],
    ["a reserved base type bit", [3, 1, 0x27]],
    ["a uint32 of 2 bytes", [254, 2, BASE.uint32]],
    ["a uint16 of 1 byte", [254, 1, BASE.uint16]],
  ])("keeps the sets, without names, when a title declares %s", (_label, definition) => {
    const records = encodeFit([exerciseTitle(0, 1, "Bench"), active([0], [1])]).slice(14, -2);
    const file = wrapFit([0x41, 0, 0, 8, 1, 1, ...definition, ...records]);

    expect(parseStrengthSets(file)).toMatchObject([
      { category: "bench_press", categorySubtype: 1, exerciseName: null },
    ]);
  });

  it("keeps the first usable title of a pair", () => {
    const titles = ["", "First", "Second"].map((name) => exerciseTitle(0, 1, name));

    expect(nameOf(...titles)).toBe("First");
  });

  it("cuts the name at the first NUL, ignoring the padding", () => {
    const padded = raw(2, ...Buffer.from("Bench\0junk"), 0xff);

    expect(nameOf(title(uint16(0, 0), uint16(1, 1), padded))).toBe("Bench");
  });

  it("reads a name filling the whole field", () => {
    expect(nameOf(exerciseTitle(0, 1, "Bench", 5))).toBe("Bench");
  });

  it("strips control and bidi control characters", () => {
    expect(nameOf(exerciseTitle(0, 1, "\u202e Be\r\nn\u0007c\u0085h\u2066 "))).toBe("Bench");
  });

  it.each(["\u200b", "\u2060", "\u00ad", "\u200d\ufe0f", "\u3164", " \u200b \u2060 ", "\u2028"])(
    "has no name for the invisible text %j",
    (invisible) => {
      expect(nameOf(exerciseTitle(0, 1, invisible))).toBeNull();
    },
  );

  it("strips line and paragraph separators but keeps joiners inside a name", () => {
    expect(nameOf(exerciseTitle(0, 1, "Be\u2028n\u2029ch"))).toBe("Bench");
    expect(nameOf(exerciseTitle(0, 1, "👩\u200d🚀"))).toBe("👩\u200d🚀");
  });

  it("trims what truncation leaves at the end", () => {
    const head = "a".repeat(MAX_EXERCISE_NAME_LENGTH - 1);

    expect(nameOf(exerciseTitle(0, 1, `${head} tail`, 200))).toBe(head);
  });

  it("caps the length without splitting a character", () => {
    const head = "a".repeat(MAX_EXERCISE_NAME_LENGTH - 1);

    expect(nameOf(exerciseTitle(0, 1, `${head}🏋🏋`, 200))).toBe(`${head}🏋`);
  });

  it("considers only a bounded number of titles", () => {
    const fillers = (count: number) =>
      Array.from({ length: count }, (_, i) => exerciseTitle(1, i, "x", 2));
    const wanted = exerciseTitle(0, 1, "Bench");

    expect(nameOf(...fillers(MAX_EXERCISE_TITLES - 1), wanted)).toBe("Bench");
    expect(nameOf(...fillers(MAX_EXERCISE_TITLES), wanted)).toBeNull();
  });

  it("does not count a title with a set type field as a set", () => {
    expect(parseStrengthSets(encodeFit([title(setType(ACTIVE))]))).toEqual([]);
  });
});
