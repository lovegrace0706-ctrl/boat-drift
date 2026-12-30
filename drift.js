// GPS 위치 기록으로 배가 흐르는 방향과 속도를 계산한다. 시간은 초, 거리는 m, 속도는 노트.
export const MOVING_KN = 4;      // 이상이면 "이동 중"
const SLOWING_KN = 0.5;          // 5초 사이 이보다 많이 줄면 아직 감속 중
const RESTART_KN = 1;            // 최근 10초가 전체 결과와 이보다 다르면 다시 측정
const FIRST_S = 15;              // 임시 결과를 보여 주기 시작하는 시간
const WINDOW_S = 60;             // 기본 측정 시간
const CLEAR_KN = 0.3;            // 이상이면 바로 방향 표시
const WEAK_KN = 0.1;             // 약한 흐름으로 볼 최저 속도
const WEAK_MIN_S = 120;          // 약한 흐름 판단에 필요한 시간
const WEAK_MAX_S = 180;
const WEAK_DEG = 45;             // 세 구간 방향이 전체와 이 안에 들어야 일관됨
const GAP_S = 20;                // 위치가 이보다 오래 끊기면 다시 측정
const MAX_ERROR_M = 30;          // 오차가 이보다 큰 위치는 버림
const CAL_S = 10, CAL_KN = 5, CAL_DEG = 10;

const KN = 1852 / 3600;
const M_PER_DEG = 111320;
const rad = d => d * Math.PI / 180;
export const norm360 = d => ((d % 360) + 360) % 360;
export const angleDiff = (a, b) => norm360(a - b + 180) - 180;

export function meanAngle(list) {
  let x = 0, y = 0;
  for (const d of list) { x += Math.cos(rad(d)); y += Math.sin(rad(d)); }
  return norm360(Math.atan2(y, x) * 180 / Math.PI);
}

// 위치들에 직선을 맞춰 속도를 구한다. 위치가 3개 미만이면 null.
function fit(points, from, to) {
  const p = points.filter(q => q.t >= from && q.t <= to);
  if (p.length < 3) return null;
  const mean = k => p.reduce((s, q) => s + q[k], 0) / p.length;
  const mt = mean('t'), mx = mean('x'), my = mean('y');
  let tt = 0, tx = 0, ty = 0;
  for (const q of p) {
    tt += (q.t - mt) ** 2; tx += (q.t - mt) * (q.x - mx); ty += (q.t - mt) * (q.y - my);
  }
  if (!tt) return null;
  const vx = tx / tt / KN, vy = ty / tt / KN;
  return { vx, vy, speed: Math.hypot(vx, vy), bearing: norm360(Math.atan2(vx, vy) * 180 / Math.PI) };
}

export class DriftTracker {
  constructor() { this.points = []; this.start = null; this.moving = false; this.origin = null; }

  add({ t, lat, lon, accuracy = 0 }) {
    if (accuracy > MAX_ERROR_M) return;
    const last = this.points.at(-1);
    if (last && t <= last.t) return;
    if (last && t - last.t > GAP_S) { this.points = []; this.start = null; this.moving = false; }
    this.origin ??= { lat, lon };
    this.points.push({
      t,
      x: (lon - this.origin.lon) * M_PER_DEG * Math.cos(rad(this.origin.lat)),
      y: (lat - this.origin.lat) * M_PER_DEG,
    });
    while (this.points[0].t < t - WEAK_MAX_S - 10) this.points.shift();
    this.update(t);
  }

  update(t) {
    const now = fit(this.points, t - 5, t);
    if (!now) return;
    if (now.speed >= MOVING_KN) { this.moving = true; this.start = null; return; }
    this.moving = false;
    if (this.start === null) {
      const before = fit(this.points, t - 10, t - 5);
      if (before && before.speed - now.speed < SLOWING_KN) this.start = t - 3;
    } else if (t - this.start >= FIRST_S) {
      const recent = fit(this.points, t - 10, t);
      const all = fit(this.points, Math.max(this.start, t - WINDOW_S), t);
      if (recent && all && Math.hypot(recent.vx - all.vx, recent.vy - all.vy) > RESTART_KN) this.start = t - 10;
    }
  }

  // state: waiting | moving | slowing | measuring | flow | weak | unclear
  result() {
    if (!this.points.length) return { state: 'waiting' };
    const t = this.points.at(-1).t;
    if (this.moving) return { state: 'moving' };
    if (this.start === null) return { state: this.points.length < 3 || t - this.points[0].t < 10 ? 'measuring' : 'slowing', elapsed: 0 };
    const elapsed = t - this.start;
    if (elapsed < FIRST_S) return { state: 'measuring', elapsed };
    const v = fit(this.points, Math.max(this.start, t - WINDOW_S), t);
    if (!v) return { state: 'measuring', elapsed };
    if (v.speed >= CLEAR_KN) return { state: 'flow', provisional: elapsed < WINDOW_S, speed: v.speed, bearing: v.bearing, elapsed };
    const w = elapsed >= WEAK_MIN_S && this.steady(Math.max(this.start, t - WEAK_MAX_S), t);
    return w ? { state: 'weak', speed: w.speed, bearing: w.bearing, elapsed } : { state: 'unclear', elapsed };
  }

  steady(from, to) {
    const all = fit(this.points, from, to);
    if (!all || all.speed < WEAK_KN) return null;
    const step = (to - from) / 3;
    for (let i = 0; i < 3; i++) {
      const part = fit(this.points, from + i * step, from + (i + 1) * step);
      if (!part || Math.abs(angleDiff(part.bearing, all.bearing)) > WEAK_DEG) return null;
    }
    return all;
  }

  // 똑바로 운항한 최근 10초로 "나침반 값에 더할 각도"를 구한다. headings: [{t, deg}]
  calibrate(headings) {
    const t = this.points.at(-1)?.t;
    const course = t && fit(this.points, t - CAL_S, t);
    const a = t && fit(this.points, t - CAL_S, t - CAL_S / 2), b = t && fit(this.points, t - CAL_S / 2, t);
    if (!course || !a || !b) return { error: '위치를 아직 충분히 받지 못했습니다' };
    if (course.speed < CAL_KN) return { error: `${CAL_KN}노트 이상으로 달려 주세요` };
    const h = headings.filter(q => q.t >= t - CAL_S).map(q => q.deg);
    if (!h.length) return { error: '나침반 값이 없습니다' };
    const mean = meanAngle(h);
    if (Math.abs(angleDiff(a.bearing, b.bearing)) > CAL_DEG || h.some(d => Math.abs(angleDiff(d, mean)) > CAL_DEG))
      return { error: '방향이 흔들렸습니다. 똑바로 달려 주세요' };
    return { offset: angleDiff(course.bearing, mean) };
  }
}

const SIDES = ['선수', '우현 앞쪽', '우현', '우현 뒤쪽', '선미', '좌현 뒤쪽', '좌현', '좌현 앞쪽'];
export const sideName = relative => SIDES[Math.round(norm360(relative) / 45) % 8];
