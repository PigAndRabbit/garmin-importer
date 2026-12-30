const vm = require("vm"),
  fs = require("fs"),
  assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const read = (n) => fs.readFileSync(path.join(__dirname, "..", n), "utf-8");
const sample = execFileSync(process.env.PYTHON || "python3", [path.join(__dirname, "fixtures.py")]);
// One isolated content-script context per navigation. Time advances without real sleeps.
function harness(multiple = false, renderRows = null) {
  const db = {},
    els = {},
    seen = [],
    seq = [
      "上传失败",
      "上传失败",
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
        querySelectorAll: (q) => {
          if (q.startsWith("input")) return [box];
          if (q.startsWith("button")) return [btn];
          if (renderRows && q.startsWith("tr") && box.files.length)
            return renderRows(box.files, clock);
          return [];
        },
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
    confirm: () => assert.fail("unexpected confirmation dialog"),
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
    setPicker: (picker) => { context.showDirectoryPicker = picker; },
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
  assert.deepEqual(seen, ["0.fit", "0.fit", "0.fit"]);
  assert.equal(run("rows[0].s"), "dup");
  await run("processBatch(false)");
  assert.equal(seen.length, 14);
  assert.deepEqual(seen.slice(3, 6), ["1.fit", "2.fit", "big.fit"]);
  assert.equal(run("rows[1].s"), "ok");
  await run("scan([sample])");
  await run("processBatch(false)");
  assert.equal(seen.length, 14);
  await run('$("profile").value="second";scan([sample])');
  assert.equal(run("rows[0].s"), "new");
});
test("rate limits back off, stop at three retries and persist the cooldown", async () => {
  const h = await runQueue(1, 1, false, Array(4).fill("Too many requests"));
  assert.equal(h.seen.length, 4);
  assert.ok(h.now() >= 480000);
  assert.equal(h.run("rows[0].s"), "failed");
  const then = h.now();
  await h.run("scan(makeRecords(2))");
  await h.run("processBatch(false)");
  assert.equal(h.seen[4], "00001.gpx");
  assert.ok(h.now() - then >= 600000);
});
test("an actual sign-in prompt pauses the queue and preserves progress", async () => {
  const h = await runQueue(2, 1, false, ["请重新登录"]);
  assert.equal(h.run("rows.map(x=>x.s).join()"), "new,new");
  assert.equal(h.seen.length, 1);
  await h.run("scan(makeRecords(2))");
  await h.run("processBatch(false)");
  assert.deepEqual(h.seen, ["00000.gpx", "00000.gpx", "00001.gpx"]);
});
test("recognizes Chinese and English import results", () => {
  const { run } = harness();
  for (const [s, expected] of [
    ["上传时发生错误，请重试", "retry"],
    ["不支持此文件", "rejected"],
    ["文件已上傳", "dup"],
    ["已存在", "dup"],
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
test("mixed results preserve confirmed outcomes and retry only unresolved files", async () => {
  const h = await runQueue(4, 10, true, [
    "成功导入", "上传失败", "This file has already been uploaded", "不支持",
    "View Activity", "文件已上传",
  ]);
  assert.deepEqual(h.batches.map((x) => x.length), [4, 2]);
  assert.deepEqual(h.seen.slice(4), ["00001.gpx", "00003.gpx"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok,dup,dup");
  await h.run("scan(makeRecords(4))");
  await h.run("processBatch(false)");
  assert.equal(h.seen.length, 6);
});
test("single-file completion is a success and survives rescan without replay", async () => {
  const h = await runQueue(1, 10, true, ["导入完成"]);
  assert.equal(h.run("rows[0].s"), "ok");
  assert.equal(h.run("rows[0].why"), "网页：导入完成");
  assert.equal(h.seen.length, 1);
  await h.run("scan(makeRecords(1))");
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 1);
});
test("completion in a named row is distinct from a batch heading", async () => {
  const h = await runQueue(4, 10, true, [
    "导入完成", "已上传", "上传失败", "Import Complete", "匯入完成",
  ]);
  assert.deepEqual(h.batches.map(x=>x.length), [4,1]);
  assert.equal(h.seen[4], "00002.gpx");
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,dup,ok,ok");
});
test("a batch-only heading does not turn unresolved files into successes", async () => {
  const h = await runQueue(3, 10, true, [
    "导入成功", "12 KB\n导入完成", "已上传", "上传失败", "上传失败", "上传失败",
  ]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,review,dup");
  assert.equal(h.seen.length, 3);
  await h.run("scan(makeRecords(3))");
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 3);
});
test("single-file completion does not override errors, negative text or progress", async () => {
  for (const result of ["导入完成\n上传失败", "尚未导入完成", "导入完成\n请重试", "导入完成\n正在导入"]) {
    const h = await runQueue(1, 1, true, [result, "已上传"]);
    const failed = /上传失败|请重试/.test(result);
    assert.equal(h.seen.length, failed ? 2 : 1, result);
    assert.equal(h.run("rows[0].s"), failed ? "dup" : "review");
  }
});
test("table cells can contain split completion labels or delayed explicit failures", async () => {
  const h = harness(true, (files, clock) => files.map(f => ({
    firstChild: true, innerText: f.name + "\n21 KB\n" +
      (f.name === "00001.gpx" && clock >= 2000 ? "上传失败" : "导入完\n成"),
    getAttribute: () => "", getClientRects: () => [1], querySelectorAll: () => [],
  })));
  h.seq.splice(0, h.seq.length, "21 KB", "21 KB\n导入完成");
  await h.run("scan(makeRecords(2))");
  await h.run('$("open").onclick()');
  h.run('$("batch").value="10"');
  await h.run('$("start").onclick()');
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,failed");
  assert.deepEqual(h.seen, ["00000.gpx", ...Array(4).fill("00001.gpx")]);
});
test("ten-file mixed completion from a real-world pattern does not stop the next batch", async () => {
  const h = await runQueue(12, 10, true, [
    ...Array(6).fill("导入完成"), ...Array(4).fill("文件已上传"),
    "导入成功", "文件已上传",
  ]);
  assert.deepEqual(h.batches.map((x) => x.length), [10, 2]);
  assert.equal(h.run("rows.filter(r => r.s === 'ok').length"), 7);
  assert.equal(h.run("rows.every(r => !pending(r) && !isFailure(r))"), true);
});
test("even consecutive failures run in rounds and stop permanently at four attempts", async () => {
  const h = await runQueue(4, 3, true, [
    "上传失败", "上传失败", "导入失败", "导入成功",
    "上传失败", "不支持", "已经上传过", "上传失败", "上传失败", "上传失败", "未知错误",
  ]);
  assert.deepEqual(h.seen.map(f => Number(f.slice(0, 5))), [0,1,2,3,0,1,2,0,1,0,1]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "failed,unknown,dup,ok");
  assert.equal(h.run("rows.map(r=>r.attempts).join()"), "4,4,2,1");
  assert.match(h.run('$("export").textContent'), /（2）/);
  await h.run('$("files").onchange({target:{files:makeRecords(4)}})');
  assert.equal(h.run('$("export").disabled'), false);
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 11);
});
test("restore older unresolved states and never grant extra attempts after interruption", async () => {
  const h = harness();
  await h.run("scan(makeRecords(7))");
  h.run(`["review","done","rejected","retry","sending","sending","ok"].forEach((s,i) =>
    db[rows[i].id] = {s, attempts: i === 4 ? 4 : i === 5 ? 3 : undefined})`);
  h.seq.splice(0, h.seq.length, ...Array(20).fill("上传失败"));
  await h.run('$("open").onclick()');
  await h.run('$("start").onclick()');
  assert.deepEqual([0,1,2,3,4,5,6].map(i=>h.seen.filter(f=>f===`0000${i}.gpx`).length),
    [0,0,3,3,0,0,0]);
  assert.equal(h.run("rows[4].s"), "unknown");
});
test("pause while waiting and resume without losing the retry count", async () => {
  const h = harness();
  h.seq.splice(0,h.seq.length,...Array(5).fill("上传失败"));
  await h.run("scan(makeRecords(1))");
  await h.run('$("open").onclick()');
  h.run(`const originalWait = waitUntil;
    waitUntil = async end => { if (rows[0].attempts === 2) $("stop").onclick(); else await originalWait(end); }`);
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 2);
  h.run("waitUntil = originalWait");
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 4);
  assert.equal(h.run("rows[0].s"), "failed");
});
function mockFolder(h) {
  h.run(`const output = new Map();
    globalThis.showDirectoryPicker = async options => {
      assert.equal(options.mode, "readwrite");
      return { getDirectoryHandle: async (name, flags) => {
        assert.match(name, /^Garmin-Failed-/);
        assert.ok(flags.create);
        return { getFileHandle: async filename => {
          assert.ok(!output.has(filename));
          return { createWritable: async () => ({
            write: async blob => output.set(filename, blob), close: async () => {},
          }) };
        }};
      }};
    };`);
}
test("export only exhausted files from nested ZIPs, with original bytes and mapped CSV", async () => {
  const h = harness();
  await h.run("scan([sample])");
  h.run(`rows[0].s="failed";rows[6].s="unknown";rows[1].s="dup";rows[2].s="retry";
    rows[0].attempts=rows[6].attempts=4; rows[0].why="网页拒绝文件";`);
  mockFolder(h);
  await h.run('$("export").onclick()');
  assert.equal(h.run("output.size"), 3);
  const names = Array.from(h.run("[...output.keys()]"));
  assert.equal(names[0], "00001-0.fit");
  assert.equal(names[1], "00002-0.FIT");
  assert.equal(names[2], "失败清单.csv");
  for (const i of [0, 6]) {
    assert.equal(await h.run(`fingerprint(output.get(exportName(rows[${i}].name, ${i ? 1 : 0})))`),
      h.run(`rows[${i}].hash`));
  }
  const report = await h.run('output.get("失败清单.csv").text()');
  assert.match(report, /files.zip!\/0.fit/);
  assert.match(report, /网页拒绝文件/);
  assert.match(report, /重试后仍未确认/);
  assert.match(report, /"3","00002-0.FIT","成功"/);
  assert.equal(report.trim().split("\n").length, 3);
});
test("export handles cancel, filename collisions, path separators and changed files", async () => {
  const h = await runQueue(2, 1, false, Array(8).fill("上传失败"));
  h.run(`globalThis.showDirectoryPicker = async () => { throw {name:"AbortError"} };`);
  await h.run('$("export").onclick()');
  assert.equal(h.run('$("export").disabled'), false);
  assert.doesNotMatch(h.run('exportName("../a/b:c.gpx",0)'), /[/:]/);
  assert.equal(h.run('exportName("a.fit",0) !== exportName("a.fit",1)'), true);
  mockFolder(h);
  h.run('rows[0].load = async () => new Blob(["changed"])');
  await h.run('$("export").onclick()');
  assert.equal(h.run("output.size"), 2);
  assert.match(await h.run('output.get("失败清单.csv").text()'), /源文件已改变/);
  assert.match(h.run('$("state").textContent'), /1 \/ 2/);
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

test("one click through on-disk export after rescan, including same-name sources", async (t) => {
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "garmin-export-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const h = harness(true);
  h.seq.splice(0, h.seq.length, "导入失败", "上传失败", "文件已上传",
    ...Array(5).fill("导入失败"), "未知错误");
  const scanFiles = 'scan(makeRecords(3).map(file => new File([file], "ride.gpx")))';
  await h.run(scanFiles);
  await h.run('$("open").onclick()');
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length, 9);
  await h.run(scanFiles);
  let target;
  h.setPicker(async () => ({
    async getDirectoryHandle(name) {
      target = path.join(tmp, name);
      fs.mkdirSync(target);
      return {
        async getFileHandle(filename) {
          const dest = path.join(target, filename);
          return { createWritable: async () => ({
            async write(blob) {
              fs.writeFileSync(dest, new Uint8Array(await blob.arrayBuffer()), { flag: "wx" });
            },
            async close() {},
            async abort() {},
          }) };
        },
      };
    },
  }));
  await h.run('$("export").onclick()');
  assert.deepEqual(fs.readdirSync(target).sort(), ["00001-ride.gpx", "00002-ride.gpx", "失败清单.csv"]);
  for (let i = 0; i < 2; i++) {
    const file = fs.readFileSync(path.join(target, "0000" + (i + 1) + "-ride.gpx"), "utf8");
    assert.equal(file, '<gpx version="1.1">' + i + "</gpx>");
  }
  const report = fs.readFileSync(path.join(target, "失败清单.csv"), "utf8");
  assert.match(report, /重试失败/);
  assert.match(report, /重试后仍未确认/);
  assert.doesNotMatch(report, /已存在/);
});

test("successful uploads and existing files have different evidence, never replay either", async () => {
  const h = await runQueue(9, 10, true, [
    "您的文件已成功导入。", "您的活动已成功上传。", "您的上传已成功。",
    "已上传", "已上传过", "文件已上傳", "您的檔案已成功匯入。",
    "Your upload was successful.", "This activity has already been imported.",
  ]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok,ok,dup,dup,dup,ok,ok,dup");
  assert.equal(h.batches.length, 1);
  await h.run("scan(makeRecords(9))");
  assert.match(h.run("reportRow(rows[0])[2]"), /成功导入/);
  assert.match(h.run("reportRow(rows[3])[2]"), /已上传/);
  assert.match(h.run('$("log").textContent'), /成功上传/);
  for (const t of ["未成功导入", "Not successfully imported", "Your upload was unsuccessful",
    "上传未成功", "上传中", "已上传 1/10", "已上传，但导入失败", "导入完成", "Import Complete"]) {
    assert.ok(!["dup","ok"].includes(h.run("classify(" + JSON.stringify(t) + ")")), t);
  }
});

test("resolve reordered, truncated table labels and delayed status icons without guessing by position", async () => {
  const attr = (key, value) => ({
    getAttribute: k => k === key ? value : "", getClientRects: () => [1],
  });
  function row(name, status) {
    return {
      firstChild: true, innerText: "000…\n21 KB", getAttribute: () => "", getClientRects: () => [1],
      querySelectorAll: () => [attr("title", name), attr("aria-label", status)],
    };
  }
  const h = harness(true, ([a,b], clock) => [
    row(b.name, "已上传"), row(a.name, clock < 2000 ? "" : "您的文件已成功导入"),
  ]);
  h.seq.splice(0, h.seq.length, "导入完成", "导入完成");
  await h.run("scan(makeRecords(2))");
  await h.run('$("open").onclick()');
  h.run('$("batch").value="10"');
  await h.run('$("start").onclick()');
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,dup");
  assert.equal(h.batches.length, 1);
});
test("a device registration prompt saves confirmed rows and preserves the retry budget", async () => {
  const h = await runQueue(3, 10, true, [
    "导入完成", "抱歉，您的上传失败。 注册您的设备，然后重试。", "已上传",
  ]);
  assert.match(h.run('$("state").textContent'), /注册设备/);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,new,dup");
  assert.equal(h.run("rows[1].attempts"), 0);
  assert.equal(h.batches.length, 1);
  await h.run("scan(makeRecords(3))");
  await h.run('$("start").onclick()');
  assert.deepEqual(h.batches[1], ["00001.gpx"]);
  assert.equal(h.run("rows[1].attempts"), 1);
});
test("registration on last retry pauses instead of exhausting the file", async () => {
  const h = await runQueue(1, 1, true, [
    "上传失败","上传失败","上传失败","Sorry, your upload failed. Register your device, and try again.",
  ]);
  assert.equal(h.run("rows[0].attempts"), 3);
  assert.equal(h.run("rows[0].s"), "retry");
  await h.run('$("start").onclick()');
  assert.equal(h.run("rows[0].s"), "ok");
});
test("100 failures retry in 2, 5 and 10 submissions regardless of initial size", async () => {
  const h = await runQueue(100, 10, true, Array(400).fill("上传失败"));
  assert.deepEqual(h.batches.map(x=>x.length), [
    ...Array(10).fill(10), 50, 50, ...Array(5).fill(20), ...Array(10).fill(10),
  ]);
  assert.equal(h.run("rows.every(r=>r.s==='failed' && r.attempts===4)"),true);
  for (let i = 0; i < 400; i += 100) assert.equal(new Set(h.seen.slice(i,i+100)).size, 100);
  const small = await runQueue(6,5,true,Array(24).fill("上传失败"));
  assert.deepEqual(small.batches.map(x=>x.length),[5,1,6,6,6]);
});
test("multi-select unavailable on retries still respects the three-attempt limit", async () => {
  const h = await runQueue(3, 10, false, Array(12).fill("上传失败"));
  assert.deepEqual(h.batches.map(x=>x.length), Array(12).fill(1));
});

test("one early completion must not end a batch while other rows are pending", async () => {
  const h = harness(true, ([a,b], clock) => {
    if (!b || clock < 5000) return [];
    return [{
      firstChild: true, innerText: b.name + "\t12.3 KB\t导入完成",
      getAttribute: () => "", getClientRects: () => [1], querySelectorAll: () => [],
    }];
  });
  h.seq.splice(0, h.seq.length, "导入完成", "12.3 KB");
  await h.run("scan(makeRecords(2))");
  await h.run('$("open").onclick()');
  h.run('$("batch").value="10"');
  await h.run('$("start").onclick()');
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok");
  assert.equal(h.batches.length, 1);
});
test("a missing result at timeout does not replay a settled neighbor", async () => {
  const h = await runQueue(2, 10, true, ["导入完成", "12 KB", "导入成功"]);
  assert.deepEqual(h.seen, ["00000.gpx", "00001.gpx"]);
  assert.equal(h.run("rows[1].s"), "review");
  assert.equal(h.run("rows[0].why"), "网页：导入完成");
});

test("mixed results shrink across rounds, persist per file, and survive a restart mid-retry", async () => {
  const h = harness(true);
  // First 60 fail, next 5 succeed, last 5 are duplicates. Each retry resolves a subset.
  const repeat = (n,s) => Array(n).fill(s);
  h.seq.splice(0, h.seq.length,
    ...repeat(60,"上传失败"), ...repeat(5,"导入完成"), ...repeat(5,"已上传"),
    ...repeat(22,"导入失败"), ...repeat(28,"导入完成"), ...repeat(10,"已上传"),
    ...repeat(11,"上传失败"), ...repeat(11,"导入成功"),
    ...repeat(10,"导入成功"), "文件过大");
  await h.run("scan(makeRecords(70))");
  await h.run('$("open").onclick()');
  h.run('$("batch").value="10"');
  h.run(`const baseSave = storage.set;
    storage.set = async changes => {
      await baseSave(changes);
      if (seen.length === 120 && Object.values(changes).some(x=>x.s === "ok")) $("stop").onclick();
    }`);
  await h.run('$("start").onclick()');
  assert.deepEqual(h.batches.map(b=>b.length), [...repeat(7,10), 50]);
  const resumed = harness(true);
  Object.assign(resumed.db, JSON.parse(JSON.stringify(h.db)));
  resumed.seq.splice(0, resumed.seq.length, ...h.seq);
  await resumed.run("scan(makeRecords(70))");
  await resumed.run('$("open").onclick()');
  resumed.run('$("batch").value="5"');
  await resumed.run('$("start").onclick()');
  assert.deepEqual(resumed.batches.map(b=>b.length), [10,20,2,10,1]);
  const names = h.seen.slice(0,70);
  assert.deepEqual([...h.seen, ...resumed.seen],
    [...names, ...names.slice(0,60), ...names.slice(0,22), ...names.slice(0,11)]);
  await resumed.run("scan(makeRecords(70))");
  assert.equal(resumed.run("rows.filter(isFailure).length"),1);
  assert.equal(resumed.run("rows[10].s"),"failed");
  assert.equal(resumed.run("reportRow(rows[10]).slice(4).join()"),"上传失败,上传失败,上传失败,网页拒绝文件,3");
  assert.equal(resumed.run("reportRow(rows[50]).slice(4).join()"),"上传失败,已存在,,,1");
  assert.equal(resumed.run("reportRow(rows[0]).slice(4).join()"),"上传失败,上传失败,上传失败,成功,3");
  mockFolder(resumed);
  await resumed.run('$("export").onclick()');
  assert.equal(resumed.run("output.size"),2);
  assert.match(await resumed.run('output.get("失败清单.csv").text()'), /00010.gpx/);
  const count = resumed.seen.length;
  await resumed.run('$("start").onclick()');
  assert.equal(resumed.seen.length,count);
});
test("lost or conflicting replies cannot cause automatic resubmission", async () => {
  const h = harness(true);
  await h.run("scan(makeRecords(5))");
  await h.run('$("open").onclick()');
  h.run(`$("batch").value=10;
    const send = chrome.tabs.sendMessage;
    chrome.tabs.sendMessage = async (tab,m) => {
      const result = await send(tab,m);
      if (m.op !== "send" || m.files.length !== 5) return result;
      const [a,b,c,d,e] = result.results;
      return {results:[e,c,b,{...c,s:"retry"},a]};
    }`);
  h.seq.splice(0, h.seq.length,"上传失败","导入成功","导入成功","上传失败","已上传","导入完成");
  await h.run('$("start").onclick()');
  assert.deepEqual(h.seen.slice(5),["00000.gpx"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok,review,review,dup");
  await h.run("scan(makeRecords(5))");
  await h.run('$("start").onclick()');
  assert.equal(h.seen.length,6);
  h.run("globalThis.confirm=()=>true");
  h.seq.push("未知错误","导入成功");
  await h.run('$("resend").onclick()');
  assert.deepEqual(h.seen.slice(6),["00002.gpx","00003.gpx"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"), "ok,ok,review,ok,dup");
});
test("legacy ambiguous results are held, explicit failures use remaining attempts", async () => {
  const h = harness(true);
  await h.run("scan(makeRecords(4))");
  h.run(`["网页显示完成，未确认单个文件的结果","网页报告失败","网站限流","提交结果未知"]
    .forEach((why,i)=> db[rows[i].id]={s:"retry",why,attempts:3})`);
  h.seq.splice(0,h.seq.length,"导入成功","上传失败");
  await h.run('$("open").onclick()');
  await h.run('$("start").onclick()');
  assert.deepEqual(h.seen,["00001.gpx","00002.gpx"]);
  assert.equal(h.run("rows.map(r=>r.s).join()"),"review,ok,failed,review");
});
