// IndexedDB(キーと値)。調査データ本体はここに保存する
const DB = 'teiki-hokoku';
let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (!dbp) dbp = new Promise((res, rej) => {
    const q = indexedDB.open(DB, 1);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('files')) d.createObjectStore('files'); };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
  return dbp;
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(d => new Promise<T>((res, rej) => {
    const t = d.transaction(store, mode); const r = fn(t.objectStore(store));
    const fail = () => rej(t.error ?? r.error ?? new Error('端末への保存に失敗しました(空き容量やプライベートブラウズを確かめてください)'));
    t.oncomplete = () => res(r.result); t.onerror = fail; t.onabort = fail;
  }));
}
export const kvGet = <T>(key: string) => tx<T>('kv', 'readonly', s => s.get(key) as IDBRequest<T>);
export const kvSet = (key: string, val: unknown) => tx('kv', 'readwrite', s => s.put(val, key));
export const kvDel = (key: string) => tx('kv', 'readwrite', s => s.delete(key));
// ファイルは中身(ArrayBuffer)で入れる。Blob のまま入れると、Safari のプライベートブラウズなどで失敗するため
type Stored = Blob | { t: string; b: ArrayBuffer };
export const idbFileGet = async (key: string): Promise<Blob | undefined> => {
  const v = await tx<Stored | undefined>('files', 'readonly', s => s.get(key) as IDBRequest<Stored | undefined>);
  if (!v) return undefined;
  return v instanceof Blob ? v : new Blob([v.b], { type: v.t });
};
export const idbFileSet = async (key: string, val: Blob) => { const b = await val.arrayBuffer(); return tx('files', 'readwrite', s => s.put({ t: val.type, b }, key)); };
export const idbFileDel = (key: string) => tx('files', 'readwrite', s => s.delete(key));
export const idbFileKeys = () => tx<IDBValidKey[]>('files', 'readonly', s => s.getAllKeys());
