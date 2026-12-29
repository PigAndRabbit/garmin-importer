"use strict";
const $ = (id) => document.getElementById(id);
const url = "https://connect.garmin.com/app/import-data";
const storage = chrome.storage.local;
// A nonce identifies a freshly loaded import document, even when the tab ID remains the same.
let rows = [],
  skips = [],
  tab = null,
  old = "",
  busy = false,
  stop = false;
function note(t) {
  const el = $("log");
  el.textContent = [
    ...el.textContent.split("\n").filter(Boolean),
    new Date().toLocaleTimeString() + "  " + t,
  ]
    .slice(-60)
    .join("\n");
  el.scrollTop = el.scrollHeight;
}
function info(t) {
  $("state").textContent = t;
}
function controls(b) {
  busy = b;
  for (const id of ["open", "kind", "profile", "pick", "dir", "review"]) $(id).disabled = b;
  for (const id of ["test", "start", "save"]) $(id).disabled = b || !rows.length;
  $("stop").disabled = !b;
  $("save").disabled = b || !(rows.length + skips.length);
}
function summary() {
  const counts = {};
  for (let row of rows) {
    let k = titles[row.s];
    counts[k] = (counts[k] || 0) + 1;
  }
  $("summary").textContent = rows.length
    ? Object.entries(counts)
        .map(([k, v]) => k + " " + v)
        .join("　")
    : "请选择 ZIP、目录或记录文件。";
}
function reset() {
  rows = [];
  skips = [];
  $("review").checked = false;
  $("log").textContent = "";
  controls(false);
  summary();
  $("progress").value = 0;
  info("等待重新选择文件");
}
$("profile").oninput = reset;
$("kind").onchange = reset;
$("dir").onclick = () => $("folder").click();
$("pick").onclick = () => $("files").click();
$("stop").onclick = () => {
  stop = true;
  info("正在暂停，等待当前操作完成");
};
$("open").onclick = async () => {
  tab = (await chrome.tabs.create({ url, active: true })).id;
  old = "";
  info("核对国际版账号后切回此页。请不要在导入标签中手动选文件。");
};
async function scan(files) {
  const key = $("profile").value.trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(key)) throw Error("请填写有效的本地进度标签");
  const seen = new Set(),
    scope = $("kind").value;
  rows = [];
  skips = [];
  let count = 0,
    excluded = 0;
  const source = files.map((f) => ({
    name: f.name,
    path: f.webkitRelativePath || f.name,
    size: f.size,
    load: async () => f,
  }));
  $("progress").removeAttribute("value");
  info("正在读取目录和压缩包…");
  const skip = (path, why) => skips.push([path, "跳过", why, ""]);
  for await (const f of records(source, skip, () => stop)) {
    if (++count % 20 === 0) {
      info("已扫描 " + count + " 个候选文件");
      await sleep(0);
    }
    const b = new Uint8Array(await f.blob.slice(0, 65536).arrayBuffer());
    const kind = identify(b, f.name);
    if (!kind) {
      if (!/\.txt$/i.test(f.name)) skip(f.path, "未识别的格式、设置文件或训练计划");
      continue;
    }
    if (scope !== "all" && scope !== kind) {
      excluded++;
      continue;
    }
    const hash = await fingerprint(f.blob);
    if (seen.has(hash)) {
      skip(f.path, "相同内容已入队");
      continue;
    }
    seen.add(hash);
    const name = f.name.replace(/\.txt$/i, ".fit");
    rows.push({
      name,
      path: f.path,
      load: f.load,
      id: key + "." + hash,
      hash,
      kind,
      s: "new",
      why: "",
      due: 0,
    });
  }
  if (stop) {
    rows = [];
    info("扫描已取消");
    return;
  }
  const order = Object.keys(types);
  rows.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  await restoreProgress();
  $("progress").max = rows.length || 1;
  $("progress").value = 0;
  note(
    "选中 " +
      rows.length +
      " 个。范围外 " +
      excluded +
      "，跳过或重复 " +
      skips.length +
      "。" +
      describe(rows),
  );
  if (skips.length) note("可导出 CSV 查看跳过原因。首项：" + skips[0][2]);
  summary();
  info(rows.length ? "已扫描，建议先试 1 个。" : "没有匹配的文件。检查类型、压缩包和跳过原因。");
}
function describe(list) {
  const counts = {};
  for (const x of list) counts[x.kind] = (counts[x.kind] || 0) + 1;
  return Object.entries(counts)
    .map(([k, v]) => types[k] + " " + v)
    .join("，");
}
for (const id of ["files", "folder"])
  $(id).onchange = async (e) => {
    if (busy) return;
    const files = Array.from(e.target.files);
    e.target.value = "";
    if (!files.length) return;
    reset();
    controls(true);
    stop = false;
    try {
      await scan(files);
    } catch (e) {
      rows = [];
      info(e.message);
    } finally {
      summary();
      controls(false);
    }
  };
