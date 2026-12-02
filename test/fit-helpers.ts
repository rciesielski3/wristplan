// Minimal synthetic FIT encoder: https://developer.garmin.com/fit/protocol/
export const BASE = { enum: 0x00, uint16: 0x84, uint32: 0x86 } as const;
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
