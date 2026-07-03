// scripts/fetch_stations.js — выгрузка всех АЗС Москвы и Московской области из OSM
// Запуск: npm run fetch-stations   → пишет data/stations.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '../data/stations.json');

// Москва + область одним bbox (юг, запад, север, восток)
const BBOX = '54.2,35.1,56.97,40.3';

const QUERY = `
[out:json][timeout:120];
(
  node["amenity"="fuel"](${BBOX});
  way["amenity"="fuel"](${BBOX});
);
out center tags;
`;

const BRAND_MAP = [
  [/лукойл|lukoil/i, 'Лукойл'],
  [/газпром/i, 'Газпромнефть'],
  [/роснефть|rosneft|тнк|bp/i, 'Роснефть'],
  [/татнефть|tatneft/i, 'Татнефть'],
  [/нефтьмагистраль/i, 'Нефтьмагистраль'],
  [/shell|шелл/i, 'Тебойл'],
  [/teboil|тебойл/i, 'Тебойл'],
  [/eka|ека/i, 'ЕКА'],
  [/трасса|trassa/i, 'Трасса'],
  [/opti|опти/i, 'ОПТИ']
];

function normBrand(tags) {
  const raw = tags.brand || tags.operator || tags.name || '';
  for (const [re, b] of BRAND_MAP) if (re.test(raw)) return b;
  return raw ? raw.slice(0, 40) : 'АЗС';
}
function buildAddr(tags) {
  const parts = [];
  if (tags['addr:city']) parts.push(tags['addr:city']);
  if (tags['addr:street']) parts.push(tags['addr:street']);
  if (tags['addr:housenumber']) parts.push(tags['addr:housenumber']);
  return parts.join(', ') || tags['addr:full'] || '';
}

// Overpass отвечает 406/429 без внятного User-Agent или под нагрузкой — идём по зеркалам
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];

async function fetchOverpass() {
  let lastErr;
  for (const url of MIRRORS) {
    try {
      console.log('Пробую ' + new URL(url).host + '…');
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'gde-benzin/1.0 (crowdsourced fuel map; github.com/gde-benzin)'
        },
        body: 'data=' + encodeURIComponent(QUERY)
      });
      if (!res.ok) throw new Error('Overpass HTTP ' + res.status);
      return await res.json();
    } catch (e) { lastErr = e; console.warn('  не вышло: ' + e.message); }
  }
  throw lastErr;
}

async function main() {
  console.log('Запрашиваю Overpass API (может занять минуту)…');
  const json = await fetchOverpass();

  const stations = json.elements.map(el => {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;
    const tags = el.tags || {};
    const brand = normBrand(tags);
    return {
      id: 'osm-' + el.type[0] + el.id,
      name: brand,
      brand,
      addr: buildAddr(tags),
      lat: Math.round(lat * 1e5) / 1e5,
      lon: Math.round(lon * 1e5) / 1e5
    };
  }).filter(Boolean);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(stations, null, 1));
  console.log(`Готово: ${stations.length} АЗС → data/stations.json`);
  const byBrand = {};
  stations.forEach(s => byBrand[s.brand] = (byBrand[s.brand] || 0) + 1);
  console.log('Топ брендов:', Object.entries(byBrand).sort((a, b) => b[1] - a[1]).slice(0, 10));
}

main().catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
