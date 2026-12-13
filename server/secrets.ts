// Keys and tokens are masked before anyone reads a text that may hold one: an error a connector or an
// outside server sent back, the last words a local connector wrote before it stopped, a concern on the
// Agent page. The model, the record and the person all see the masked text (round 19; was in
// server/resident/upkeep.ts).
export const maskSecrets = (s: string) =>
  s
    .replace(/\bpk_[A-Za-z0-9_\-]+/g, 'pk_***')
    .replace(/\b(sk|xai|rk)-[A-Za-z0-9_\-]{8,}/g, '$1-***')
    .replace(/\bAIza[0-9A-Za-z_\-]{20,}/g, 'AIza***')
    .replace(/\b(gh[pousr]_|xox[abprs]-|glpat-)[A-Za-z0-9_\-]{8,}/g, '$1***')
    .replace(/\b\d{5,}:[A-Za-z0-9_\-]{30,}\b/g, '***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]{8,}/gi, '$1 ***')
    .replace(/\b(api[_-]?key|access[_-]?token|token|secret|password|key)=([^&\s"']+)/gi, '$1=***')
    .replace(/"(api[_-]?key|access[_-]?token|token|secret|password|authorization)"\s*:\s*"[^"]{6,}"/gi, '"$1":"***"')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi, '$1');
