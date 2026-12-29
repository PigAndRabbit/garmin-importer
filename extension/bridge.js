"use strict";
// 这个脚本只在国际版导入页运行。只接受本扩展面板发给专用标签页的消息。
const nonce = crypto.randomUUID();
let used = false,
  parts = [];
const allowed = () =>
  location.origin === "https://connect.garmin.com" &&
  /^\/(app|modern)\/import-data\/?$/.test(location.pathname) &&
  !document.querySelector('input[type="password"]');
function findBox() {
  const all = [...document.querySelectorAll("input[type=file]")].filter((x) => !x.disabled);
  const fits = all.filter((x) => /fit/i.test(x.accept));
  return fits.length === 1
    ? fits[0]
    : all.length === 1 && (!all[0].accept || /\*|octet-stream/i.test(all[0].accept))
      ? all[0]
      : null;
}
function findButton() {
  const list = [
    ...document.querySelectorAll(
      'button, [role="button"], input[type=submit], input[type=button], a',
    ),
  ]
    .filter(
      (x) =>
        !x.disabled &&
        x.getAttribute("aria-disabled") !== "true" &&
        x.getClientRects().length &&
        getComputedStyle(x).visibility !== "hidden",
    )
    .map((x) => ({ x, t: (x.innerText || x.value || x.getAttribute("aria-label") || "").trim() }));
  const importName =
    /^(import(\s+(data|files?|activity|activities))?|导入(数据|活动|文件|资料)?|匯入(資料|活動|檔案)?)$/i;
  const uploadName =
    /^(upload(\s+(data|files?|activity|activities))?|上传(数据|文件)?|上傳(資料|檔案)?)$/i;
  for (const re of [importName, uploadName]) {
    const m = list.filter(
      (a) => re.test(a.t) && (!a.x.matches("a[href]") || a.x.getAttribute("href") === "#"),
    );
    if (m.length === 1) return m[0].x;
    if (m.length > 1) return null;
  }
  return null;
}
const lines = () =>
  document.body.innerText
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
async function submit(msg) {
  if (!allowed() || used || msg.nonce !== nonce || !findBox())
    return { s: "pause", why: "页面已改变，未选文件" };
  used = true;
  const box = findBox();
  if (box.files?.length) return { s: "pause", why: "页面已经选过文件，请重新打开导入页" };
  const raw = new Uint8Array(await new Blob(parts).arrayBuffer());
  parts = [];
  if ((await fingerprint(new Blob([raw]))) !== msg.hash)
    return { s: "pause", why: "内容指纹不一致，未提交" };
  if (!/\.(fit|tcx|gpx)$/i.test(msg.name) || identify(raw, msg.name) !== msg.kind)
    return { s: "pause", why: "类型不匹配，未提交" };
  if (!allowed()) return { s: "pause", why: "非导入页，已停止" };
  const original = new Set(lines());
  const dt = new DataTransfer();
  dt.items.add(new File([raw], msg.name, { type: "application/octet-stream" }));
  box.files = dt.files;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.dispatchEvent(new Event("change", { bubbles: true }));
  const start = Date.now();
  let clicked = false,
    seen = "",
    since = 0;
  while (Date.now() - start < 90000) {
    await sleep(400);
    if (!allowed()) return { s: "review", why: "网站跳转，请人工核对" };
    const delta = lines()
      .filter((s) => !original.has(s))
      .join("\n")
      .replaceAll(msg.name, "");
    let result = classify(delta);
    if (result === "ok" && !clicked) result = "review";
    if (result) {
      if (result !== seen) {
        seen = result;
        since = Date.now();
      }
      if (Date.now() - since >= 800)
        return {
          s: result,
          submitted: clicked,
          why:
            result === "pause"
              ? "登录或权限错误，请检查官网提示"
              : result === "review"
                ? "出现无法判断的提示，请查看官网"
                : "",
        };
      continue;
    }
    seen = "";
    if (!clicked && Date.now() - start >= 700) {
      const b = findButton();
      if (b) {
        clicked = true;
        b.click();
      } else if (Date.now() - start > 15000)
        return { s: "review", why: "未找到唯一可点击的导入按钮，请核对网页" };
    }
    if (clicked && /import complete|导入完成|匯入完成/i.test(delta) && Date.now() - start > 6000) {
      return { s: "done", why: "网站显示完成，未逐条验证入库" };
    }
  }
  return { s: "review", why: "90 秒未确认结果，请在官网核对" };
}
chrome.runtime.onMessage.addListener((msg, from, reply) => {
  if (from.id !== chrome.runtime.id || from.url !== chrome.runtime.getURL("panel.html")) return;
  if (msg.op === "check") {
    reply({ nonce, ready: allowed() && !used && !!findBox() });
    return;
  }
  if (msg.op === "chunk") {
    if (
      !allowed() ||
      used ||
      nonce !== msg.nonce ||
      msg.index !== parts.length ||
      msg.index >= 17 ||
      msg.bytes.length > 4194304
    ) {
      reply(false);
      return;
    }
    parts.push(Uint8Array.from(atob(msg.bytes), (c) => c.charCodeAt(0)));
    reply(true);
    return;
  }
  if (msg.op === "send") {
    submit(msg)
      .then(reply)
      .catch(() => reply({ s: "review", why: "页面操作中断，请人工核对" }));
    return true;
  }
});
