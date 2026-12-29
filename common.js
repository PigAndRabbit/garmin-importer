"use strict";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const titles = {
  new: "未处理",
  ok: "成功",
  dup: "已存在",
  retry: "等待重试",
  review: "待核对",
  rejected: "被拒绝",
  sending: "待核对（意外中断）",
  skip: "跳过",
  pause: "暂停",
};
function kindOf(b) {
  // FIT File ID 的 type。只检查前 64 KiB 内的标准定义，不猜测未知文件。
  if (b.length < 14 || b[0] < 12 || String.fromCharCode(...b.slice(8, 12)) !== ".FIT")
    return "unknown";
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = b[0],
    defs = [];
  while (i < b.length && i < 65536) {
    let tag = b[i++],
      id = tag & 15;
    if (tag & 128) break;
    if (tag & 64) {
      if (i + 5 > b.length || b[i + 1] > 1) break;
      let msg = v.getUint16(i + 2, b[i + 1] === 0),
        n = b[i + 4],
        len = 0,
        at = -1;
      i += 5;
      for (let j = 0; j < n; j++, i += 3) {
        if (i + 3 > b.length) return "unknown";
        if (msg === 0 && b[i] === 0 && b[i + 1] === 1) at = len;
        len += b[i + 1];
      }
      if (tag & 32) {
        let extra = b[i++];
        for (let j = 0; j < extra; j++, i += 3) len += b[i + 1];
      }
      defs[id] = { len, at };
    } else {
      let d = defs[id];
      if (!d || i + d.len > b.length) break;
      if (d.at >= 0) {
        let type = b[i + d.at];
        if ([1, 2, 3, 5, 6, 7, 10, 11, 20, 34].includes(type)) return "config";
        return type === 4 ? "activity" : [15, 28, 32].includes(type) ? "wellness" : "unknown";
      }
      i += d.len;
    }
  }
  return "unknown";
}
function classify(t) {
  if (
    /verification required|please sign in|log in again|verify you are human|consent required|wellness device is not active|验证码|重新登[录入]|請重新登入|发生意外错误|unexpected error|access denied|没有权限|未激活/i.test(
      t,
    )
  )
    return "pause";
  if (
    /already (?:been )?(?:uploaded|imported|exists)|duplicate (file|activity|upload)|(?:文件|活動|檔案|活动).{0,12}已.{0,5}(上传|导入|上傳|匯入|存在)|已(?:經|经)?(?:上传过|上傳過|导入过|匯入過)|重复活动|重複活動/i.test(
      t,
    )
  )
    return "dup";
  if (
    /unsupported|not supported|don.t support|corrupt|invalid (file|fit|format)|too large|不支持|不支援|文件过大|格式错误|损坏|損毀/i.test(
      t,
    )
  )
    return "rejected";
  if (/too many requests|rate limit|请求过于频繁|请求过多|過於頻繁/i.test(t)) return "limit";
  if (
    /error occurred with your upload|error (uploading|importing)|upload failed|import failed|failed to (upload|import)|please try again|上传失败|导入失败|匯入失敗|上傳失敗|请重试|請重試|上传.{0,10}错误|导入.{0,10}错误/i.test(
      t,
    )
  )
    return "retry";
  if (/error|failed|錯誤|错误|失败|失敗/i.test(t)) return "review";
  if (
    /successfully (imported|uploaded)|(imported|uploaded) successfully|(?:import|upload) successful|view (your )?activity\b|查看活动|檢視活動|(?:导入|上传|匯入|上傳)成功|成功(?:导入|上传|匯入|上傳)/i.test(
      t,
    )
  )
    return "ok";
  return "";
}
function canSend(s, review) {
  return review
    ? ["review", "rejected", "sending", "done"].includes(s)
    : ["new", "retry"].includes(s);
}
async function fingerprint(file) {
  let x = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(x), (n) => n.toString(16).padStart(2, "0")).join("");
}
const types = { activity: "运动", xml: "GPX / TCX", wellness: "健康监测", other: "其他 FIT" };
titles.done = "网页已完成，待核对";
function identify(bytes, name) {
  if (/\.(tcx|gpx)$/i.test(name)) {
    const first = new TextDecoder().decode(bytes.subarray(0, 8192));
    return (name.toLowerCase().endsWith(".gpx")
      ? /<gpx[\s>]/i
      : /<(?:\w+:)?TrainingCenterDatabase[\s>]/i
    ).test(first)
      ? "xml"
      : null;
  }
  if (
    !/\.(fit|txt)$/i.test(name) ||
    bytes.length < 14 ||
    bytes[0] < 12 ||
    String.fromCharCode(...bytes.slice(8, 12)) !== ".FIT"
  )
    return null;
  const type = kindOf(bytes);
  if (type === "config") return null;
  return type === "unknown" ? "other" : type;
}
