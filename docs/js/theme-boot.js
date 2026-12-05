// Loaded synchronously in <head> so the saved theme applies before the first paint
(function () {
    let theme = 'dark';
    try {
        theme = localStorage.getItem('siteTheme') || 'dark';
    } catch { /* storage blocked: keep the default */ }
    document.documentElement.setAttribute('data-bs-theme', theme === 'light' ? 'light' : 'dark');
})();
