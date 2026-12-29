"use strict";
// ZIP central directory. Only read selected record formats, never extract files to local paths.
const crcTable = Uint32Array.from({ length: 256 }, (_, x) => {
  for (let j = 0; j < 8; j++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0);
  return x >>> 0;
});
function crc32(data) {
  let value = -1;
  for (let i = 0; i < data.length; i++) value = (value >>> 8) ^ crcTable[(value ^ data[i]) & 255];
  return ~value >>> 0;
}
async function view(blob, start, len) {
  if (start < 0 || len < 0 || start + len > blob.size) throw Error("ZIP 数据不完整");
  return new DataView(await blob.slice(start, start + len).arrayBuffer());
}
const u16 = (v, i) => v.getUint16(i, true),
  u32 = (v, i) => v.getUint32(i, true),
  u64 = (v, i) => Number(v.getBigUint64(i, true));
async function directory(b) {
  const start = Math.max(0, b.size - 65557),
    tail = await view(b, start, b.size - start);
  let i = tail.byteLength - 22;
  while (i >= 0 && (u32(tail, i) !== 0x06054b50 || i + 22 + u16(tail, i + 20) !== tail.byteLength))
    i--;
  if (i < 0 || u16(tail, i + 4) !== 0) throw Error("请解压 ZIP 或合并分卷后再选目录");
  let n = u16(tail, i + 10),
    len = u32(tail, i + 12),
    offset = u32(tail, i + 16);
  if (n === 65535 || len === 0xffffffff || offset === 0xffffffff) {
    const loc = await view(b, start + i - 20, 20);
    if (u32(loc, 0) !== 0x07064b50) throw Error("无法定位 ZIP64 目录");
    const end = await view(b, u64(loc, 8), 56);
    if (u32(end, 0) !== 0x06064b50) throw Error("ZIP64 目录错误");
    n = u64(end, 32);
    len = u64(end, 40);
    offset = u64(end, 48);
  }
  if (n > 400000 || len > 128 * 1024 ** 2) throw Error("目录过大，请解压后分批选择");
  const dir = await view(b, offset, len),
    entries = [],
    decoder = new TextDecoder();
  let j = 0;
  for (let k = 0; k < n; k++) {
    if (u32(dir, j) !== 0x02014b50) throw Error("ZIP 目录损坏");
    const size = u16(dir, j + 28),
      extra = u16(dir, j + 30),
      comment = u16(dir, j + 32);
    const name = decoder.decode(new Uint8Array(dir.buffer, j + 46, size));
    let a = {
      name,
      flags: u16(dir, j + 8),
      mode: u16(dir, j + 10),
      crc: u32(dir, j + 16),
      packed: u32(dir, j + 20),
      len: u32(dir, j + 24),
      at: u32(dir, j + 42),
    };
    for (let p = j + 46 + size; p + 4 <= j + 46 + size + extra; p += 4 + u16(dir, p + 2)) {
      if (u16(dir, p) === 1) {
        let z = p + 4;
        for (const key of ["len", "packed", "at"])
          if (a[key] === 0xffffffff) {
            a[key] = u64(dir, z);
            z += 8;
          }
      }
    }
    if (/\.(zip|fit|txt|gpx|tcx)$/i.test(name) && !name.startsWith("__MACOSX/")) entries.push(a);
    j += 46 + size + extra + comment;
  }
  return entries;
}
async function unpack(b, a) {
  if (a.flags & 1) throw Error("加密 ZIP 请手动解压");
  const v = await view(b, a.at, 30);
  if (u32(v, 0) !== 0x04034b50) throw Error("ZIP 文件头错误");
  const pos = a.at + 30 + u16(v, 26) + u16(v, 28);
  if (pos + a.packed > b.size) throw Error("缺少 ZIP 数据");
  let out = b.slice(pos, pos + a.packed);
  if (a.mode === 8) {
    let count = 0;
    const limit = new TransformStream({
      transform(chunk, c) {
        count += chunk.length;
        if (count > a.len) throw Error("展开大小异常");
        c.enqueue(chunk);
      },
    });
    out = await new Response(
      out.stream().pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(limit),
    ).blob();
  } else if (a.mode !== 0) throw Error("压缩方式不支持，请手动解压");
  if (out.size !== a.len) throw Error("大小校验失败");
  if (!/\.zip$/i.test(a.name) && crc32(new Uint8Array(await out.arrayBuffer())) !== a.crc)
    throw Error("CRC 校验失败");
  return out;
}
async function* records(files, onSkip, cancelled, depth = 0, prefix = "", budget = { size: 0 }) {
  for (const a of files) {
    if (cancelled()) return;
    const path = prefix + (a.path || a.name);
    if (!/\.(zip|fit|txt|gpx|tcx)$/i.test(path)) continue;
    const nested = /\.zip$/i.test(path);
    try {
      if (nested) {
        if (depth >= 4 || a.size > 16 * 1024 ** 3) throw Error("ZIP 太大或嵌套过深，请手动解压");
        const b = await a.load(),
          entries = await directory(b);
        const items = entries.map((e) => ({
          name: e.name.split(/[\\/]/).pop(),
          path: e.name,
          size: e.len,
          load: () => unpack(b, e),
        }));
        yield* records(items, onSkip, cancelled, depth + 1, path + "!/", budget);
      } else {
        if (a.size > (/\.(gpx|tcx)$/i.test(path) ? 25 : 50) * 1024 ** 2)
          throw Error("文件超出导入大小范围");
        if ((budget.size += a.size) > 24 * 1024 ** 3) throw Error("本次扫描量过大，请分批");
        const blob = await a.load();
        yield { blob, path, name: a.name, load: a.load };
      }
    } catch (e) {
      onSkip(path, e.message);
    }
  }
}
