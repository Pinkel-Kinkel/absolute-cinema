// Loads the current version of the app from the site, so the TV gets every update without a new install.
(function () {
  var SITE = 'https://pinkel-kinkel.github.io/absolute-cinema/';
  window.__acTizen = 1;
  var msg = document.getElementById('ac-msg');
  var shell = document.getElementById('ac-shell');
  var waiting = 0;

  function fail() {
    msg.textContent = 'אין חיבור לאינטרנט. לחצו OK כדי לנסות שוב';
    clearTimeout(waiting);
    waiting = setTimeout(load, 15000);
  }

  function onKey(e) {
    if (e.keyCode === 13 && waiting) { clearTimeout(waiting); waiting = 0; load(); }
    if (e.keyCode === 10009) { try { tizen.application.getCurrentApplication().exit(); } catch (x) { /* not on the TV */ } }
  }
  document.addEventListener('keydown', onKey);

  function load() {
    waiting = 0;
    msg.textContent = '';
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 12000);
    fetch(SITE + 'index.html', { cache: 'no-store', signal: ctrl.signal }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.text();
    }).then(function (html) {
      clearTimeout(timer);
      var page = new DOMParser().parseFromString(html, 'text/html');
      var code = page.querySelector('script[type="module"][src]');
      if (!code) throw new Error('no app');
      page.querySelectorAll('link[rel="stylesheet"], link[rel="modulepreload"]').forEach(function (l) {
        var n = document.createElement('link');
        n.rel = l.rel;
        n.crossOrigin = 'anonymous';
        n.href = new URL(l.getAttribute('href'), SITE).href;
        document.head.appendChild(n);
      });
      var s = document.createElement('script');
      s.type = 'module';
      s.crossOrigin = 'anonymous';
      s.src = new URL(code.getAttribute('src'), SITE).href;
      s.onload = function () { document.removeEventListener('keydown', onKey); shell.remove(); };
      s.onerror = function () { s.remove(); fail(); };
      document.head.appendChild(s);
    }).catch(function () { clearTimeout(timer); fail(); });
  }
  load();
})();
