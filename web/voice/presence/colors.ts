// Colours for a look that draws in WebGL: read from the page's own tokens at the moment it mounts, so
// the palette stays the one source (scripts/check-colors.mts allows no colour written in code). The
// browser resolves the token (including color-mix) on a hidden element; a 1x1 canvas turns that into
// the red, green and blue the shader needs.
export function tokenRgb(host: HTMLElement, token: string): [number, number, number] {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;width:0;height:0;overflow:hidden;color:var(${token})`;
  host.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return [1, 1, 1];
  g.fillStyle = resolved;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return [r / 255, gr / 255, b / 255];
}
