"use strict";
const $ = (id) => document.getElementById(id);
const url = "https://connect.garmin.com/app/import-data";
const storage = chrome.storage.local;
// A nonce identifies a freshly loaded import document, even when the tab ID remains the same.
let rows = [],
  skips = [],
  tab = null,
  old = "",
  cooldown = 0,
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
const RETRY_BATCHES = [50, 20, 10];
const MAX_RETRIES = RETRY_BATCHES.length;
const outcomes = {
  ok: "成功", dup: "已存在", retry: "上传失败", limit: "网站限流", rejected: "网页拒绝文件",
  review: "结果未确认", sending: "提交中断或尚未返回", failed: "失败", unknown: "结果未确认",
};
const canReview = row => row.s === "review" && row.attempts <= MAX_RETRIES;
const isFailure = (row) => row.s === "failed" || row.s === "unknown" || row.s === "review";
const pending = (row) => row.s === "new" || row.s === "retry";
const cooldownKey = () => "cooldown:" + $("profile").value.trim();
function showFailures() {
  const files = rows.filter(isFailure);
  $("export").disabled = busy || !files.length;
  $("export").textContent = "导出失败文件夹（" + files.length + "）";
  $("failures").hidden = !files.length;
  $("reviewbox").hidden = !files.some(canReview);
  $("resend").disabled = busy || $("reviewbox").hidden;
  $("failedcount").textContent = "查看失败和未确认清单（" + files.length + "）";
  $("failedlist").textContent = files.map(r => r.path + "　" + titles[r.s] + "　" + r.why).join("\n");
}
function controls(b) {
  busy = b;
  for (const id of ["open", "kind", "profile", "pick", "dir", "batch"])
    $(id).disabled = b;
  for (const id of ["test", "start"]) $(id).disabled = b || !rows.length;
  $("stop").disabled = !b;
  if (b) $("resend").disabled = $("export").disabled = true;
  else showFailures();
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
      size: f.blob.size,
      id: key + "." + hash,
      hash,
      kind,
      s: "new",
      why: "",
      attempts: 0,
      history: [],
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
  info(rows.length ? "已扫描，请核对账号后点击「一键导入 / 续传」。" : "没有匹配的文件。检查类型、压缩包和跳过原因。");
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
  const key = cooldownKey();
  cooldown = Number((await storage.get([key]))[key]) || 0;
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500),
      saved = await storage.get(part.map((x) => x.id));
    for (const row of part) {
      const data = saved[row.id];
      if (data && Object.hasOwn(titles, data.s)) {
        row.s = data.s;
        row.why = data.why || "";
        row.due = Number(data.due) || 0;
        // Older versions stored only the latest outcome. Never infer that
        // a missing response, a batch heading or an interruption was a failure.
        row.attempts = data.attempts ?? (row.s === "new" ? 0 : 1);
        row.history = data.history?.slice() || [];
        if (["review", "done", "rejected", "sending", "retry"].includes(row.s)) {
          row.why ||= titles[row.s];
          const knownFailure = row.s === "rejected" || (row.s === "retry" &&
            (!data.why || ["网页报告失败", "网站限流", "网页拒绝文件", "上传失败"].includes(data.why) ||
             ["retry", "limit", "rejected"].includes(row.history[row.attempts - 1])));
          if (knownFailure) row.s = row.attempts > MAX_RETRIES ? "failed" : "retry";
          else row.s = row.attempts > MAX_RETRIES ? "unknown" : "review";
        }
        if (!row.history.length && row.attempts)
          row.history[row.attempts - 1] = row.s;
      }
    }
  }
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
      if (x.protocol !== 5) throw Error("扩展已更新，请重新打开佳明导入页");
      return x;
    }
    await sleep(300);
  }
  if (!stop)
    throw Error("尚未找到导入框。请检查登录、扩展站点权限及页面弹窗，再点击「打开佳明导入页」。");
}
function asBase64(buffer) {
  const a = new Uint8Array(buffer);
  if (a.toBase64) return a.toBase64();
  let s = "";
  for (let i = 0; i < a.length; i += 16384) s += String.fromCharCode(...a.subarray(i, i + 16384));
  return btoa(s);
}
async function waitUntil(end) {
  while (!stop && end > Date.now()) {
    info("等待 " + Math.ceil((end - Date.now()) / 1000) + " 秒后继续");
    await sleep(Math.min(1000, end - Date.now()));
  }
}
// Avoid large message payloads and any ambiguity when the site reports results by name.
function nextGroup(queue, start, capacity) {
  const group = [];
  let total = 0;
  for (let i = start; i < queue.length && group.length < capacity; i++) {
    const r = queue[i];
    if (
      group.length &&
      (r.kind !== group[0].kind ||
        total + r.size > 16 * 1024 ** 2 ||
        group.some(
          (x) =>
            x.name.toLowerCase().includes(r.name.toLowerCase()) ||
            r.name.toLowerCase().includes(x.name.toLowerCase()),
        ))
    )
      break;
    group.push(r);
    total += r.size;
  }
  return group;
}
async function saveGroup(group, states, extras = {}) {
  const changes = Object.fromEntries(group.map((row, i) => [row.id, states[i]]));
  await storage.set({ ...changes, ...extras });
  group.forEach((row, i) => Object.assign(row, states[i]));
}
async function stageFile(row, slot, nonce) {
  const blob = await row.load(),
    chunkSize = 3 * 1024 * 1024;
  if ((await fingerprint(blob)) !== row.hash) throw Error("所选文件发生变化，请重新扫描");
  for (let pos = 0; pos < blob.size; pos += chunkSize) {
    if (stop) return;
    const bytes = asBase64(await blob.slice(pos, pos + chunkSize).arrayBuffer());
    if (!(await message({ op: "chunk", nonce, slot, bytes, index: pos / chunkSize })))
      throw Error("传输中断，请重新打开导入页");
  }
}
// Count the attempt before handing it to the page. A lost response or a browser
// restart must not grant three more retries or turn an uncertain result into success.
async function submitGroup(group, nonce, attempt) {
  for (let i = 0; i < group.length && !stop; i++) await stageFile(group[i], i, nonce);
  if (stop) return;
  const previous = group.map(({ s, why, due, attempts, history }) => ({ s, why, due, attempts, history }));
  const attempts = attempt + 1;
  function record(i, result) {
    const history = previous[i].history.slice();
    history[attempt] = result;
    return { attempts, history };
  }
  await saveGroup(
    group,
    group.map((_, i) => ({ s: "sending", why: "提交中断，结果未知", due: 0, ...record(i, "sending") })),
  );
  if (stop) return saveGroup(group, previous);
  const files = group.map(({ name, kind, hash }) => ({ name, kind, hash }));
  const reply = await message({ op: "send", nonce, files }).catch(() => null);
  if (reply?.aborted) {
    await saveGroup(group, previous);
    throw Error(reply.aborted);
  }
  const limited = reply?.limited || reply?.results?.some((x) => x?.s === "limit");
  const extras = {};
  if (limited) {
    cooldown = Date.now() + [60, 120, 300, 600][attempt] * 1000;
    extras[cooldownKey()] = cooldown;
    note("佳明限流，整队等待后自动继续");
  }
  // Match by content, not by the order the page happened to finish in.
  // Missing or conflicting entries must never trigger an automatic replay.
  const byHash = new Map();
  for (const item of reply?.results || []) {
    if (!item?.hash) continue;
    byHash.set(item.hash, byHash.has(item.hash) ? null : item);
  }
  const results = group.map((row, i) => {
    const result = byHash.get(row.hash) || {};
    const { s } = result;
    if (s === "ok" || s === "dup")
      return { s, why: result.why || "", due: 0, ...record(i, s) };
    const definite = ["retry", "limit", "rejected"].includes(s);
    if (!definite) {
      if (s === "device" || s === "pause")
        return { ...previous[i], why: result.why || reply.pause };
      return {
        s: attempt === MAX_RETRIES ? "unknown" : "review",
        why: result.why || "未收到明确结果，请核对后再补传",
        due: 0, ...record(i, "review"),
      };
    }
    const why = outcomes[s];
    if (attempt === MAX_RETRIES)
      return { s: "failed", why, due: 0, ...record(i, s) };
    const due = Math.max(cooldown, Date.now() + [10, 30, 90][attempt] * 1000);
    return { s: "retry", why, due, ...record(i, s) };
  });
  await saveGroup(group, results, extras);
  if (reply?.pause) throw Error(reply.pause);
}

