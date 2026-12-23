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
    t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
export const kvGet = <T>(key: string) => tx<T>('kv', 'readonly', s => s.get(key) as IDBRequest<T>);
export const kvSet = (key: string, val: unknown) => tx('kv', 'readwrite', s => s.put(val, key));
export const kvDel = (key: string) => tx('kv', 'readwrite', s => s.delete(key));
export const idbFileGet = (key: string) => tx<Blob | undefined>('files', 'readonly', s => s.get(key) as IDBRequest<Blob | undefined>);
export const idbFileSet = (key: string, val: Blob) => tx('files', 'readwrite', s => s.put(val, key));
export const idbFileDel = (key: string) => tx('files', 'readwrite', s => s.delete(key));
export const idbFileKeys = () => tx<IDBValidKey[]>('files', 'readonly', s => s.getAllKeys());
