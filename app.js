// HTMLの部品を id で取り出す短い関数
const $ = (id) => document.getElementById(id);

// ---- 保存（IndexedDB） ----
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    // 4 はデータベースの版。入れ物を増やすときに数字を上げる
    const request = indexedDB.open('pokefuta', 4);
    // 初回と版が上がったときだけ実行：足りない入れ物だけ作る（記録は残る）
    request.onupgradeneeded = () => {
      for (const name of ['visits', 'photos', 'spots', 'notes']) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    request.onblocked = () => alert('このアプリを開いている他のタブを閉じてください');
    request.onsuccess = () => {
      // 次に版を上げるとき、古い画面が邪魔をしないようにする
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

// 読み書きを1回行い、完了してから結果を返す
function run(name, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const request = action(tx.objectStore(name));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

// ---- 地図 ----
const map = L.map('map', { zoomControl: false, maxZoom: 18 }).setView([36.5, 137.5], 5);
// ---- 地図の背景 ----
let baseLayer, baseRequest = 0;

const gsiLayer = () => L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>'
});

// OpenFreeMapの地図を、地名を日本語にして表示する。失敗したら地理院地図にする
async function setBase(name) {
  const number = ++baseRequest;
  let layer;
  try {
    if (name === 'gsi') layer = gsiLayer();
    else {
      const response = await fetch(`https://tiles.openfreemap.org/styles/${name}`);
      if (!response.ok) throw new Error(response.status);
      const style = await response.json();
      for (const item of style.layers) {
        const field = item.layout?.['text-field'];
        if (field && JSON.stringify(field).includes('name')) {
          item.layout['text-field'] = ['coalesce', ['get', 'name:ja'], ['get', 'name']];
        }
      }
      layer = L.maplibreGL({
        style,
        attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://openmaptiles.org">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      });
    }
    if (number !== baseRequest) return; // 後から別の地図が選ばれた
    baseLayer?.remove();
    baseLayer = layer.addTo(map);
    map.invalidateSize({ pan: false });
  } catch (error) {
    console.warn('地図を切り替えます', error);
    if (number !== baseRequest) return;
    baseLayer?.remove();
    baseLayer = gsiLayer().addTo(map);
    map.invalidateSize({ pan: false });
  }
}

let savedStyle = 'liberty';
try { savedStyle = localStorage.getItem('mapStyle') || savedStyle; } catch {}
$('mapStyle').value = savedStyle;
$('mapStyle').onchange = () => {
  try { localStorage.setItem('mapStyle', $('mapStyle').value); } catch {}
  setBase($('mapStyle').value);
};
setBase(savedStyle);

let savedTheme = 'light';
try { savedTheme = localStorage.getItem('appTheme') || savedTheme; } catch {}

function applyTheme(theme) {
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = theme;
  if ($('appTheme')) $('appTheme').value = theme;
}

applyTheme(savedTheme);
$('appTheme').onchange = () => {
  const theme = $('appTheme').value;
  try { localStorage.setItem('appTheme', theme); } catch {}
  applyTheme(theme);
};

// 近くのピンは、数字の丸にまとめる
const cluster = L.markerClusterGroup({
  maxClusterRadius: 45,
  disableClusteringAtZoom: 13,
  showCoverageOnHover: false,
  iconCreateFunction: (group) => L.divIcon({
    className: '', iconSize: [40, 40],
    html: `<div class="cluster">${group.getChildCount()}</div>`
  })
}).addTo(map);

const markers = {};   // id -> ピン
let allSpots = [];    // 表示するポケふたの一覧
let current;          // 詳細画面で開いているポケふた

// 訪問済みは緑、未訪問は灰色
function paint(id, visited) {
  markers[id].visited = visited;
  markers[id].setIcon(L.divIcon({
    className: '', iconSize: [34, 42], iconAnchor: [17, 40],
    html: `<div class="pin${visited ? ' done' : markers[id].wish ? ' wish' : ''}"><span>${visited ? '✓' : markers[id].wish ? '★' : ''}</span></div>`
  }));
}

// 端末の時刻で今日の日付を YYYY-MM-DD にする
function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---- 写真 ----
let photoURL; // 画面表示用の一時的なURL

function showPhoto(blob) {
  if (photoURL) URL.revokeObjectURL(photoURL); // 前のURLを片付ける
  photoURL = blob ? URL.createObjectURL(blob) : null;
  if (photoURL) $('photo').src = photoURL;
  else $('photo').removeAttribute('src');
  $('photo').hidden = !blob;
  $('removePhoto').hidden = !blob;
}

// 長い辺を1600pxまでに縮めて、JPEGにする
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob) throw new Error('画像を変換できません');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  const id = current.id; // 処理中に別のポケふたを開いても混ざらないようにする
  try {
    const blob = await shrink(file);
    await run('photos', 'readwrite', (store) => store.put({ id, blob }));
    if (current.id === id) showPhoto(blob);
  } catch (error) {
    alert('写真を保存できませんでした: ' + error);
  }
  $('file').value = '';
};

const resetRemovePhoto = twoTap($('removePhoto'), '写真を削除', async () => {
  const id = current.id;
  await run('photos', 'readwrite', (store) => store.delete(id));
  if (current.id === id) showPhoto(null);
  toast('写真を削除しました');
});
function resetButtons() { resetRemove(); resetRemovePhoto(); }

// ---- メモと行きたい ----
function showWish(wish) {
  $('wish').textContent = wish ? '★ 行きたいに登録中（外す）' : '☆ 行きたいに登録';
}

// id はすぐに控える（保存中に別の詳細を開いても混ざらない）
function saveNote(changes) {
  const id = current.id;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('notes', 'readwrite');
    const store = tx.objectStore('notes');
    const request = store.get(id);
    let note;
    request.onsuccess = () => { note = { ...request.result, ...changes, id }; store.put(note); };
    tx.oncomplete = () => resolve(note);
    tx.onabort = () => reject(tx.error);
  });
}

