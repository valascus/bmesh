/** For the tests: the files of an .xlsx, read without the library that wrote it. */
import { inflateRawSync } from "node:zlib";

export const unzip = (bytes: Uint8Array): Map<string, string> => {
  const b = Buffer.from(bytes);
  const files = new Map<string, string>();
  let at = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const count = b.readUInt16LE(at + 10);
  at = b.readUInt32LE(at + 16);
  for (let i = 0; i < count; i += 1) {
    const [method, size, n, m, k, head] = [
      b.readUInt16LE(at + 10),
      b.readUInt32LE(at + 20),
      b.readUInt16LE(at + 28),
      b.readUInt16LE(at + 30),
      b.readUInt16LE(at + 32),
      b.readUInt32LE(at + 42),
    ];
    const name = b.toString("utf8", at + 46, at + 46 + n);
    const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28);
    const data = b.subarray(from, from + size);
    files.set(name, (method ? inflateRawSync(data) : data).toString("utf8"));
    at += 46 + n + m + k;
  }
  return files;
};
