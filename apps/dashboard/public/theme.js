/* First-paint entry, kept deliberately independent of the application bundle.
 * Match readTheme/applyTheme in src/lib/v2-preferences.ts. The browser test
 * exercises parity; this local script runs under the existing script policy.
 */
(() => {
  let theme = 'dark';
  try {
    if (JSON.parse(localStorage.getItem('nicx-v2:theme') ?? 'null') === 'light') theme = 'light';
  } catch { /* Unavailable storage uses the documented default. */ }
  document.documentElement.dataset.theme = theme;
  const color = document.querySelector('meta[name="theme-color"]');
  if (color) color.content = color.dataset[theme] || color.content;
})();
