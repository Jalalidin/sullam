// Message wording shared by watches, desk tasks and other pack-written text: {{var}} placeholders and
// counted forms, so a pack can say "{{n|one cheque|# cheques}}" in English and its four Arabic forms.

/** {{n|one|many}} (2 forms), {{n|one|two|many}} (3) or {{n|one|two|few|many}} (4, few = 3 to 10, as Arabic counts); # is the number. */
export function pluralForm(k: number, forms: string[]) {
  const i = forms.length >= 4 ? (k === 1 ? 0 : k === 2 ? 1 : k >= 3 && k <= 10 ? 2 : 3) : forms.length === 3 ? (k === 1 ? 0 : k === 2 ? 1 : 2) : k === 1 ? 0 : 1;
  return forms[Math.min(i, forms.length - 1)].replace(/#/g, String(k));
}

/** Fills {{var}} from vars: a known but empty var becomes '', an unknown one stays as written so it shows. */
export const fillText = (text: string, vars: Record<string, any>) =>
  text.replace(/\{\{\s*([\w.]+)\s*((?:\|[^|}]*)*)\}\}/g, (all, k, alts) => {
    if (!(k in vars)) return all;
    const v = vars[k];
    if (alts) return pluralForm(Number(v) || 0, String(alts).slice(1).split('|'));
    return v == null ? '' : String(v);
  });
