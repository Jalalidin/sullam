// Welcome, starting and error screens of the desktop app. Talks to main.mjs only through
// window.sullamDesktop (preload.cjs).
const q = new URLSearchParams(location.search);
const bridge = window.sullamDesktop;
let lang = localStorage.getItem('sullam.desktop.lang') || (navigator.language.startsWith('ar') ? 'ar' : 'en');
const $ = (id) => document.getElementById(id);

function paint() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  for (const el of document.querySelectorAll('[data-t]')) {
    const [en, ar] = el.dataset.t.split('|');
    el.textContent = lang === 'ar' ? ar : en;
  }
  $('lang').textContent = lang === 'ar' ? 'English' : 'العربية';
  // An error comes in English, and in Arabic too when the app has its words (main.mjs, showError).
  if (view === 'error') $('problem').textContent = (lang === 'ar' && q.get('message_ar')) || q.get('message') || 'Unknown problem.';
  const current = q.get('current');
  $('tag-local').textContent = current === 'local' ? (lang === 'ar' ? 'الحالي' : 'Current') : '';
  $('tag-remote').textContent = current === 'remote' ? (lang === 'ar' ? 'الحالي' : 'Current') : '';
}
$('lang').onclick = () => {
  lang = lang === 'ar' ? 'en' : 'ar';
  localStorage.setItem('sullam.desktop.lang', lang);
  paint();
};

const view = ['choose', 'starting', 'keychain', 'error'].includes(q.get('view')) ? q.get('view') : 'choose';
$(view).classList.add('on');
$('kc-last').hidden = q.get('moving') !== '1';

const say = (en, ar) => ($('err').textContent = lang === 'ar' ? ar : en);
async function start(choice) {
  say('', '');
  const r = await bridge.start(choice);
  if (r?.error) say(r.error, r.error);
}
$('pick-local').onclick = () => {
  $('pick-local').setAttribute('aria-pressed', 'true');
  $('pick-remote').setAttribute('aria-pressed', 'false');
  $('remote-form').classList.remove('on');
  start({ mode: 'local' });
};
$('pick-remote').onclick = () => {
  $('pick-remote').setAttribute('aria-pressed', 'true');
  $('pick-local').setAttribute('aria-pressed', 'false');
  $('remote-form').classList.add('on');
  $('remote-url').focus();
};
$('remote-form').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('connect');
  btn.disabled = true;
  say('Checking the address…', 'جارٍ التحقق من العنوان…');
  try {
    await start({ mode: 'remote', url: $('remote-url').value });
  } finally {
    btn.disabled = false;
  }
};
$('retry').onclick = () => bridge.retry();
$('log').onclick = () => bridge.showLog();
$('switch').onclick = () => location.replace(`${location.pathname}?view=choose`);
paint();
