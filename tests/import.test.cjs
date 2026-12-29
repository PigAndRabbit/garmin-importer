const vm = require("vm"),
  fs = require("fs"),
  assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const read = (n) => fs.readFileSync(path.join(__dirname, "..", n), "utf-8");
const sample = execFileSync(process.env.PYTHON || "python3", [path.join(__dirname, "fixtures.py")]);
// One isolated content-script context per navigation. Time advances without real sleeps.
function harness(multiple = false) {
  const db = {},
    els = {},
    seen = [],
    seq = [
      "上传失败",
      "Import Complete",
      "This file has already been uploaded",
      "View Activity",
      "导入成功",
    ];
  const batches = [];
  let clock = 0,
    listener;
  function createTab() {
    const box = { multiple, files: [], accept: ".fit,.gpx,.tcx", dispatchEvent() {} },
      body = { innerText: "导入数据" };
    const btn = {
      innerText: "导入数据",
      getAttribute() {
        return "";
      },
      getClientRects() {
        return [1];
      },
      matches() {
        return false;
      },
      click() {
        const files = Array.from(box.files, (f) => f.name);
        batches.push(files);
        seen.push(...files);
        const result = files
          .map((n) => (files.length > 1 ? n + " " : "") + (seq.shift() || "成功导入"))
          .join("\n");
        body.innerText += "\n" + result;
      },
    };
    const context = {
      crypto,
      Uint8Array,
      DataView,
      TextDecoder,
      File,
      Blob,
      Event,
      atob,
      Date: { now: () => clock },
      setTimeout: (f, n) => {
        clock += n;
        f();
      },
      DataTransfer: class {
        constructor() {
          this.files = [];
          this.items = { add: (x) => this.files.push(x) };
        }
      },
      location: { origin: "https://connect.garmin.com", pathname: "/app/import-data" },
      document: {
        body,
        querySelector: () => null,
        querySelectorAll: (q) => (q.startsWith("input") ? [box] : [btn]),
      },
      getComputedStyle: () => ({ visibility: "visible" }),
      chrome: {
        runtime: { id: "A", getURL: (x) => x, onMessage: { addListener: (f) => (listener = f) } },
      },
    };
    vm.runInNewContext(read("common.js") + "\n" + read("bridge.js"), context);
  }
  const chrome = {
    storage: {
      local: {
        get: async (ids) => Object.fromEntries(ids.map((i) => [i, db[i]])),
        set: async (kv) => Object.assign(db, kv),
      },
    },
    tabs: {
      create: async () => {
        createTab();
        return { id: 1 };
      },
      reload: async () => createTab(),
      sendMessage: async (id, m) =>
        new Promise((resolve) => {
          listener(m, { id: "A", url: "panel.html" }, resolve);
        }),
    },
  };
  const context = {
    Uint8Array,
    Uint32Array,
    DataView,
    crypto,
    File,
    Blob,
    console,
    atob,
    btoa,
    TextDecoder,
    Response,
    TransformStream,
    DecompressionStream,
    Date: class extends Date {
      static now() {
        return clock;
      }
    },
    setTimeout: (f, n) => {
      clock += n;
      f();
    },
    chrome,
    navigator: { locks: { request: (n, o, f) => f(true) } },
    confirm: () => true,
    document: {
      getElementById: (id) =>
        (els[id] ??= {
          checked: false,
          value: id == "profile" ? "global" : "all",
          textContent: "",
          removeAttribute() {},
        }),
    },
    assert,
    makeRecords: (n) =>
      Array.from(
        { length: n },
        (_, i) =>
          new File(['<gpx version="1.1">' + i + "</gpx>"], String(i).padStart(5, "0") + ".gpx"),
      ),
    sample: new File([sample], "sample.zip"),
    seen,
    db,
    seq,
  };

  vm.createContext(context);
  vm.runInContext(["common.js", "zip.js", "panel.js"].map(read).join("\n"), context);
  return {
    seq,
    seen,
    batches,
    db,
    run: (code) => vm.runInContext(code, context),
    now: () => clock,
  };
}
test("manifest and UI use local, packaged resources", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.permissions, ["storage"]);
  assert.equal(m.content_scripts.length, 1);
  assert.deepEqual(m.content_scripts[0].matches, [
    "https://connect.garmin.com/app/import-data*",
    "https://connect.garmin.com/modern/import-data*",
  ]);
  const html = read("panel.html");
  for (const [, file] of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(read(file).length);
  for (const [, id] of read("panel.js").matchAll(/\$\("([a-z]+)"\)/g))
    assert.ok(html.includes('id="' + id + '"'));
});
test("scans nested ZIPs, filters by type and skips duplicate contents", async () => {
  const { run } = harness();
  await run("scan([sample])");
  assert.equal(run("rows.length"), 12);
  assert.equal(run("skips.length"), 3);
  assert.equal(run('rows.filter(x=>x.kind==="wellness").length'), 5);
  assert.equal(run('rows.filter(x=>x.kind==="xml").length'), 2);
  assert.equal(run('rows.some(x=>x.name==="tracking.fit")'), true);
  assert.equal(run("rows[0].kind"), "activity");
  await run('$("kind").value="activity";scan([sample])');
  assert.equal(run("rows.length"), 4);
});
test("sends in chunks, retries temporary failures and skips finished items on restart", async () => {
  const { run, seen } = harness();
  await run("scan([sample])");
  await run('$("open").onclick()');
  await run("processBatch(true)");
  assert.equal(seen.length, 2);
  assert.equal(run("rows[0].s"), "done");
  await run("processBatch(false)");
  assert.equal(seen.length, 13);
  assert.deepEqual(seen.slice(0, 5), ["0.fit", "0.fit", "1.fit", "2.fit", "big.fit"]);
  assert.equal(run("rows[1].s"), "dup");
  assert.equal(run("rows[2].s"), "ok");
  await run("scan([sample])");
  await run("processBatch(false)");
  assert.equal(seen.length, 13);
  await run('$("profile").value="second";scan([sample])');
  assert.equal(run("rows[0].s"), "new");
});
test("rate limits back off and stop after three retries", async () => {
  const { run, seq, seen, now } = harness();
  seq.splice(0, seq.length, ...Array(4).fill("Too many requests"));
  await run("scan([sample])");
  await run('$("open").onclick()');
  await run("processBatch(false)");
  assert.equal(seen.length, 4);
  assert.ok(now() >= 480000);
  assert.equal(run("rows[0].s"), "retry");
  assert.equal(run("rows[1].s"), "new");
});
test("login error after clicking and unknown result never trigger automatic replay", async () => {
  const { run, seq, seen } = harness();
  seq.splice(0, seq.length, "发生意外错误", "未知错误");
  await run("scan([sample])");
  await run('$("open").onclick()');
  await run("processBatch(false)");
  assert.equal(run("rows[0].s"), "review");
  await run("scan([sample])");
  await run("processBatch(false)");
  assert.deepEqual(seen, ["0.fit", "1.fit"]);
  assert.equal(run("rows[1].s"), "review");
  for (const s of ["sending", "rejected", "review", "done", "dup", "ok"])
    assert.equal(run('canSend("' + s + '",false)'), false);
});
test("recognizes Chinese and English import results", () => {
  const { run } = harness();
  for (const [s, expected] of [
    ["上传时发生错误，请重试", "retry"],
    ["不支持此文件", "rejected"],
    ["文件已上傳", "dup"],
    ["上传失败", "retry"],
    ["This file has already been uploaded", "dup"],
    ["View Activity", "ok"],
    ["请重新登录", "pause"],
    ["Too many requests", "limit"],
  ]) {
    assert.equal(run("classify(" + JSON.stringify(s) + ")"), expected);
  }
});

