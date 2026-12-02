// Web browsers on this Mac, by bundle id: one list for the screen rules (server/screen/rules.ts) and for
// AppleScript (server/mac/script.ts), so the two never disagree about what a browser is.

export const BROWSERS: Record<string, string> = {
  'com.apple.Safari': 'Safari',
  'com.apple.SafariTechnologyPreview': 'Safari Technology Preview',
  'com.google.Chrome': 'Google Chrome',
  'com.google.Chrome.canary': 'Google Chrome Canary',
  'org.mozilla.firefox': 'Firefox',
  'org.mozilla.firefoxdeveloperedition': 'Firefox Developer Edition',
  'com.microsoft.edgemac': 'Microsoft Edge',
  'company.thebrowser.Browser': 'Arc',
  'com.brave.Browser': 'Brave',
  'com.operasoftware.Opera': 'Opera',
  'com.vivaldi.Vivaldi': 'Vivaldi',
  'com.kagi.kagimacOS': 'Orion',
  'com.duckduckgo.macos.browser': 'DuckDuckGo',
  'app.zen-browser.zen': 'Zen',
  'com.openai.atlas': 'ChatGPT Atlas',
};
export const isBrowser = (bundle: string) => Object.prototype.hasOwnProperty.call(BROWSERS, String(bundle || ''));

/**
 * Browsers whose page Sullam may act on through the screen once the person switches that on (stage 16):
 * the ones whose page address and items were tried. The others stay look-only.
 */
export const ACTING_BROWSERS = new Set(['com.apple.Safari', 'com.google.Chrome']);
/** Chromium browsers build their page's accessibility tree only when asked (AXEnhancedUserInterface). */
export const CHROMIUM = new Set(['com.google.Chrome', 'com.google.Chrome.canary', 'com.microsoft.edgemac', 'company.thebrowser.Browser', 'com.brave.Browser', 'com.operasoftware.Opera', 'com.vivaldi.Vivaldi', 'com.openai.atlas']);
