// The panel's words, in Arabic when the Mac speaks Arabic, and its Stop button (desktop/panel-preload.cjs).
const app = new URLSearchParams(location.search).get('app') || '';
const ar = (navigator.language || '').toLowerCase().startsWith('ar');
document.documentElement.lang = ar ? 'ar' : 'en';
document.documentElement.dir = ar ? 'rtl' : 'ltr';
document.getElementById('what').textContent = ar ? `سُلّم يستخدم ${app}` : `Sullam is using ${app}`;
document.getElementById('hint').textContent = ar ? 'Esc للإيقاف' : 'Esc to stop';
const stop = document.getElementById('stop');
stop.textContent = ar ? 'إيقاف' : 'Stop';
stop.addEventListener('click', () => window.sullamPanel?.stop());
