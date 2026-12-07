// オフライン起動用。ビルド時に tools/precache.mjs が一覧とバージョンを埋め込む。
const VERSION='42308439e6';
const FILES=["./assets/index-C2QcKBU1.css","./assets/index-DSgV_cOG.js","./assets/pdf.worker.min-rsCePomN.mjs","./assets/storage.worker-DwHDStw3.js","./icons/icon-180.png","./icons/icon-192.png","./icons/icon-512.png","./index.html","./manifest.webmanifest","./"];
const CACHE='stage0-'+VERSION;
self.addEventListener('install',e=>{ e.waitUntil((async()=>{ const c=await caches.open(CACHE); await c.addAll(FILES); self.skipWaiting(); })()); });
self.addEventListener('activate',e=>{ e.waitUntil((async()=>{ for(const k of await caches.keys()) if(k.startsWith('stage0-')&&k!==CACHE) await caches.delete(k); await self.clients.claim(); })()); });
self.addEventListener('fetch',e=>{ const req=e.request; if(req.method!=='GET') return;
  e.respondWith((async()=>{ const c=await caches.open(CACHE); const hit=await c.match(req,{ignoreSearch:true}); if(hit) return hit;
    try{ return await fetch(req); }catch{ if(req.mode==='navigate'){ const i=await c.match('./index.html'); if(i) return i; } return new Response('オフラインです',{status:503}); } })()); });
