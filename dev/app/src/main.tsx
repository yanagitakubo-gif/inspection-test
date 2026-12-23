import { render } from 'preact';
import { App } from './ui/App';
import './styles.css';

// 古いSafari向けの補い
if (!(Promise as any).withResolvers) (Promise as any).withResolvers = function () { let resolve: any, reject: any; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

render(<App />, document.getElementById('app')!);
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('./sw.js').catch(() => { /* オフライン不可でも動く */ });
