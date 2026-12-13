// Hash router: #/desk/licensing/inbox?case=123. Small on purpose; works behind any reverse proxy
// path a client gives us without server rewrites.
import { useEffect, useState, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react';

export interface Route {
  path: string; // '/desk/licensing/inbox'
  parts: string[];
  query: URLSearchParams;
  hash: string;
}

function parse(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [p, q = ''] = raw.split('?');
  const path = p.startsWith('/') ? p : `/${p}`;
  return { path, parts: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q), hash: raw };
}

export function useRoute(): Route {
  const [r, setR] = useState(parse);
  useEffect(() => {
    const on = () => setR(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}

/** navigate('/desk/licensing') or navigate('#/desk/licensing'). */
export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const h = to.startsWith('#') ? to : `#${to.startsWith('/') ? to : `/${to}`}`;
  if (opts.replace) {
    history.replaceState(null, '', h);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else window.location.hash = h;
}

// A request that a click inside Sullam asks to send as soon as Home opens. It is kept here, in this page's
// memory, and never in the address: an address can come from anywhere (another site, a mail, the desktop
// app's sullam:// link), so it can fill the message box but never send.
let toSend: { text: string; until: number } | null = null;

/** Opens Home with this request in the message box and sends it at once. Only for a click inside Sullam. */
export function askNow(text: string) {
  toSend = { text, until: Date.now() + 30_000 };
  navigate(`/?prompt=${encodeURIComponent(text)}`);
}
/** Whether a click inside Sullam asked for this text to be sent (askNow); a prompt from the address alone is not. */
export const sendAsked = (text: string | null | undefined) => !!text && !!toSend && toSend.text === text && toSend.until > Date.now();
/** Once it is sent: going back, or opening the same address again, only fills the box. */
export const sendDone = () => void (toSend = null);

/** Updates one query parameter on the current route. */
export function setQuery(key: string, value: string | null, replace = true) {
  const r = parse();
  if (value == null || value === '') r.query.delete(key);
  else r.query.set(key, value);
  const qs = r.query.toString();
  navigate(`${r.path}${qs ? `?${qs}` : ''}`, { replace });
}

export const href = (to: string) => (to.startsWith('#') ? to : `#${to.startsWith('/') ? to : `/${to}`}`);

export function Link({ to, children, onClick, ...rest }: { to: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      href={href(to)}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

/** matchPath('/desk/:id/:tab?', '/desk/licensing') → { id: 'licensing', tab: undefined } */
export function matchPath(pattern: string, path: string): Record<string, string | undefined> | null {
  const pp = pattern.split('/').filter(Boolean);
  const parts = path.split('/').filter(Boolean);
  const params: Record<string, string | undefined> = {};
  let i = 0;
  for (; i < pp.length; i++) {
    const seg = pp[i];
    if (seg === '*') {
      params['*'] = parts.slice(i).map(decodeURIComponent).join('/');
      return params;
    }
    const optional = seg.endsWith('?');
    const name = seg.replace(/^:/, '').replace(/\?$/, '');
    if (seg.startsWith(':')) {
      if (parts[i] == null) {
        if (optional) {
          params[name] = undefined;
          continue;
        }
        return null;
      }
      params[name] = decodeURIComponent(parts[i]);
    } else if (parts[i] !== seg) return null;
  }
  return parts.length <= pp.length ? params : null;
}

// ---- page name --------------------------------------------------------------
// The heading of the page on screen. PageHead reports it; the shell puts it in the tab title.
let pageName = '';
const nameSubs = new Set<() => void>();
export function setPageName(name: string) {
  if (name === pageName) return;
  pageName = name;
  nameSubs.forEach((f) => f());
}
const subName = (f: () => void) => {
  nameSubs.add(f);
  return () => nameSubs.delete(f);
};
export const usePageName = () => useSyncExternalStore(subName, () => pageName);
