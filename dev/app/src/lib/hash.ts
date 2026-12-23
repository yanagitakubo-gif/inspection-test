export async function sha256(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', (buf instanceof Uint8Array ? buf : new Uint8Array(buf)) as BufferSource));
  let s = ''; for (const b of h) s += b.toString(16).padStart(2, '0'); return s;
}
const T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u8: Uint8Array, prev = 0): number { let c = (prev ^ 0xFFFFFFFF) >>> 0; for (let i = 0; i < u8.length; i++) c = T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
