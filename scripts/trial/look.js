// Puts the trial copy into a language and theme, then reloads it:
//   node scripts/trial/cdp.mjs 9333 "window.__look = { lang: 'ar', theme: 'dark' };" scripts/trial/look.js
const want = window.__look || { lang: 'en', theme: 'light' };
localStorage.setItem('sullam.lang', want.lang);
localStorage.setItem('sullam.theme', want.theme);
setTimeout(() => location.reload(), 50);
return want;