async function runQueue(count, capacity = 10, multiple = true, results = []) {
  const h = harness(multiple);
  h.seq.splice(0, h.seq.length, ...results);
  await h.run("scan(makeRecords(" + count + "))");
  await h.run('$("open").onclick()');
  h.run('$("batch").value="' + capacity + '"');
  await h.run("processBatch(false)");
  return h;
}
test("100 records need 10 submissions at the default batch size", async () => {
  const h = await runQueue(100);
  assert.equal(h.batches.length, 10);
  assert.equal(new Set(h.seen).size, 100);
  assert.equal(h.run("rows.every(x=>x.s==='ok')"), true);
  assert.equal((await runQueue(100, 25)).batches.length, 4);
  assert.equal((await runQueue(100, 50)).batches.length, 2);
  assert.equal((await runQueue(100, 1)).batches.length, 100);
});
test("multi-select unavailable: use one file at a time", async () => {
  const h = await runQueue(5, 10, false);
  assert.deepEqual(
    h.batches.map((x) => x.length),
    [1, 1, 1, 1, 1],
  );
});
test("mixed results retry only the explicitly failed item", async () => {
  const h = await runQueue(4, 10, true, [
    "成功导入",
    "上传失败",
    "This file has already been uploaded",
    "不支持",
    "View Activity",
  ]);
  assert.deepEqual(
    h.batches.map((x) => x.length),
    [4, 1],
  );
  assert.equal(h.batches[1][0], "00001.gpx");
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok,dup,rejected");
  await h.run("scan(makeRecords(4))");
  await h.run("processBatch(false)");
  assert.equal(h.seen.length, 5);
});
test("generic completion cannot mark an unidentified item as successful", async () => {
  const h = await runQueue(3, 10, true, ["导入成功", "Import Complete", "查看活动"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,done,ok");
  assert.equal(h.seen.length, 3);
});
test("partial ambiguity keeps confirmed successes and pauses for review", async () => {
  const h = await runQueue(3, 10, true, ["导入成功", "未知错误", "上传失败"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,review,retry");
  assert.equal(h.batches.length, 1);
  await h.run("processBatch(false)");
  assert.equal(h.batches[1][0], "00002.gpx");
  assert.equal(h.seen.length, 4);
});
test("batch boundaries protect filename mapping and limit memory", () => {
  const { run } = harness();
  const count = (source) => run("nextGroup(" + JSON.stringify(source) + ",0,10).length");
  const a = { name: "1.fit", kind: "activity", size: 10485760 };
  assert.equal(count([a, { ...a, name: "2.fit" }]), 1);
  assert.equal(count([a, { ...a, name: "11.fit", size: 1 }]), 1);
  assert.equal(count([a, { ...a, name: "2.fit", kind: "wellness", size: 1 }]), 1);
  assert.equal(count([a, { ...a, name: "2.fit", size: 1 }]), 2);
});

test("both READMEs link to each other and the verified flat download", () => {
  const download = "https://github.com/PigAndRabbit/garmin-importer/raw/refs/heads/main/downloads/GarminImport.zip";
  for (const [doc, other] of [["README.md", "README.en.md"], ["README.en.md", "README.md"]]) {
    const body = read(doc);
    assert.ok(body.includes("](" + other + ")"));
    assert.ok(body.includes("](" + download + ")"));
  }
  execFileSync(process.env.PYTHON || "python3", [
    path.join(__dirname, "..", "scripts", "package.py"),
    "--check",
  ]);
});
