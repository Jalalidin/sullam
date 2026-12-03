// Runs before the app loads, so the first thing painted is already in the right theme: the person's
// own choice, else the device's. (A file, not text in the page: the page's security rule allows no
// inline script.) web/lib/session.tsx takes over once the app is up.
(function () {
  var theme;
  try {
    theme = localStorage.getItem('sullam.theme');
  } catch (e) {
    theme = null;
  }
  if (theme !== 'light' && theme !== 'dark') theme = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  // The bar above the page (a phone's status bar, a browser's own frame) takes the page's colour.
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#191919' : '#fbfbfb');
})();
