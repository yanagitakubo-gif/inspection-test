// ビルド後に、オフラインで使うためのサービスワーカー(app/sw.js)を作る
import { readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
const dir = new URL('../../app/', import.meta.url).pathname;
const files = [];
const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (!/sw\.js$|\.map$/.test(n)) files.push('./' + relative(dir, p).split('\\').join('/')); } };
walk(dir);
const h = createHash('sha256'); for (const f of files.sort()) h.update(f).update(readFileSync(join(dir, f)));
const ver = h.digest('hex').slice(0, 12);
const list = ['./', ...files.filter(f => f !== './index.html'), './index.html'];
writeFileSync(join(dir, 'sw.js'), `// 自動生成(dev/tools/gen-sw.mjs)。オフラインで動くように、アプリのファイルを端末に保存する
const CACHE = 'teiki-app-${ver}';
const FILES = ${JSON.stringify(list)};
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('teiki-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') { e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put('./index.html', c)); return r; }).catch(() => caches.match('./index.html'))); return; }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
});
`);
console.log('sw.js', ver, list.length, 'files');
