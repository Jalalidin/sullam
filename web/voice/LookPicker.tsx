// Choosing how Sullam appears in a call: each look runs live from the call in progress, or from a
// recorded exchange when there is no call, so a look is judged moving, not as a still.
import { useI18n } from '../lib/i18n.tsx';
import { cx } from '../ui/index.tsx';
import { useCall } from './call.ts';
import { setLook, useLook } from './look.ts';
import { Presence } from './presence/Presence.tsx';
import { LOOKS, type Look } from './presence/types.ts';

const WORDS: Record<Look, { en: [string, string]; ar: [string, string] }> = {
  ember: { en: ['Ember', 'Smoke with a bright heart'], ar: ['جمرة', 'دخان بقلب مضيء'] },
  ladder: { en: ['Ladder', "Sullam's own mark, alive"], ar: ['السلّم', 'علامة سُلّم، حيّة'] },
  face: { en: ['Face', 'Two eyes and a mouth'], ar: ['وجه', 'عينان وفم'] },
};

export function LookPicker({ size = 96 }: { size?: number }) {
  const { lang } = useI18n();
  const chosen = useLook();
  const live = useCall().status !== 'idle';
  return (
    <div className="look-picker" role="radiogroup">
      {LOOKS.map((l) => {
        const [name, sub] = WORDS[l][lang === 'ar' ? 'ar' : 'en'];
        return (
          <button key={l} type="button" role="radio" aria-checked={chosen === l} className={cx('look-option', chosen === l && 'on')} onClick={() => setLook(l)}>
            <Presence look={l} size={size} source={live ? 'call' : 'demo'} />
            <b>{name}</b>
            <span>{sub}</span>
          </button>
        );
      })}
    </div>
  );
}
