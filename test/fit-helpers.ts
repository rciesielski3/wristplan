// Minimal synthetic FIT encoder: https://developer.garmin.com/fit/protocol/
export const BASE = { enum: 0x00, string: 0x07, uint16: 0x84, uint32: 0x86 } as const;
export const FIT_EPOCH_MS = Date.UTC(1989, 11, 31);

export interface FitField {
  readonly num: number;
  readonly base: (typeof BASE)[keyof typeof BASE];
  readonly values: readonly number[];
}

export interface FitMessage {
  readonly global: number;
  readonly fields: readonly FitField[];
}

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401,
  0x5000, 0x9c01, 0x8801, 0x4400,
];

export function fitCrc(bytes: Iterable<number>): number {
  let crc = 0;
  for (const byte of bytes) {
    for (const nibble of [byte & 0xf, byte >> 4]) {
      const tmp = CRC_TABLE[crc & 0xf] ?? 0;
      crc = ((crc >> 4) & 0x0fff) ^ tmp ^ (CRC_TABLE[nibble] ?? 0);
    }
  }
  return crc;
}

const le = (value: number, size: number) =>
  Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** i) % 256);

const sizeOf = (base: FitField["base"]) =>
  base === BASE.uint32 ? 4 : base === BASE.uint16 ? 2 : 1;

// A definition record followed by one data record, both on local message type 0.
function encodeMessage({ global, fields }: FitMessage): number[] {
  return [
    0x40,
    0,
    0,
    ...le(global, 2),
    fields.length,
    ...fields.flatMap((f) => [f.num, sizeOf(f.base) * f.values.length, f.base]),
    0x00,
    ...fields.flatMap((f) => f.values.flatMap((v) => le(v, sizeOf(f.base)))),
  ];
}

export function wrapFit(data: readonly number[]): Uint8Array {
  const head = [14, 0x20, ...le(2100, 2), ...le(data.length, 4), ...Buffer.from(".FIT")];
  const body = [...head, ...le(fitCrc(head), 2), ...data];
  return Uint8Array.from([...body, ...le(fitCrc(body), 2)]);
}

export function encodeFit(messages: readonly FitMessage[]): Uint8Array {
  return wrapFit(messages.flatMap(encodeMessage));
}

// Field numbers and scales: message 225 in fit-file-parser/dist/profile.js.
export const field = (num: number, base: FitField["base"], ...values: number[]): FitField => ({
  num,
  base,
  values,
});
export const duration = (raw: number) => field(0, BASE.uint32, raw);
export const repetitions = (raw: number) => field(3, BASE.uint16, raw);
export const weight = (raw: number) => field(4, BASE.uint16, raw);
export const setType = (raw: number) => field(5, BASE.enum, raw);
export const startTime = (raw: number) => field(6, BASE.uint32, raw);
export const category = (...raw: number[]) => field(7, BASE.uint16, ...raw);
export const subtype = (...raw: number[]) => field(8, BASE.uint16, ...raw);
export const set = (...fields: FitField[]): FitMessage => ({ global: 225, fields });

export const text = (num: number, value: string, size = 32) => {
  const bytes = new TextEncoder().encode(value);
  return field(num, BASE.string, ...Array.from({ length: size }, (_, i) => bytes[i] ?? 0));
};
// Field numbers: message 264 (exercise_title) in fit-file-parser/dist/profile.js.
export const title = (...fields: FitField[]): FitMessage => ({ global: 264, fields });
export const exerciseTitle = (category: number, exercise: number, name: string, size?: number) =>
  title(field(0, BASE.uint16, category), field(1, BASE.uint16, exercise), text(2, name, size));

export const REST = 0;
export const ACTIVE = 1;
export const NONE16 = 0xffff;
export const NONE32 = 0xffffffff;
