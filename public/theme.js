(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const modes = ['system', 'light', 'dark'];
  const key = 'syncclip.appearance';
  let preference = 'system';
  try {
    const saved = localStorage.getItem(key);
    if (modes.includes(saved)) preference = saved;
  } catch { /* The current page can still switch themes. */ }

  function apply() {
    const dark = preference === 'dark' || (preference === 'system' && system.matches);
    root.dataset.appearance = preference;
    root.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#171722' : '#f5f3fa';
    document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content = dark ? 'black-translucent' : 'default';
  }

  apply();
  if (system.addEventListener) system.addEventListener('change', apply);
  else system.addListener(apply);
  window.addEventListener('syncclip:appearance', (event) => {
    if (!modes.includes(event.detail)) return;
    preference = event.detail;
    try { localStorage.setItem(key, preference); } catch { /* Storage can be disabled. */ }
    apply();
  });
})();
