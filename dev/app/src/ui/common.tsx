import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { fileUrl } from '../store/files';
import { lastSavedAt, saveError } from '../store/state';

export function useRoute(): string[] {
  const [h, setH] = useState(location.hash);
  useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
}
export function useQuery(): URLSearchParams {
  const [h, setH] = useState(location.hash);
  useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return new URLSearchParams(h.split('?')[1] ?? '');
}
export const go = (...parts: string[]) => { location.hash = '#/' + parts.map(encodeURIComponent).join('/'); };
export const goQ = (parts: string[], q: Record<string, string>) => { location.hash = '#/' + parts.map(encodeURIComponent).join('/') + '?' + new URLSearchParams(q).toString(); };

/** 端末内のファイルを画像として表示 */
export function Img({ path, alt = '', class: cls = '', style }: { path?: string | null; alt?: string; class?: string; style?: any }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let on = true; setUrl(null); if (path) fileUrl(path).then(u => { if (on) setUrl(u); }); return () => { on = false; }; }, [path]);
  return url ? <img src={url} alt={alt} class={cls} style={style} loading="lazy" /> : <div class={'img-ph ' + cls} style={style} />;
}

export function Seg<T extends string>({ value, options, onChange, disabled, small }: { value: T | '' | null | undefined; options: { v: T; label: string; cls?: string }[]; onChange: (v: T) => void; disabled?: boolean; small?: boolean }) {
  return <div class={'seg' + (small ? ' small' : '')}>{options.map(o => <button type="button" disabled={disabled} class={(o.v === value ? 'on ' : '') + (o.cls ?? '')} onClick={() => onChange(o.v)}>{o.label}</button>)}</div>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  return <div class="modal-bg" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div class={'modal' + (wide ? ' wide' : '')}>
      <div class="modal-head"><b>{title}</b><button class="ghost" onClick={onClose}>閉じる</button></div>
      <div class="modal-body">{children}</div>
    </div>
  </div>;
}

export function Header({ title, back, right }: { title: ComponentChildren; back?: () => void; right?: ComponentChildren }) {
  return <header class="top">
    {back ? <button class="ghost back" onClick={back}>‹ 戻る</button> : <span />}
    <div class="title">{title}</div>
    <div class="right">{right}<SaveBadge /></div>
  </header>;
}
export function SaveBadge() {
  return <span class={'save ' + (saveError ? 'ng' : '')} title={saveError || ''}>{saveError ? '保存エラー' : lastSavedAt ? '保存済み' : ''}</span>;
}

export const JUDGE_OPTS = [
  { v: 'A' as const, label: 'A', cls: 'jA' }, { v: 'B' as const, label: 'B', cls: 'jB' },
  { v: 'C' as const, label: 'C', cls: 'jC' }, { v: 'D' as const, label: 'D', cls: 'jD' },
];
export const MEASURE_BY_JUDGE: Record<string, string> = { D: '補修・改善等を要する', C: '精密調査を要する', B: '軽微な対応を要する', A: '' };
export const PARTS = ['床', '壁', '天井', '外壁', '軒天', '屋根', '建具', '設備', '手すり', 'その他'];

export function Badge({ j }: { j: string | null | undefined }) { return j ? <span class={'badge j' + j}>{j}</span> : null; }

export function fmtMB(b: number) { return (b / 1048576).toFixed(1) + 'MB'; }
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): T | undefined {
  const [v, setV] = useState<T>();
  useEffect(() => { let on = true; fn().then(x => { if (on) setV(x); }); return () => { on = false; }; }, deps);
  return v;
}
export function useMemoVersion<T>(fn: () => T, deps: unknown[]) { return useMemo(fn, deps); }

export function Progress({ text, i, n }: { text: string; i?: number; n?: number }) {
  return <div class="progress"><div>{text}{n ? ` ${i}/${n}` : ''}</div>{n ? <div class="bar"><div style={{ width: `${(100 * (i ?? 0)) / n}%` }} /></div> : null}</div>;
}