async function processBatch(one, manual = false) {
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
      await restoreProgress();
      const pendingRows = rows.filter(manual ? canReview : pending);
      if (manual && pendingRows.length && !confirm(
        "请确认所选的 " + pendingRows.length + " 个待核对文件在佳明中均不存在。继续补传？"
      )) return;
      const selected = one ? pendingRows.slice(0, 1) : pendingRows;
      if (!selected.length) {
        info(rows.some(isFailure) ? "无待处理记录，可导出失败文件夹。" : "没有待处理的记录。");
        return;
      }
      const size = Number($("batch").value);
      const initial = [1, 5, 10, 25, 50].includes(size) ? size : 10;
      // A manual review authorizes one new submission per checked file.
      // If it is ambiguous again, do not re-send it in subsequent rounds.
      const approved = new Set(manual ? selected : []);
      // Finish the first pass before retries. A slow file never blocks new records.
      for (let attempt = 0; attempt <= MAX_RETRIES && !stop; attempt++) {
        const queue = selected.filter((r) => (pending(r) || approved.has(r)) && r.attempts === attempt);
        if (!queue.length) continue;
        if (attempt) queue.sort((a, b) => a.due - b.due);
        const maxBatch = attempt ? RETRY_BATCHES[attempt - 1] : initial;
        const phase = attempt ? "重试 " + attempt + "/" + MAX_RETRIES : "首轮";
        $("progress").max = queue.length;
        $("progress").value = 0;
        note(phase + "　" + queue.length + " 个文件，每批最多 " + maxBatch + " 个");
        let singleOnly = false;
        for (let i = 0; i < queue.length && !stop; ) {
          // Wait for the whole candidate group so staggered deadlines don't
          // turn a retry round into a stream of single-file submissions.
          let group = nextGroup(queue, i, singleOnly ? 1 : maxBatch);
          await waitUntil(Math.max(cooldown, ...group.map(r => r.due)));
          if (stop) break;
          const ready = await prepare();
          if (stop) break;
          if (!ready.multiple && !singleOnly && maxBatch > 1)
            note("网页当前未启用多选，自动改用单文件模式");
          singleOnly = !ready.multiple;
          if (singleOnly) group = group.slice(0, 1);
          const end = i + group.length;
          info(phase + "　" + (i + 1) + (group.length > 1 ? "–" + end : "") +
            " / " + queue.length + "　" + describe(group));
          await submitGroup(group, ready.nonce, attempt);
          for (const row of group) approved.delete(row);
          if (stop && group.some((r) => r.attempts === attempt)) break;
          for (const row of group) note(row.name + "　" + titles[row.s] + " " + row.why);
          i = end;
          if (i === group.length || i % 25 < group.length) summary();
          $("progress").value = i;
          if (i < queue.length && !stop) await sleep(1000);
        }
      }
      const failed = rows.filter(isFailure).length;
      const end = one ? "试传结束。" : manual ? "补传结束。" : "全部处理结束。";
      info(stop ? "已暂停，进度已保存。" : end + (failed ?
        "共 " + failed + " 个文件失败或待核对，可导出失败文件夹。" : "请在佳明网页核对结果。"));
    } catch (e) {
      info(e.message);
      note("已暂停，进度已保存。请检查导入页后续传。");
    } finally {
      summary();
      controls(false);
    }
  });
}
$("test").onclick = () => processBatch(true);
$("start").onclick = () => processBatch(false);
$("resend").onclick = () => processBatch(false, true);

