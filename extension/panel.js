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
  for (const id of ["open", "kind", "profile", "pick", "dir", "review", "batch"])
    $(id).disabled = b;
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
      size: f.blob.size,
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
      if (x.protocol !== 2) throw Error("扩展已更新，请重新打开佳明导入页");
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
    info("等待 " + Math.ceil((end - Date.now()) / 1000) + " 秒后重试");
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
        r.s === "retry" ||
        r.due > Date.now() ||
        group.some(
          (x) =>
            x.name.toLowerCase().includes(r.name.toLowerCase()) ||
            r.name.toLowerCase().includes(x.name.toLowerCase()),
        ))
    )
      break;
    group.push(r);
    total += r.size;
    if (r.s === "retry") break;
  }
  return group;
}
async function saveGroup(group, states) {
  const changes = Object.fromEntries(group.map((row, i) => [row.id, states[i]]));
  await storage.set(changes);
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
// A batch is a single page submission. Persist every member before it can leave the extension.
async function submitGroup(group, nonce, attempt) {
  for (let i = 0; i < group.length && !stop; i++) await stageFile(group[i], i, nonce);
  if (stop) return;
  const previous = group.map(({ s, why, due }) => ({ s, why, due }));
  await saveGroup(
    group,
    group.map(() => ({ s: "sending", why: "提交中断时请到官网核对", due: 0 })),
  );
  const files = group.map(({ name, kind, hash }) => ({ name, kind, hash }));
  const reply = await message({ op: "send", nonce, files }).catch(() => null);
  if (reply?.aborted) {
    await saveGroup(group, previous);
    throw Error(reply.aborted);
  }
  const uncertain = () => ({ s: "review", why: "提交结果未知，请在导入页核对", due: 0 });
  const results = group.map((row, i) => {
    const item = reply?.results?.[i];
    if (!item || item.hash !== row.hash) return uncertain();
    const { s, why } = item;
    if (s === "retry" || s === "limit") {
      const seconds = (s === "limit" ? [60, 120, 300, 600] : [10, 30, 90, 180])[attempt];
      return {
        s: "retry",
        why: s === "limit" ? "网站限流" : "网页报告失败",
        due: Date.now() + 1000 * seconds,
      };
    }
    return ["ok", "dup", "rejected", "review", "done"].includes(s)
      ? { s, why: why || "", due: 0 }
      : uncertain();
  });
  await saveGroup(group, results);
  if (reply?.pause) throw Error(reply.pause);
}
async function sendGroup(group, nonce) {
  await submitGroup(group, nonce, 0);
  if (stop || group.some((r) => r.s === "review")) return;
  // Never replay an entire batch. Only files with explicit temporary failures are retried.
  for (const row of group) {
    for (let i = 1; row.s === "retry" && i <= 3 && !stop; i++) {
      note(row.name + "　" + row.why + "，准备重试 " + i + "/3");
      await waitUntil(Math.max(...group.map((r) => r.due)));
      if (stop) return;
      const ready = await prepare();
      if (stop) return;
      await submitGroup([row], ready.nonce, i);
      if (row.s === "review") return;
    }
    if (row.s === "retry" && row.why === "网站限流") return;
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
      const requested = one || review ? 1 : Number($("batch").value);
      let capacity = [1, 5, 10, 25, 50].includes(requested) ? requested : 1;
      let fails = 0;
      for (let i = 0; i < q.length && !stop; ) {
        await waitUntil(q[i].due);
        if (stop) break;
        const ready = await prepare();
        if (stop) break;
        if (!ready.multiple && capacity > 1) {
          capacity = 1;
          note("网页当前未启用多选，本轮改用单文件模式");
        }
        const group = nextGroup(q, i, capacity);
        const end = i + group.length;
        info(
          i + 1 + (group.length > 1 ? "–" + end : "") + " / " + q.length + "　" + describe(group),
        );
        await sendGroup(group, ready.nonce);
        if (stop && group.some((r) => r.s === "new")) break;
        for (const row of group) {
          note(row.name + "　" + titles[row.s] + " " + row.why);
          fails = row.s === "retry" ? fails + 1 : 0;
        }
        i = end;
        if (i === group.length || i % 25 < group.length) summary();
        $("progress").value = i;
        if (group.some((r) => r.s === "review")) {
          info("结果不明确，已暂停。请核对官网和 CSV，继续时默认跳过待核对项。");
          return;
        }
        if (group.some((r) => r.why === "网站限流") || fails >= 3) {
          info("连续失败或持续限流，已暂停。请稍后再继续。");
          return;
        }
        if (i < q.length && !stop) await sleep(1000);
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