$('wish').onclick = async () => {
  const marker = markers[current.id];
  const note = await saveNote({ wish: !marker?.wish });
  if (marker) { marker.wish = note.wish; paint(note.id, marker.visited); }
  showWish(note.wish);
};
$('memo').oninput = () => saveNote({ memo: $('memo').value });

$('showMap').onclick = () => {
  const spot = current;
  $('detail').close();
  filter = 'all';
  for (const b of document.querySelectorAll('#filters button')) b.classList.toggle('active', b.dataset.filter === 'all');
  document.querySelector('nav [data-page=map]').click();
  updateMap();
  map.setView([spot.lat, spot.lng], 15);
};

async function openDetail(spot) {
  current = spot;
  const visit = await run('visits', 'readonly', (store) => store.get(spot.id));
  $('title').textContent = spot.pokemon;
  $('route').href = `https://www.google.com/maps/search/?api=1&query=${spot.lat},${spot.lng}`;
  $('official').hidden = !spot.url;
  if (spot.url) $('official').href = spot.url;
  $('place').textContent = `${spot.pref} ${spot.place}`;
  showVisit(visit);
  $('date').max = today();
  resetButtons();
  const photo = await run('photos', 'readonly', (store) => store.get(spot.id));
  showPhoto(photo?.blob);
  const note = await run('notes', 'readonly', (store) => store.get(spot.id));
  $('memo').value = note?.memo || '';
  showWish(note?.wish);
  $('detail').showModal();
}

// ---- 訪問の記録 ----
function showVisit(visit) {
  $('badge').textContent = visit ? '✓ 訪問済み' : '未訪問';
  $('badge').className = visit ? 'done' : '';
  $('status').textContent = visit ? `訪問日：${visit.date}` : '';
  $('date').value = visit ? visit.date : today();
  $('save').textContent = visit ? '訪問日を変更する' : 'この日付で訪問済みにする';
  $('remove').hidden = !visit;
}

let toastTimer;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  // 詳細画面より手前に出すため、いったん閉じてから開く
  if (box.showPopover) { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidePopover?.(), 2000);
}

