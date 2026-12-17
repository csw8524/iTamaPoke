// Run after bash browser_ver/build.sh with node browser_ver/tests/lifecycle.cjs.
// All game instances and saves are in memory. No clock changes outside Node.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const web = path.resolve(__dirname, "../web");
const createCore = require(path.join(web, "tp_core.js"));
const wasm = new WebAssembly.Module(fs.readFileSync(path.join(web, "tp_core.wasm")));
const epoch = Date.UTC(2026, 11, 18, 10);
let seconds = 0;
const realNow = Date.now;

function snapshot(m) {
  const size = m._tp_export_state(), ptr = m._tp_export_ptr();
  return Buffer.from(m.HEAPU8.slice(ptr, ptr + size));
}

function fields(bytes) {
  const out = {};
  let pos = 4;
  for (let i = 0; i < bytes.readUInt32LE(); i++) {
    const len = bytes[pos++];
    const key = bytes.toString("utf8", pos, pos + len);
    pos += len;
    const type = bytes[pos++], n = bytes.readUInt32LE(pos);
    pos += 4;
    out[key] = type === 1 ? Number(bytes.readBigInt64LE(pos)) : bytes.subarray(pos, pos + n);
    pos += n;
  }
  assert.equal(pos, bytes.length);
  return out;
}

async function boot(data) {
  const m = await createCore({
    print() {},
    instantiateWasm(imports, receive) {
      const instance = new WebAssembly.Instance(wasm, imports);
      receive(instance, wasm);
      return instance.exports;
    },
  });
  m._tp_seed_random(12);
  if (data) {
    const ptr = m._malloc(data.length);
    m.HEAPU8.set(data, ptr);
    assert.equal(m._tp_import_state(ptr, data.length), 1);
    m._free(ptr);
  }
  m._tp_tick(0);
  return m;
}

async function compare(data, gap, advance = true) {
  seconds = 0;
  const m = await boot(data);
  m._tp_suspend(0);
  const start = snapshot(m);
  seconds = gap;
  const now = advance ? gap * 1000 : 0;
  m._tp_tick(now);
  m._tp_suspend(now);
  assert.deepEqual(snapshot(m), start, "hidden checkpoint changed");
  m._tp_resume(now);
  m._tp_resume(now);
  m._tp_tick(now);
  const cold = await boot(start);
  const result = fields(snapshot(m));
  assert.deepEqual(result, fields(snapshot(cold)), "warm/cold mismatch after " + gap);
  assert.equal(result.mist, fields(start).mist);
  return result;
}

async function events(data) {
  seconds = 0;
  const mod = await boot(data);
  const document = new EventTarget(), window = new EventTarget();
  const raf = new Set(), timers = new Set(), saves = [];
  let time = 0;
  const src = fs.readFileSync(path.join(web, "main.js"), "utf8");
  const env = {
    mod, document, window, performance: { now: () => time },
    gamePaused: true, pendingRestart: false, replacingSave: false,
    requestAnimationFrame(fn) { raf.add(fn); return fn; },
    cancelAnimationFrame(fn) { raf.delete(fn); },
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); },
    saveNow(m) { saves.push(snapshot(m)); },
    checkForUpdate() {},
  };
  vm.runInNewContext(src.slice(src.indexOf("function startLifecycle("), src.indexOf("// --- PWA updates")) +
    "\nstartLifecycle(mod, t => mod._tp_tick(t));", env);
  const visibility = hidden => {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  for (let i = 0; i < 20; i++) {
    const [lateTimer] = timers;
    visibility(true);
    window.dispatchEvent(new Event("pagehide"));
    assert.equal(raf.size + timers.size, 0);
    seconds += 180;
    time += 180000;
    lateTimer();
    window.dispatchEvent(new Event("focus"));
    visibility(false);
    window.dispatchEvent(new Event("pageshow"));
    assert.equal(raf.size, 1);
    assert.equal(timers.size, 1);
    const [frame] = raf;
    raf.delete(frame);
    frame(time - 1);
  }
  assert.equal(saves.length, 40);
  assert.equal(fields(snapshot(mod)).age, 60);
  assert.equal(mod._tp_care_mistakes(), 0);
}

async function test() {
  Date.now = () => epoch + seconds * 1000;
  const first = await boot();
  first._tp_choose_starter(1);
  const egg = snapshot(first);
  for (let i = 0; i < 3; i++) first._tp_egg_tap();
  const data = snapshot(first);
  for (const gap of [0, 59, 60, 119, 120, 180, 299, 300, 301, 1800, 3600, 7200, 86400, 15*86400]) {
    const f = await compare(data, gap);
    assert.equal(f.age, gap < 120 ? 0 : Math.min(20160, Math.floor(gap / 60)));
    assert.ok(Math.min(f.full, f.joy, f.ene, f.hyg) >= 15);
  }
  assert.equal((await compare(data, 3600, false)).age, 60);
  assert.equal((await compare(egg, 180)).dexn, 1);
  seconds = 0;
  const sleep = await boot(data);
  sleep._tp_toggle_light();
  const s = await compare(snapshot(sleep), 28800);
  assert.deepEqual([s.full, s.joy, s.ene, s.hyg, s.age], [30, 35, 100, 45, 480]);

  seconds = 0;
  const live = await boot(data);
  seconds = 300;
  assert.equal(live._tp_tick(300000), 1);
  assert.equal(live._tp_tick(300001), 0);
  const minute = snapshot(live);
  for (let i = 0; i < 5; i++) {
    const reloaded = await boot(minute);
    assert.deepEqual(fields(snapshot(reloaded)), fields(minute));
  }
  assert.equal(fields(snapshot(live)).age, 5);
  seconds = 345;
  live._tp_suspend(345000);
  const partial = snapshot(live);
  seconds += 180;
  live._tp_resume(525000);
  const cold = await boot(partial);
  for (const [m, origin] of [[live, 525000], [cold, 0]]) {
    m._tp_tick(origin + 14999);
    assert.equal(fields(snapshot(m)).age, 8);
    m._tp_tick(origin + 15000);
    assert.equal(fields(snapshot(m)).age, 9);
  }

  seconds = 7200;
  const low = await boot(data);
  seconds += 60;
  low._tp_tick(60000);
  const penalty = snapshot(low);
  assert.equal(fields(penalty).mistcd, 30);
  seconds += 7200;
  const restored = await boot(penalty);
  restored._tp_tick(29 * 60000);
  assert.equal(restored._tp_care_mistakes(), 1);
  restored._tp_tick(30 * 60000);
  assert.equal(restored._tp_care_mistakes(), 2);

  seconds = 0;
  const exp = await boot(data);
  exp._tp_start_expedition(0);
  exp._tp_suspend(0);
  seconds = 899;
  assert.equal(exp._tp_expedition_ready(), 0);
  seconds = 900;
  exp._tp_resume(900000);
  assert.equal(exp._tp_expedition_ready(), 1);
  exp._tp_claim_expedition();
  exp._tp_claim_expedition();
  assert.equal([0,1,2,3].reduce((sum, i) => sum + exp._tp_expedition_item_count(i), 0), 1);
  await events(data);
  console.log("PASS lifecycle, clocks, cooldown, eggs, sleep, expedition and duplicate events");
}
test().finally(() => { Date.now = realNow; }).catch(e => { console.error(e); process.exitCode = 1; });
