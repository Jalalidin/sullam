// Fetches the drag-to-dismiss bottom sheet (ui/phone-sheet.tsx, which brings the Motion library) on a
// phone only, in the background at start. An overlay asks for it when it opens: if it has arrived the
// sheet follows the finger; if not (the first second, or a computer) the overlay is the plain one,
// which a stylesheet already lays out as a bottom sheet on a narrow screen.
import type { ComponentType } from 'react';
import type { DragSheetProps } from './phone-sheet.tsx';

let Drag: ComponentType<DragSheetProps> | null = null;
let loading: Promise<void> | null = null;

const onPhone = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(max-width: 720px)').matches && window.matchMedia('(pointer: coarse)').matches;

export function preloadPhoneSheet() {
  if (!onPhone()) return;
  loading ||= import('./phone-sheet.tsx')
    .then((mod) => {
      Drag = mod.DragSheet;
    })
    .catch(() => {
      loading = null; // offline just now: the plain sheet is used, and the next start tries again
    });
}

/** The draggable sheet when this is a phone and it has loaded, else null. */
export const phoneSheet = () => (onPhone() ? Drag : null);