// 確認の小窓は使わず、同じボタンをもう一度押して実行する
function twoTap(button, label, action) {
  let timer;
  const reset = () => { clearTimeout(timer); delete button.dataset.armed; button.textContent = label; };
  button.onclick = async () => {
    if (!button.dataset.armed) {
      button.dataset.armed = '1';
      button.textContent = 'もう一度押すと実行します';
      timer = setTimeout(reset, 4000);
      return;
    }
    reset();
    try { await action(); } catch (error) { alert('失敗しました: ' + error); }
  };
  return reset;
}

$('save').onclick = async () => {
  const id = current.id;
  const date = $('date').value;
  if (!date || date > today()) return alert('今日までの日付を入れてください');
  await run('visits', 'readwrite', (store) => store.put({ id, date }));
  paint(id, true);
  if (current.id === id) showVisit({ date });
  toast('訪問を記録しました');
};

const resetRemove = twoTap($('remove'), '未訪問に戻す', async () => {
  const id = current.id;
  await run('visits', 'readwrite', (store) => store.delete(id));
  paint(id, false);
  if (current.id === id) showVisit(null);
  toast('未訪問に戻しました');
});

// ---- 詳細画面を閉じる ----
$('x').onclick = () => $('detail').close();
// 画面の外（暗い部分）を押したら閉じる。指を置いた場所も外のときだけ
const outside = (e) => {
  const r = $('detail').getBoundingClientRect();
  return e.target === $('detail') && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right);
};
let downOutside = false;
$('detail').addEventListener('pointerdown', (e) => { downOutside = outside(e); });
$('detail').addEventListener('click', (e) => { if (downOutside && outside(e)) $('detail').close(); });


// ---- ピン ----
const PREFS = '北海道,青森県,岩手県,宮城県,秋田県,山形県,福島県,茨城県,栃木県,群馬県,埼玉県,千葉県,東京都,神奈川県,新潟県,富山県,石川県,福井県,山梨県,長野県,岐阜県,静岡県,愛知県,三重県,滋賀県,京都府,大阪府,兵庫県,奈良県,和歌山県,鳥取県,島根県,岡山県,広島県,山口県,徳島県,香川県,愛媛県,高知県,福岡県,佐賀県,長崎県,熊本県,大分県,宮崎県,鹿児島県,沖縄県'.split(',');

// 読み込んだ一覧があればそれを、なければ spots.js のサンプルを使う
async function loadSpots() {
  const saved = await run('spots', 'readonly', (store) => store.getAll());
  allSpots = saved.length ? saved : spots;
  cluster.clearLayers();
  for (const id in markers) delete markers[id];
  for (const spot of allSpots) {
    markers[spot.id] = L.marker([spot.lat, spot.lng], { title: spot.place })
      .on('click', () => openDetail(spot));
  }
  const visits = await run('visits', 'readonly', (store) => store.getAll());
  const visited = new Set(visits.map((v) => v.id));
  const notes = await run('notes', 'readonly', (store) => store.getAll());
  const wished = new Set(notes.filter((n) => n.wish).map((n) => n.id));
  for (const spot of allSpots) {
    markers[spot.id].wish = wished.has(spot.id);
    paint(spot.id, visited.has(spot.id));
  }
  updateMap();
}

// ---- 地図上の絞り込みと収集状況 ----
let filter = 'all';
function matches(state, visited, wish) {
  if (state === 'done') return visited;
  if (state === 'todo') return !visited;
  if (state === 'wish') return wish;
  return true;
}
function updateMap() {
  let done = 0;
  const visible = [];
  for (const marker of Object.values(markers)) {
    if (marker.visited) done++;
    const show = matches(filter, marker.visited, marker.wish);
    if (show) visible.push(marker);
  }
  cluster.clearLayers();
  cluster.addLayers(visible);
  const all = allSpots.length;
  $('hudText').textContent = `${done} / ${all}`;
  $('hudBar').style.width = `${percent(done, all)}%`;
}
for (const button of document.querySelectorAll('#filters button')) {
  button.onclick = () => {
    filter = button.dataset.filter;
    for (const b of document.querySelectorAll('#filters button')) b.classList.toggle('active', b === button);
    updateMap();
  };
}

