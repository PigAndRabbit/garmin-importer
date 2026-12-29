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
// Accept a result only if the corresponding filename is isolated in a line or DOM row.
// A page-wide message never turns every file into a success or a duplicate.
function rowResults(names, delta) {
  const found = new Map();
  function inspect(text) {
    if (!text) return;
    const matches = names.filter((n) => text.includes(n));
    if (matches.length !== 1) return;
    const name = matches[0];
    const state = classify(text.replaceAll(name, ""));
    if (!state) return;
    const prev = found.get(name);
    found.set(name, prev && prev !== state ? "review" : state);
  }
  delta.split("\n").forEach(inspect);
  if (found.size < names.length) {
    const nodes = document.querySelectorAll(
      "tr, li, [role=row], [role=listitem], [title], span, div",
    );
    const checked = new Set();
    for (const node of nodes) {
      if (!node.firstChild || node.childElementCount > 1) continue;
      const label = node.getAttribute("title") || node.textContent?.trim();
      if (!label || !names.some((n) => label.includes(n))) continue;
      let el = node;
      for (let i = 0; i < 5 && el && el !== document.body; i++, el = el.parentElement) {
        if (checked.has(el)) break;
        checked.add(el);
        const t = el.innerText || "";
        if (names.filter((n) => t.includes(n)).length > 1) break;
        if (el.getClientRects().length) inspect(t);
      }
    }
  }
  return names.map((n) => found.get(n) || "");
}
function mapped(files, states, why = "") {
  return {
    results: files.map(({ hash }, i) => ({
      hash,
      s: states[i] || "review",
      why:
        states[i] === "done"
          ? "网页显示完成，请在官网核对"
          : !states[i] || states[i] === "review"
            ? why
            : "",
    })),
  };
}
async function submit(msg) {
  const files = msg.files,
    box = findBox();
  if (!allowed() || used || msg.nonce !== nonce || !box || !files?.length || files.length > 50)
    return { aborted: "页面已改变，未提交。请重新打开导入页" };
  used = true;
  if (box.files?.length || (!box.multiple && files.length > 1))
    return { aborted: "请打开空白导入页或使用单文件模式" };
  const dt = new DataTransfer();
  for (let slot = 0; slot < files.length; slot++) {
    const file = files[slot],
      blob = new Blob(parts[slot] || []);
    parts[slot] = [];
    if ((await fingerprint(blob)) !== file.hash) return { aborted: "内容指纹不一致，未提交" };
    const header = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    if (!/\.(fit|tcx|gpx)$/i.test(file.name) || identify(header, file.name) !== file.kind)
      return { aborted: "类型不匹配，未提交" };
    dt.items.add(new File([blob], file.name, { type: "application/octet-stream" }));
  }
  if (!allowed() || findBox() !== box || box.files?.length)
    return { aborted: "网页发生变化，未提交" };
  const original = new Set(lines()),
    names = files.map((f) => f.name);
  box.files = dt.files;
  if (box.files.length !== files.length) return { aborted: "文件框不支持多选，请切换到单文件模式" };
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.dispatchEvent(new Event("change", { bubbles: true }));
  const start = Date.now();
  let clicked = false,
    seen = "",
    since = 0,
    last = "",
    states = [],
    clickedAt = 0;
  while (Date.now() - start < 90000 + 5000 * (files.length - 1)) {
    await sleep(250);
    if (!allowed()) return mapped(files, states, "网站跳转，请核对");
    const delta = lines()
      .filter((s) => !original.has(s))
      .join("\n");
    const text = names.reduce((s, n) => s.replaceAll(n, ""), delta);
    const status = classify(text);
    if (status === "pause") {
      if (!clicked) return { aborted: "请检查登录、授权和设备状态" };
      return {
        ...mapped(files, states, "登录或权限异常，需核对"),
        pause: "请检查登录、权限和已提交记录",
      };
    }
    if (!clicked) {
      if (status === "rejected" || status === "limit" || status === "retry") {
        if (files.length === 1) return mapped(files, [status]);
        // A file can fail validation before the import button becomes available.
        // Keep per-file results and split the unresolved batch on the next pass.
        return {
          ...mapped(files, rowResults(names, delta), "提交前网页报错"),
          limited: status === "limit",
        };
      }
      const b = findButton();
      if (b && Date.now() - start >= 400) {
        clicked = true;
        clickedAt = Date.now();
        b.click();
      } else if (Date.now() - start > 15000)
        return mapped(files, [], "没有找到导入按钮，请核对页面");
      continue;
    }
    if (delta !== last || !states.length) {
      last = delta;
      states = files.length === 1 ? [status] : rowResults(names, delta);
    }
    const limited = status === "limit" || states.includes("limit");
    const complete = /import complete|导入完成|匯入完成/i.test(text);
    const signature = JSON.stringify([states, complete, delta]);
    if (signature !== seen) {
      seen = signature;
      since = Date.now();
    }
    if (Date.now() - since < 750) continue;
    if (states.every(Boolean))
      return { ...mapped(files, states, "网页提示含义不明确"), limited };
    if (limited && Date.now() - since > 3000)
      return { ...mapped(files, states, "网站限流，未确认文件结果"), limited };
    if (
      complete &&
      Date.now() - clickedAt > 2200 &&
      !/uploading|importing|正在上传|正在导入|上傳中|匯入中/i.test(text)
    ) {
      const clean = (!status || status === "ok") && !/error|failed|错误|失败|錯誤|失敗/i.test(text);
      return {
        ...mapped(
          files,
          states.map((x) => x || (clean ? "done" : "review")),
          "网页未确认单个文件的结果",
        ),
        limited,
      };
    }
  }
  return mapped(files, states, "提交超时，请核对该批结果");
}
chrome.runtime.onMessage.addListener((msg, from, reply) => {
  if (from.id !== chrome.runtime.id || from.url !== chrome.runtime.getURL("panel.html")) return;
  if (msg.op === "check") {
    const box = findBox();
    reply({ nonce, protocol: 3, multiple: !!box?.multiple, ready: allowed() && !used && !!box });
    return;
  }
  if (msg.op === "chunk") {
    const slot = msg.slot;
    if (
      !allowed() ||
      used ||
      nonce !== msg.nonce ||
      !Number.isInteger(slot) ||
      slot < 0 ||
      slot >= 50 ||
      msg.index !== (parts[slot]?.length || 0) ||
      msg.index >= 17 ||
      msg.bytes.length > 4194304
    ) {
      reply(false);
      return;
    }
    (parts[slot] ??= []).push(
      Uint8Array.fromBase64
        ? Uint8Array.fromBase64(msg.bytes)
        : Uint8Array.from(atob(msg.bytes), (c) => c.charCodeAt(0)),
    );
    reply(true);
    return;
  }
  if (msg.op === "send") {
    submit(msg)
      .then(reply)
      .catch(() => reply(null));
    return true;
  }
});
