(function () {
  try {
    var saved = localStorage.getItem('ddd_v1_theme') || 'system';
    var dark =
      saved === 'dark' ||
      (saved === 'system' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var meta = document.getElementById('meta-theme-color');
    if (meta) meta.setAttribute('content', dark ? '#101210' : '#1b5a40');
  } catch (e) {
    // Ignore storage errors in restricted browsing contexts
  }
})();