// 現在地は画面に表示するだけで、保存も送信もしない
let here;
$('locate').onclick = () => map.locate({ setView: true, maxZoom: 13 });
map.on('locationfound', (e) => {
  here?.remove();
  here = L.circleMarker(e.latlng, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(map);
});
map.on('locationerror', () => alert('現在地を取得できません。位置情報の許可を確認してください'));

// ---- 収集率と履歴 ----
const percent = (done, all) => (all ? Math.round((done / all) * 1000) / 10 : 0);

// タグ名・クラス・文字を指定して部品を作る
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

async function renderStats() {
  const visits = await run('visits', 'readonly', (store) => store.getAll());
  const visited = new Set(visits.map((v) => v.id));
  const done = allSpots.filter((s) => visited.has(s.id)).length;
  const rate = percent(done, allSpots.length);
  $('rate').textContent = `${rate}%`;
  $('ring').style.setProperty('--rate', `${rate}%`);
  $('total').textContent = `全国 ${done} / ${allSpots.length}`;

  const complete = PREFS.filter((pref) => {
    const list = allSpots.filter((s) => s.pref === pref);
    return list.length && list.every((s) => visited.has(s.id));
  }).length;
  const goals = [['はじめの1枚', done, 1], ['10枚', done, 10], ['50枚', done, 50], ['100枚', done, 100],
                 ['250枚', done, 250], ['県を制覇', complete, 1]];
  $('badges').replaceChildren(...goals.map(([name, value, goal]) => {
    const li = el('li', value >= goal ? 'earned' : '');
    li.append(el('strong', '', name), el('small', '', value >= goal ? '達成' : `あと${goal - value}`));
    return li;
  }));

  const rows = PREFS.map((pref) => {
    const list = allSpots.filter((s) => s.pref === pref);
    return { pref, all: list.length, n: list.filter((s) => visited.has(s.id)).length };
  });
  // 登録がある県を先に並べる
  rows.sort((a, b) => (b.all > 0) - (a.all > 0));
  $('prefs').replaceChildren(...rows.map(({ pref, all, n }) => {
    const li = el('li', all ? 'card' : 'card none');
    const head = el('div', 'row');
    head.append(el('strong', '', pref), el('span', '', all ? `${n} / ${all}（${percent(n, all)}%）` : '登録なし'));
    const bar = el('div', 'bar');
    const fill = el('i');
    fill.style.width = `${percent(n, all)}%`;
    bar.append(fill);
    li.append(head, bar);
    if (all) li.onclick = () => {
      $('prefSelect').value = pref;
      $('stateSelect').value = 'all';
      $('search').value = '';
      document.querySelector('nav [data-page=list]').click();
      $('list').scrollTop = 0;
    };
    return li;
  }));
}

let thumbURLs = [];
async function renderHistory() {
  const visits = await run('visits', 'readonly', (store) => store.getAll());
  const photos = await run('photos', 'readonly', (store) => store.getAll());
  visits.sort((a, b) => b.date.localeCompare(a.date)); // 新しい順
  thumbURLs.forEach((url) => URL.revokeObjectURL(url));
  thumbURLs = [];
  $('empty').hidden = visits.length > 0;
  $('visits').replaceChildren(...visits.map((visit) => {
    const spot = allSpots.find((s) => s.id === visit.id);
    const photo = photos.find((p) => p.id === visit.id);
    const li = el('li', 'card item');
    let thumb = el('div', 'thumb', '✓');
    if (photo) {
      thumb = el('img', 'thumb');
      thumb.alt = '';
      thumb.src = URL.createObjectURL(photo.blob);
      thumbURLs.push(thumb.src);
    }
    const body = el('div');
    body.append(
      el('small', '', visit.date),
      el('strong', '', spot ? spot.pokemon : '一覧にないポケふた'),
      el('small', '', spot ? `${spot.pref} ${spot.place}` : visit.id)
    );
    li.append(thumb, body);
    if (spot) li.onclick = () => openDetail(spot);
    return li;
  }));
}

// ---- 一覧（検索・絞り込み・近い順） ----
let position; // 現在地。画面を閉じると忘れる
$('prefSelect').append(...PREFS.map((pref) => new Option(pref, pref)));

// 2点間のおおよその距離(km)
function distance(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371;
}

let listURLs = [];

// 訪問済みは自分の写真（なければ色付きのふた）、未訪問は薄いふた
function lidImage(spot, photo, visited) {
  let lid;
  if (photo) {
    lid = el('img', 'lid');
    lid.alt = '';
    lid.src = URL.createObjectURL(photo.blob);
    listURLs.push(lid.src);
  } else {
    lid = el('div', 'lid', Array.from(spot.pokemon)[0]);
  }
  if (!visited) lid.classList.add('todo');
  return lid;
}

let listRequest = 0; // 後から始めた表示だけを使うための番号
async function renderList() {
  const number = ++listRequest;
  const word = $('search').value.trim();
  const pref = $('prefSelect').value;
  const state = $('stateSelect').value;
  const list = allSpots.filter((s) =>
    (!pref || s.pref === pref) &&
    (!word || `${s.pokemon} ${s.place} ${s.pref}`.includes(word)) &&
    matches(state, markers[s.id].visited, markers[s.id].wish));
  const photos = new Map((await run('photos', 'readonly', (store) => store.getAll())).map((p) => [p.id, p]));
  if (number !== listRequest) return;
  listURLs.forEach((url) => URL.revokeObjectURL(url));
  listURLs = [];
  if (position) list.sort((a, b) => distance(position, a) - distance(position, b));
  $('count').textContent = `${list.length}件`;
  $('items').replaceChildren(...list.map((spot) => {
    const { visited, wish } = markers[spot.id];
    const li = el('li', 'card item');
    const mark = lidImage(spot, photos.get(spot.id), visited);
    const body = el('div');
    const far = position ? `・直線で約${distance(position, spot).toFixed(1)}km` : '';
    const badge = visited ? '✓ ' : wish ? '★ ' : '';
    body.append(el('strong', '', badge + spot.pokemon), el('small', '', `${spot.pref} ${spot.place}${far}`));
    li.append(mark, body);
    li.onclick = () => openDetail(spot);
    return li;
  }));
}
$('search').oninput = renderList;
$('prefSelect').onchange = renderList;
$('stateSelect').onchange = renderList;
$('near').onclick = () => navigator.geolocation.getCurrentPosition(
  (result) => {
    position = { lat: result.coords.latitude, lng: result.coords.longitude };
    renderList();
  },
  () => alert('現在地を取得できません。位置情報の許可を確認してください'));

let page = 'map';
function refresh() {
  if (page === 'stats') return renderStats();
  if (page === 'list') return renderList();
  if (page === 'history') return renderHistory();
}
for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    page = button.dataset.page;
    for (const id of ['stats', 'list', 'history', 'settings']) $(id).hidden = id !== page;
    for (const b of document.querySelectorAll('nav button')) b.classList.toggle('active', b === button);
    if (page === 'map') requestAnimationFrame(() => map.invalidateSize({ pan: false }));
    refresh();
  };
}
$('detail').addEventListener('close', () => { updateMap(); refresh(); });

