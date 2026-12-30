import { DriftTracker, meanAngle, norm360, sideName } from './drift.js';

const $ = id => document.getElementById(id);
const tracker = new DriftTracker();
let compass = [];            // 최근 2초 나침반 값
let compassAccuracy = null;
let headings = [];           // 위치를 받을 때마다 기록한 나침반 값 (선수 맞춤용)
let lastFix = null;          // { at, accuracy }
let locationError = '', compassError = '';
let watchId = null;
let startedAt = 0;
let offset = Number(localStorage.getItem('offset') ?? 0);
let calibrated = localStorage.getItem('offset') !== null;

function compassNow() {
  compass = compass.filter(c => Date.now() - c.at < 2000);
  return compass.length ? meanAngle(compass.map(c => c.deg)) : null;
}

function watch() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(p => {
    locationError = '';
    lastFix = { at: Date.now(), accuracy: p.coords.accuracy };
    const t = p.timestamp / 1000, deg = compassNow();
    tracker.add({ t, lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy });
    if (deg !== null) headings.push({ t, deg });
    headings = headings.slice(-60);
    render();
  }, e => {
    locationError = e.code === 1 ? '위치 권한이 거부되었습니다' : '위치를 받지 못했습니다';
    render();
  }, { enableHighAccuracy: true, maximumAge: 0 });
}

const keepAwake = () => navigator.wakeLock?.request('screen').catch(() => {});

function view() {
  if (locationError) return { main: '위치 없음', sub: locationError };
  if (lastFix && Date.now() - lastFix.at > 10000) return { main: '위치 끊김', sub: '새 위치를 기다리는 중입니다' };
  const r = tracker.result();
  switch (r.state) {
    case 'waiting': return { main: '위치 찾는 중', sub: '하늘이 보이는 곳에 두세요' };
    case 'moving': return { main: '이동 중', sub: '멈추면 새로 측정합니다' };
    case 'slowing': return { main: '속도 줄이는 중', sub: '속도가 일정해지면 새로 측정합니다' };
    case 'measuring': return { main: '측정 중', sub: '잠시 뒤 임시 결과가 나옵니다' };
    case 'unclear': return { main: '판단 어려움', sub: r.elapsed < 120
      ? `너무 느립니다. 약한 흐름인지 ${Math.ceil(120 - r.elapsed)}초 더 봅니다` : '너무 느리거나 방향이 일정하지 않습니다' };
  }
  const deg = compassNow(), speed = r.speed.toFixed(1);
  if (deg === null) return { main: '', speed, sub: compassError || '나침반 값이 없어 방향을 표시할 수 없습니다' };
  const angle = norm360(r.bearing - deg - offset);
  const kind = r.state === 'weak' ? 'weak' : r.provisional ? 'provisional' : '';
  return { main: sideName(angle), speed, angle, kind,
    sub: { weak: '약한 흐름 (최근 2~3분)', provisional: '임시 결과입니다. 계속 고치는 중', '': '최근 1분 기준' }[kind] };
}

// 번인을 줄이려고 화면 전체를 1분마다 6px 반지름의 원을 따라 조금씩 옮긴다.
function shift() {
  const a = Math.floor((Date.now() - startedAt) / 60000) * Math.PI / 4;
  document.body.style.setProperty('--shift', `${(6 * Math.sin(a)).toFixed(1)}px ${(6 * Math.cos(a) - 6).toFixed(1)}px`);
}

function render() {
  shift();
  const v = view();
  $('main').textContent = v.main;
  $('main').hidden = !v.main;
  $('speed').hidden = !v.speed;
  if (v.speed) $('speed').innerHTML = `${v.speed}<small>노트</small>`;
  $('sub').textContent = v.sub;
  $('arrow').toggleAttribute('hidden', v.angle === undefined);
  if (v.angle !== undefined) {
    $('arrow').setAttribute('class', v.kind);
    $('arrow').setAttribute('transform', `rotate(${v.angle} 180 180)`);
  }
  $('gps').textContent = lastFix ? `±${Math.round(lastFix.accuracy)} m` : '없음';
  $('compass').textContent = compassNow() !== null ? `±${Math.round(compassAccuracy)}°` : '없음';
  $('offset').textContent = calibrated ? `${offset > 0 ? '+' : ''}${Math.round(offset)}°` : '안 함';
}

$('start').onclick = async () => {
  $('start').hidden = true;
  startedAt = Date.now();
  for (const id of ['tools', 'info']) $(id).hidden = false;
  $('calMsg').textContent = '5노트 이상으로 10초 똑바로 달린 뒤 누르세요';
  // 나침반 권한은 버튼을 누른 순간에만 요청할 수 있어 가장 먼저 부른다.
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission
      && await DeviceOrientationEvent.requestPermission() !== 'granted') compassError = '나침반 권한이 거부되었습니다';
  } catch { compassError = '나침반을 켜지 못했습니다'; }
  addEventListener('deviceorientation', e => {
    if (e.webkitCompassHeading == null || e.webkitCompassAccuracy < 0) return;
    compass.push({ at: Date.now(), deg: e.webkitCompassHeading });
    compassAccuracy = e.webkitCompassAccuracy;
  });
  watch();
  keepAwake();
  render();
  setInterval(render, 1000);
};

$('calBtn').onclick = () => {
  const c = tracker.calibrate(headings);
  if (c.error) { $('calMsg').textContent = `맞추지 못했습니다. ${c.error}`; return; }
  offset = c.offset;
  calibrated = true;
  localStorage.setItem('offset', offset);
  $('calMsg').textContent = '선수 방향을 맞췄습니다';
  render();
};

// 검은 화면은 화면을 덮기만 하므로 측정은 계속된다.
$('blackBtn').onclick = () => { $('black').hidden = false; };
$('black').onclick = () => { $('black').hidden = true; };

// 화면이 꺼졌다 켜지면 위치 받기와 화면 켜짐 유지를 다시 건다.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && watchId !== null) { watch(); keepAwake(); }
});

navigator.serviceWorker?.register('sw.js');