async function restoreProgress() {
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500),
      saved = await storage.get(part.map((x) => x.id));
    for (const row of part) {
      const data = saved[row.id];
      if (data && Object.hasOwn(titles, data.s)) {
        row.s = data.s;
        row.why = data.why || "";
        row.due = Number(data.due) || 0;
      }
    }
  }
}
async function put(row, s, why = "", due = 0) {
  const data = { s, why, due };
  await storage.set({ [row.id]: data });
  Object.assign(row, data);
}
const message = (m) => chrome.tabs.sendMessage(tab, m, { frameId: 0 });
async function prepare() {
  if (tab === null) throw Error("请先点击「打开佳明导入页」，核对账号后再继续。");
  if (old) {
    const check = await message({ op: "check" }).catch(() => null);
    if (!check) throw Error("导入页已关闭或离开。请重新打开并确认登录。");
    if (check.nonce === old) await chrome.tabs.reload(tab);
  }
  const until = Date.now() + 35000;
  while (!stop && Date.now() < until) {
    const x = await message({ op: "check" }).catch(() => null);
    if (x?.ready && x.nonce !== old) {
      old = x.nonce;
      return old;
    }
    await sleep(600);
  }
  if (!stop)
    throw Error("尚未找到导入框。请检查登录、扩展站点权限及页面弹窗，再点击「打开佳明导入页」。");
}
function asBase64(buffer) {
  const a = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < a.length; i += 16384) s += String.fromCharCode(...a.subarray(i, i + 16384));
  return btoa(s);
}
async function waitUntil(end) {
  while (!stop && end > Date.now()) {
    info("等待 " + Math.ceil((end - Date.now()) / 1000) + " 秒后重试");
    await sleep(Math.min(1000, end - Date.now()));
  }
}
async function sendOne(row) {
  for (let i = 0; i <= 3; i++) {
    if (stop) return "stop";
    await waitUntil(row.due);
    if (stop) return "stop";
    const nonce = await prepare();
    if (stop) return "stop";
    const blob = await row.load(),
      chunkSize = 3145728;
    if ((await fingerprint(blob)) !== row.hash) throw Error("所选文件发生了变化，请重新扫描");
    for (let pos = 0; pos < blob.size; pos += chunkSize) {
      if (stop) return "stop";
      const bytes = asBase64(await blob.slice(pos, pos + chunkSize).arrayBuffer());
      if (!(await message({ op: "chunk", nonce, bytes, index: pos / chunkSize })))
        throw Error("请重新打开导入页");
    }
    if (stop) return "stop";
    // Persist before handing off. A crash must not turn a possible upload into a new item.
    const before = { s: row.s, why: row.why, due: row.due };
    await put(row, "sending", "页面中断，请先到官网核对");
    const r = await message({
      op: "send",
      nonce,
      name: row.name,
      kind: row.kind,
      hash: row.hash,
    }).catch(() => ({ s: "review", why: "页面断开，提交结果未知" }));
    if (
      !r ||
      !["pause", "retry", "limit", "ok", "dup", "review", "rejected", "done"].includes(r.s)
    ) {
      await put(row, "review", "未识别网站结果");
      return "review";
    }
    if (r.s === "pause") {
      await put(row, r.submitted ? "review" : before.s, r.why, before.due);
      throw Error(r.why + "。任务已暂停。");
    }
    if (r.s === "limit" || r.s === "retry") {
      const seconds = (r.s === "limit" ? [60, 120, 300, 600] : [10, 30, 90, 180])[i];
      await put(
        row,
        "retry",
        r.s === "limit" ? "网站限流" : "网页报告失败",
        Date.now() + seconds * 1000,
      );
      if (i === 3) return "retry";
      note(row.name + "　" + row.why + "，" + seconds + " 秒后重试 " + (i + 1) + "/3");
      continue;
    }
    await put(row, r.s, r.why || "");
    return r.s;
  }
}
async function processBatch(one) {
  if (busy) return;
  if (tab === null) {
    info("请先打开佳明导入页并确认登录");
    return;
  }
  await navigator.locks.request("garmin-fit-queue", { ifAvailable: true }, async (lock) => {
    if (!lock) {
      info("另一个助手页面正在运行。请不要并发导入。");
      return;
    }
    controls(true);
    stop = false;
    try {
      const review = $("review").checked;
      await restoreProgress();
      let q = rows.filter((x) => canSend(x.s, review));
      if (one) q = q.slice(0, 1);
      if (!q.length) {
        info("没有符合条件的项目。已成功和已存在的记录会跳过。");
        return;
      }
      const kind = describe(q);
      if (
        !confirm(
          "确认当前国际版账号正确？将提交 " +
            q.length +
            " 个文件。" +
            kind +
            "。" +
            (review ? "\n请确认已逐一核对这些文件均未成功导入。" : "") +
            (q.some((x) => x.kind === "wellness") ? "\n健康记录受设备绑定和账号状态限制。" : ""),
        )
      )
        return;
      $("progress").max = q.length;
      $("progress").value = 0;
      let fails = 0;
      for (let i = 0; i < q.length && !stop; i++) {
        const row = q[i];
        info(i + 1 + " / " + q.length + "　" + row.name);
        const s = await sendOne(row);
        if (s === "stop") break;
        note(row.name + "　" + titles[s] + " " + row.why);
        if (i % 25 === 0) summary();
        $("progress").value = i + 1;
        fails = s === "retry" ? fails + 1 : 0;
        if (s === "review" || row.why === "网站限流" || fails >= 3) {
          info(
            "已暂停。" +
              (s === "review"
                ? "请在导入页核对最后一项，继续时默认跳过它。"
                : "连续失败或持续限流，请稍后再继续。"),
          );
          return;
        }
        if (i + 1 < q.length && !stop) await sleep(4000);
      }
      info(stop ? "已暂停，进度已保存。" : "本轮处理结束。请在佳明网页核对结果。");
    } catch (e) {
      info(e.message);
      note("已停止，未确认的提交请先人工核对。");
    } finally {
      $("review").checked = false;
      summary();
      controls(false);
    }
  });
}
$("test").onclick = () => processBatch(true);
$("start").onclick = () => processBatch(false);
$("save").onclick = () => {
  const quote = (v) =>
    '"' +
    String(v)
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const data = [
    ["文件", "状态", "说明", "SHA256"],
    ...rows.map((r) => [r.path, titles[r.s], r.why, r.hash]),
    ...skips,
  ];
  const a = document.createElement("a");
  a.download = "Garmin-导入结果.csv";
  a.href = URL.createObjectURL(
    new Blob(["\uFEFF" + data.map((line) => line.map(quote).join(",")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};