// ---- CSVの読み込み ----
function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

// 1件分を確認して、おかしければ理由を返す
function checkSpot(s) {
  if (!s.id || !s.place || !s.pokemon) return 'id・place・pokemon は必須です';
  if (!PREFS.includes(s.pref)) return '都道府県名が正しくありません';
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng) || s.lat < 20 || s.lat > 46 || s.lng < 122 || s.lng > 154) return '緯度・経度が正しくありません';
  if (s.url && !s.url.startsWith('https://')) return 'url は https:// で始めてください';
  return '';
}

// 複数の入れ物への書き込みを、全部成功か全部取り消しにする
function writeAll(data, clearSpots) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['visits', 'photos', 'spots', 'notes'], 'readwrite');
    if (clearSpots) tx.objectStore('spots').clear();
    for (const name in data) for (const item of data[name]) tx.objectStore(name).put(item);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}

$('csv').onchange = async () => {
  try {
    const buffer = await $('csv').files[0].arrayBuffer();
    let text;
    // ExcelのCSVはShift_JISのことがあるので、両方に対応する
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { text = new TextDecoder('shift_jis').decode(buffer); }
    const [header, ...rows] = parseCSV(text.replace(/^\uFEFF/, ''));
    const keys = header.map((h) => h.trim());
    const ids = new Set();
    const list = rows.map((row, i) => {
      const o = Object.fromEntries(keys.map((k, j) => [k, (row[j] || '').trim()]));
      const spot = { id: o.id, pref: o.pref, place: o.place, pokemon: o.pokemon,
                     lat: o.lat ? Number(o.lat) : NaN, lng: o.lng ? Number(o.lng) : NaN, url: o.url || '' };
      const problem = checkSpot(spot) || (ids.has(spot.id) ? 'id が重複しています' : '');
      if (problem) throw new Error(`${i + 2}件目の行: ${problem}`);
      ids.add(spot.id);
      return spot;
    });
    if (!list.length) throw new Error('データがありません');
    if (confirm(`${list.length}件で一覧を入れ替えますか？`)) {
      await writeAll({ spots: list }, true);
      await loadSpots();
      alert('読み込みました');
    }
  } catch (error) {
    alert('読み込めませんでした: ' + error.message);
  }
  $('csv').value = '';
};

