"use strict";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const titles = {
  new: "未处理",
  ok: "成功",
  dup: "已存在",
  retry: "等待重试",
  failed: "重试失败",
  unknown: "重试后仍未确认",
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
// Only keep short matched phrases in local progress, never the page or account details.
function pageResult(input) {
  const t = input.replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, "$1")
    .replace(/[ \t\u00a0]+/g, " ").trim();
  if (/register (?:your|the) device|[注註][册冊](?:您|你)?的?(?:设备|裝置|装置|設備)/i.test(t))
    return { s: "device", why: "佳明要求注册设备" };
  if (/verification required|please sign in|log in again|verify you are human|consent required|wellness device is not active|验证码|重新登[录入]|請重新登入|access denied|没有权限|未激活/i.test(t))
    return { s: "pause" };
  if (/too many requests|rate limit|请求过于频繁|请求过多|過於頻繁/i.test(t))
    return { s: "limit" };

  // A fresh success can contain “文件已成功上传”. Require a duplicate marker.
  const duplicate = t.match(/already (?:been )?(?:uploaded|imported|exists)|duplicate (?:file|activity|upload)|已(?:經|经)?存在|已(?:經|经)?(?:成功)?(?:上传过|上傳過|导入过|匯入過)|重复活动|重複活動|重复上传|重複上傳/i);
  const negative = /(?:未能?|没有|沒有|无法|無法|不能|不)(?:被)?成功|(?:上传|导入|上傳|匯入)(?:未|不|没有|沒有)成功|未(?:上传|导入|上傳|匯入)|\b(?:not|never|couldn't|wasn't|was not)\s+(?:been\s+)?(?:successful(?:ly)?|imported|uploaded|already|registered|found)|\bunsuccessful(?:ly)?\b/i.test(t);
  if (negative) return { s: "review", why: "网页提示未成功" };
  if (duplicate) return { s: "dup", why: "网页：" + duplicate[0] };

  if (/unsupported|not supported|don.t support|corrupt|invalid (file|fit|format)|too large|不支持|不支援|文件过大|格式错误|损坏|損毀/i.test(t))
    return { s: "rejected" };
  if (/error occurred with your upload|error (uploading|importing)|upload failed|import failed|failed to (upload|import)|please try again|上传失败|导入失败|匯入失敗|上傳失敗|请重试|請重試|上传.{0,10}错误|导入.{0,10}错误/i.test(t))
    return { s: "retry" };
  if (/error|failed|錯誤|错误|失败|失敗/i.test(t)) return { s: "review" };

  // “已上传” alone is an existing file on this page. Keep it lower priority
  // than explicit errors and avoid progress counters such as “已上传 1/10”.
  const existing = t.match(/已(?:經|经)?(?:上传|上傳|导入|匯入)(?!(?:已)?成功|中|\s*\d)/);
  if (existing) return { s: "dup", why: "网页：" + existing[0] };
  const success = t.match(/successfully\s+(?:imported|uploaded)|(?:imported|uploaded)\s+successfully|(?:import|upload)\s+(?:(?:was|is|has been)\s+)?successful\b|view (?:your )?activity\b|查看活动|檢視活動|(?:导入|上传|匯入|上傳)(?:已(?:经|經)?)?成功|成功(?:地)?(?:导入|上传|匯入|上傳)/i);
  return success ? { s: "ok", why: "网页：" + success[0].replace(/\s+/g, " ") } : { s: "" };
}
function classify(t) {
  return pageResult(t).s;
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
