// HTMLの部品を id で取り出す短い関数
const $ = (id) => document.getElementById(id);

// ---- 保存（IndexedDB） ----
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    // 2 はデータベースの版。入れ物を増やすときに数字を上げる
    const request = indexedDB.open('pokefuta', 2);
    // 初回と版が上がったときだけ実行：足りない入れ物だけ作る（記録は残る）
    request.onupgradeneeded = () => {
      for (const name of ['visits', 'photos']) {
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
const map = L.map('map').setView([36.5, 137.5], 5);
L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>'
}).addTo(map);

const markers = {};   // id -> ピン
let current;          // 詳細画面で開いているポケふた

// 訪問済みは緑、未訪問は灰色
function paint(id, visited) {
  markers[id].setStyle({ color: '#fff', fillColor: visited ? '#16a34a' : '#6b7280', fillOpacity: 1 });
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

$('removePhoto').onclick = async () => {
  if (!confirm('写真を削除しますか？')) return;
  await run('photos', 'readwrite', (store) => store.delete(current.id));
  showPhoto(null);
};

async function openDetail(spot) {
  current = spot;
  const visit = await run('visits', 'readonly', (store) => store.get(spot.id));
  $('title').textContent = spot.pokemon;
  $('place').textContent = `${spot.pref} ${spot.place}`;
  $('status').textContent = visit ? `訪問済み（${visit.date}）` : '未訪問';
  $('date').value = visit ? visit.date : today();
  $('date').max = today();
  $('remove').hidden = !visit;
  const photo = await run('photos', 'readonly', (store) => store.get(spot.id));
  showPhoto(photo?.blob);
  $('detail').showModal();
}

$('save').onclick = async () => {
  const date = $('date').value;
  if (!date || date > today()) return alert('今日までの日付を入れてください');
  await run('visits', 'readwrite', (store) => store.put({ id: current.id, date }));
  paint(current.id, true);
  $('detail').close();
};

$('remove').onclick = async () => {
  if (!confirm('訪問記録を消しますか？')) return;
  await run('visits', 'readwrite', (store) => store.delete(current.id));
  paint(current.id, false);
  $('detail').close();
};

$('close').onclick = () => $('detail').close();

// ---- 起動 ----
async function start() {
  db = await openDB();
  // データを勝手に消さないようブラウザに依頼する
  navigator.storage?.persist?.();

  for (const spot of spots) {
    markers[spot.id] = L.circleMarker([spot.lat, spot.lng], { radius: 11, weight: 3 })
      .addTo(map)
      .on('click', () => openDetail(spot));
  }

  const visits = await run('visits', 'readonly', (store) => store.getAll());
  const visited = new Set(visits.map((v) => v.id));
  for (const spot of spots) paint(spot.id, visited.has(spot.id));
}

start().catch((error) => alert('起動できませんでした: ' + error));