// ---- バックアップと復元 ----
const toDataURL = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

let backupFile;
$('backup').onclick = async () => {
  try {
    const getAll = (name) => run(name, 'readonly', (store) => store.getAll());
    const photos = [];
    for (const p of await getAll('photos')) photos.push({ id: p.id, data: await toDataURL(p.blob) });
    const json = JSON.stringify({ app: 'pokefuta', visits: await getAll('visits'), spots: await getAll('spots'), notes: await getAll('notes'), photos });
    backupFile = new File([json], `pokefuta-backup-${today()}.json`, { type: 'application/json' });
    $('share').hidden = false; // iPhoneの共有画面は、ボタンを押した直後でないと開けない
  } catch (error) {
    alert('作成できませんでした: ' + error);
  }
};

$('share').onclick = async () => {
  if (navigator.canShare?.({ files: [backupFile] })) {
    await navigator.share({ files: [backupFile] }).catch(() => {});
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(backupFile);
    a.download = backupFile.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
};

$('restore').onchange = async () => {
  try {
    const data = JSON.parse(await $('restore').files[0].text());
    if (data.app !== 'pokefuta') throw new Error('このアプリのバックアップではありません');
    if (data.visits.some((v) => !v.id || !/^\d{4}-\d{2}-\d{2}$/.test(v.date))) throw new Error('訪問記録が壊れています');
    if (data.spots.some((s) => checkSpot(s))) throw new Error('一覧が壊れています');
    const notes = data.notes || []; // 古いバックアップにはメモがない
    if (notes.some((n) => !n.id)) throw new Error('メモが壊れています');
    const photos = [];
    for (const p of data.photos) {
      if (!p.id || !p.data.startsWith('data:image/jpeg;base64,')) throw new Error('写真が壊れています');
      const bytes = Uint8Array.from(atob(p.data.split(',')[1]), (c) => c.charCodeAt(0));
      photos.push({ id: p.id, blob: new Blob([bytes], { type: 'image/jpeg' }) });
    }
    if (confirm('バックアップを復元しますか？')) {
      await writeAll({ visits: data.visits, spots: data.spots, notes, photos }, data.spots.length > 0);
      await loadSpots();
      alert('復元しました');
    }
  } catch (error) {
    alert('復元できませんでした: ' + error.message);
  }
  $('restore').value = '';
};

// ---- 起動 ----
async function start() {
  db = await openDB();
  // データを勝手に消さないようブラウザに依頼する
  navigator.storage?.persist?.();
  await loadSpots();
  // オフラインでも起動できるようにする
  navigator.serviceWorker?.register('sw.js');
}

start().catch((error) => alert('起動できませんでした: ' + error));
