// Which apps Sullam may see and use on the screen (stage 14), and how far. Decided by bundle id, with the
// app's name as a second look for banking, money and password apps that no list can name in advance.
//   never      not looked at, not used: Sullam itself, System Settings, macOS's own questions and password
//              windows, password managers, banking and money apps, installers, remote control
//   view       looked at and scrolled only: browsers (Sullam's own browser is for acting on sites)
//   no-typing  looked at, scrolled and buttons pressed, never typed into: terminals
//   careful    each press, key or typing asks first, since it could send or delete: mail, messages, Finder
//   use        looked at and used for the rest of the task, once the person allowed the app
export type Reach = 'never' | 'view' | 'no-typing' | 'careful' | 'use';

const MACOS = 'That is one of macOS’s own questions or password windows: only you answer those.';
const NEVER: Record<string, string> = {
  'com.apple.systempreferences': 'System Settings changes the Mac itself, so Sullam leaves it to you.',
  'com.apple.Settings': 'System Settings changes the Mac itself, so Sullam leaves it to you.',
  'com.apple.SecurityAgent': MACOS,
  'com.apple.UserNotificationCenter': MACOS,
  'com.apple.coreservices.uiagent': MACOS,
  'com.apple.LocalAuthentication.UIAgent': MACOS,
  'com.apple.loginwindow': MACOS,
  'com.apple.ScreenSaver.Engine': MACOS,
  'com.apple.universalAccessAuthWarn': MACOS,
  'com.apple.keychainaccess': 'Sullam never uses the keychain or password managers.',
  'com.apple.Passwords': 'Sullam never uses the keychain or password managers.',
  'com.1password.1password': 'Sullam never uses the keychain or password managers.',
  'com.agilebits.onepassword7': 'Sullam never uses the keychain or password managers.',
  'com.bitwarden.desktop': 'Sullam never uses the keychain or password managers.',
  'org.keepassxc.keepassxc': 'Sullam never uses the keychain or password managers.',
  'com.lastpass.LastPass': 'Sullam never uses the keychain or password managers.',
  'in.sinew.Enpass-Desktop': 'Sullam never uses the keychain or password managers.',
  'com.apple.installer': 'That app installs or removes things on the Mac.',
  'com.apple.DiskUtility': 'That app erases and changes disks.',
  'com.apple.ActivityMonitor': 'That app stops programs.',
  'com.apple.MigrateAssistant': 'That app moves a whole Mac’s contents.',
  'com.apple.bootcampassistant': 'That app changes how the Mac starts.',
  'com.apple.ScreenSharing': 'That app controls other computers.',
  'com.teamviewer.TeamViewer': 'That app controls other computers.',
  'com.philandro.anydesk': 'That app controls other computers.',
};
const NEVER_NAME: [RegExp, string][] = [
  [/password|keychain|1password|bitwarden|keepass|lastpass|dashlane|enpass|authenticator/i, 'Sullam never uses the keychain or password managers.'],
  [/\b(bank|banking|wallet|crypto|bitcoin|ethereum|ledger live|exodus|coinbase|binance|kraken|metamask|trezor|paypal|venmo|revolut|wise|trading|broker)\b/i, 'Sullam does not use banking, trading or money apps.'],
];
const VIEW = new Set(['com.apple.Safari', 'com.apple.SafariTechnologyPreview', 'com.google.Chrome', 'com.google.Chrome.canary', 'org.mozilla.firefox', 'org.mozilla.firefoxdeveloperedition', 'com.microsoft.edgemac', 'company.thebrowser.Browser', 'com.brave.Browser', 'com.operasoftware.Opera', 'com.vivaldi.Vivaldi', 'com.kagi.kagimacOS', 'com.duckduckgo.macos.browser', 'app.zen-browser.zen', 'com.openai.atlas']);
const NO_TYPING = new Set(['com.apple.Terminal', 'com.googlecode.iterm2', 'dev.warp.Warp-Stable', 'com.mitchellh.ghostty', 'net.kovidgoyal.kitty', 'org.alacritty', 'com.github.wez.wezterm', 'co.zeit.hyper', 'com.apple.ScriptEditor2', 'com.apple.Automator', 'com.apple.shortcuts']);
const CAREFUL = new Set(['com.apple.mail', 'com.microsoft.Outlook', 'com.readdle.smartemail-Mac', 'com.apple.MobileSMS', 'net.whatsapp.WhatsApp', 'desktop.WhatsApp', 'com.tinyspeck.slackmacgap', 'ru.keepcoder.Telegram', 'org.telegram.desktop', 'com.microsoft.teams2', 'com.microsoft.teams', 'com.hnc.Discord', 'org.whispersystems.signal-desktop', 'com.apple.FaceTime', 'us.zoom.xos', 'com.skype.skype', 'com.facebook.archon', 'com.apple.finder']);

export interface AppReach {
  reach: Reach;
  /** Why, in plain words, for the person and the model. */
  why: string;
}

export function reachOf(bundle: string, name: string): AppReach {
  const b = String(bundle || '');
  if (/^app\.sullam\./i.test(b) || /^sullam\b/i.test(name)) return { reach: 'never', why: 'Sullam does not use itself.' };
  if (NEVER[b]) return { reach: 'never', why: NEVER[b] };
  for (const [re, why] of NEVER_NAME) if (re.test(name) || re.test(b)) return { reach: 'never', why };
  if (VIEW.has(b)) return { reach: 'view', why: 'In a browser Sullam only looks and scrolls: its own browser is for acting on sites.' };
  if (NO_TYPING.has(b)) return { reach: 'no-typing', why: `In ${name || 'a terminal'} Sullam only looks, scrolls and presses buttons; it never types there.` };
  if (CAREFUL.has(b)) return { reach: 'careful', why: b === 'com.apple.finder' ? 'In Finder a press or a key can move or delete files, so each step asks first.' : `In ${name || 'that app'} a press, a key or typing could send a message, so each step asks first.` };
  return { reach: 'use', why: '' };
}

/** Whether an action is allowed at this reach at all (asking comes after). */
export function actionAllowed(reach: Reach, action: string): boolean {
  if (reach === 'never') return false;
  if (reach === 'view') return action === 'scroll';
  if (reach === 'no-typing') return action === 'scroll' || action === 'press';
  return true;
}

/** Bundle ids for app names the person or the model may give, so an app that is never used is refused before anyone is asked. */
const BY_NAME: Record<string, string> = {
  'system settings': 'com.apple.systempreferences',
  'system preferences': 'com.apple.systempreferences',
  settings: 'com.apple.systempreferences',
  'keychain access': 'com.apple.keychainaccess',
  passwords: 'com.apple.Passwords',
  '1password': 'com.1password.1password',
  bitwarden: 'com.bitwarden.desktop',
  'activity monitor': 'com.apple.ActivityMonitor',
  'disk utility': 'com.apple.DiskUtility',
  installer: 'com.apple.installer',
  'screen sharing': 'com.apple.ScreenSharing',
  terminal: 'com.apple.Terminal',
  iterm: 'com.googlecode.iterm2',
  iterm2: 'com.googlecode.iterm2',
  safari: 'com.apple.Safari',
  'google chrome': 'com.google.Chrome',
  chrome: 'com.google.Chrome',
  firefox: 'org.mozilla.firefox',
  mail: 'com.apple.mail',
  messages: 'com.apple.MobileSMS',
  finder: 'com.apple.finder',
};
export const bundleForName = (name: string) => BY_NAME[String(name || '').trim().toLowerCase().replace(/\.app$/, '')] || '';
