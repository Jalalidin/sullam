// The approval shortcut (⌘↵ / Ctrl+↵) on the Activity page's approval cards, kept apart from the page so
// the checks can test it. It approves only the card that holds the keyboard focus: never the card under the
// pointer, never the first card by default, and nothing at all when focus is anywhere else on the page.

/** The attribute an approval card carries, with its finding's id, so the shortcut can find the focused card. */
export const APPROVAL_ATTR = 'data-approval';

/** Whether a key press is the approval shortcut: ⌘ or Ctrl with Enter, not held down. */
export function isApproveChord(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }) {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.repeat;
}

/**
 * The card the shortcut approves: the one whose id is `focusedId` (the card that holds focus), if it can be
 * approved. None when focus is outside every card, when that card cannot be approved, or while any card's
 * letter is open for editing, so an edit can't be skipped by accident.
 */
export function shortcutCard<T extends { id: string; canApprove: boolean }>(cards: readonly T[], focusedId: string | null | undefined, editing: ReadonlySet<string>): T | null {
  if (!focusedId || editing.size) return null;
  const f = cards.find((x) => x.id === focusedId);
  return f && f.canApprove ? f : null;
}
