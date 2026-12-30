import test from 'node:test';
import assert from 'node:assert/strict';
import { DriftTracker, sideName, angleDiff, norm360 } from './drift.js';

const KN = 1852 / 3600, LAT = 35, LON = 129;

function rng(seed) {
  const u = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 2 ** 32; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

// velocity(t) → [동쪽 노트, 북쪽 노트]. each(tracker, t)는 1초마다 불린다.
function sail(seconds, velocity, { sig = 0, tau = 300, jitter = 0, wave = 0, seed = 1 } = {}, each = () => {}) {
  const g = rng(seed), k = new DriftTracker(), a = Math.exp(-1 / tau), b = sig * Math.sqrt(1 - a * a);
  let x = 0, y = 0, ex = sig * g(), ey = sig * g();
  for (let t = 0; t <= seconds; t++) {
    const [vx, vy] = velocity(t);
    x += vx * KN; y += vy * KN; ex = a * ex + b * g(); ey = a * ey + b * g();
    const s = wave * Math.sin(2 * Math.PI * t / 6.3 + seed);
    k.add({
      t, accuracy: 5,
      lat: LAT + (y + ey + jitter * g() + s) / 111320,
      lon: LON + (x + ex + jitter * g()) / (111320 * Math.cos(LAT * Math.PI / 180)),
    });
    each(k, t);
  }
  return k;
}
const toward = (deg, kn) => () => [kn * Math.sin(deg * Math.PI / 180), kn * Math.cos(deg * Math.PI / 180)];
const GPS = { sig: 1.5, jitter: 0.3 };
const share = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1)).filter(Boolean).length / n;

test('8방향의 방향·속도·이름이 맞다', () => {
  const names = ['선수', '우현 앞쪽', '우현', '우현 뒤쪽', '선미', '좌현 뒤쪽', '좌현', '좌현 앞쪽'];
  for (const heading of [0, 200]) names.forEach((name, i) => {
    const r = sail(90, toward(heading + i * 45, 0.4)).result();
    assert.equal(r.state, 'flow'); assert.equal(r.provisional, false);
    assert.ok(Math.abs(r.speed - 0.4) < 0.01);
    assert.equal(sideName(r.bearing - heading), name);
  });
});

test('15초부터 임시, 60초부터 확정', () => {
  const seen = {};
  sail(90, toward(90, 1), {}, (k, t) => { const r = k.result(); seen[r.state + (r.provisional ?? '')] ??= t; });
  assert.ok(seen.flowtrue >= 15 && seen.flowtrue <= 25, JSON.stringify(seen));
  assert.ok(seen.flowfalse >= 60 && seen.flowfalse <= 70, JSON.stringify(seen));
});

test('4노트 이상은 이동 중, 2~4노트는 그대로 표시', () => {
  assert.equal(sail(90, toward(0, 4.5)).result().state, 'moving');
  assert.equal(sail(90, toward(0, 3)).result().state, 'flow');
});

for (const [dec, wait] of [[10, 25], [40, 25], [120, 60]]) {
  test(`12노트에서 ${dec}초에 걸쳐 멈추고 옆으로 1노트 흐르면 ${wait}초 뒤 방향이 맞다`, () => {
    const v = t => { const f = Math.min(1, Math.max(0, (t - 60) / dec)); return [f, 12 * (1 - f)]; };
    const ok = share(200, seed => {
      const r = sail(60 + dec + wait, v, { ...GPS, seed }).result();
      return r.state === 'flow' && Math.abs(angleDiff(r.bearing, 90)) <= 22.5;
    });
    assert.ok(ok >= 0.95, `맞은 비율 ${ok}`);
  });
}

test('정지, 0.1노트, 0.2노트의 약한 흐름 표시', () => {
  const at = kn => share(200, seed => sail(185, toward(90, kn), { ...GPS, seed }).result().state === 'weak');
  const rates = [0, 0.1, 0.2].map(at);
  assert.ok(rates[0] <= 0.02 && rates[1] >= 0.35 && rates[2] >= 0.9, `비율 ${rates}`);
});

test('위치가 끊기거나 오차가 크면 섞지 않는다', () => {
  const k = sail(90, toward(90, 1));
  k.add({ t: 91, lat: 36, lon: 129, accuracy: 100 });
  assert.equal(k.result().state, 'flow');
  k.add({ t: 150, lat: 36, lon: 129, accuracy: 5 });
  assert.equal(k.result().state, 'measuring');
});

test('선수 맞춤', () => {
  const steady = Array.from({ length: 31 }, (_, t) => ({ t, deg: norm360(345 + (t % 3)) }));
  const { offset } = sail(30, toward(10, 6)).calibrate(steady);
  assert.ok(Math.abs(offset - 24) < 0.5, `${offset}`);
  assert.match(sail(30, toward(10, 3)).calibrate(steady).error, /5노트/);
  assert.match(sail(30, t => toward(t * 4, 6)()).calibrate(steady).error, /똑바로/);
  assert.match(sail(30, toward(10, 6)).calibrate([]).error, /나침반/);
});