function csv(data) {
  const quote = (v) =>
    '"' + String(v).replace(/^[=+@\-\t\r]/, "'$&").replaceAll('"', '""') + '"';
  return new Blob(["\uFEFF" + data.map((line) => line.map(quote).join(",")).join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
}
const headers = ["文件", "状态", "说明", "SHA256", "首轮", "重试1", "重试2", "重试3", "重试次数"];
function reportRow(r) {
  const history = Array.from({ length: MAX_RETRIES + 1 }, (_, i) => outcomes[r.history[i]] || "");
  return [r.path, titles[r.s], r.why, r.hash, ...history, Math.max(0, r.attempts - 1)];
}
$("save").onclick = () => {
  const data = [headers, ...rows.map(reportRow), ...skips.map((line) => [...line, ...Array(headers.length - line.length).fill("")])];
  const a = document.createElement("a");
  a.download = "Garmin-导入结果.csv";
  a.href = URL.createObjectURL(csv(data));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};

async function writeFile(dir, name, blob) {
  const file = await dir.getFileHandle(name, { create: true });
  const out = await file.createWritable();
  try {
    await out.write(blob);
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
}
function exportName(name, index) {
  // Use a flat, numbered namespace. Never interpret paths from ZIPs as local paths.
  const dot = name.lastIndexOf(".");
  const stem = name.slice(0, dot).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
  return String(index + 1).padStart(5, "0") + "-" +
    Array.from(stem).slice(0, 54).join("") + name.slice(dot);
}
$("export").onclick = async () => {
  const files = rows.filter(isFailure);
  if (busy || !files.length) return;
  if (typeof showDirectoryPicker !== "function") {
    info("当前浏览器不支持写入文件夹，请使用桌面版 Chrome 或 Edge。");
    return;
  }
  controls(true);
  $("stop").disabled = true;
  const before = $("state").textContent;
  try {
    const parent = await showDirectoryPicker({ mode: "readwrite" });
    const name = "Garmin-Failed-" + new Date().toISOString().slice(0, 19).replace(/:/g, "-") +
      "-" + crypto.randomUUID().slice(0, 8);
    const dir = await parent.getDirectoryHandle(name, { create: true });
    const list = [[...headers, "导出文件", "写入结果"]];
    let written = 0;
    for (const [i, row] of files.entries()) {
      info("正在导出 " + (i + 1) + " / " + files.length);
      const filename = exportName(row.name, i);
      try {
        const blob = await row.load();
        if ((await fingerprint(blob)) !== row.hash) throw Error("源文件已改变，请重新扫描");
        await writeFile(dir, filename, blob);
        list.push([...reportRow(row), filename, "成功"]);
        written++;
      } catch (e) {
        list.push([...reportRow(row), "", e.message]);
        note(row.name + "　导出失败：" + e.message);
      }
    }
    await writeFile(dir, "失败清单.csv", csv(list));
    info("已导出 " + written + " / " + files.length + " 个文件和失败清单到 " + name +
      (written < files.length ? "。部分文件未写入，请查看清单。" : ""));
  } catch (e) {
    info(e.name === "AbortError" ? before : "导出未完成：" + e.message);
  } finally {
    controls(false);
  }
};
