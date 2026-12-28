// Was the keyboard used last, or a pointer? A browser shows the focus frame in every text field, and
// often after the app has moved the focus itself. The styles (base.css) hide it while a pointer is in
// use: `data-pointer` on the root. Until something is used, the browser decides.

/** Alone they move nothing: they are held for a click or for a shortcut. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
/** What still moves around the page from inside a field. Any other key there is typing. */
const LEAVES_TEXTAREA = new Set(['Tab', 'Escape']);
const LEAVES_INPUT = new Set([...LEAVES_TEXTAREA, 'Enter', 'ArrowUp', 'ArrowDown']);

function isTyping({ target, key }: KeyboardEvent): boolean {
  if (target instanceof HTMLTextAreaElement) return !LEAVES_TEXTAREA.has(key);
  return target instanceof HTMLInputElement && !LEAVES_INPUT.has(key);
}

/** Returns what stops it. */
export function watchInputMode(): () => void {
  const root = document.documentElement;
  const onPointer = () => root.toggleAttribute('data-pointer', true);
  const onKey = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!MODIFIERS.has(event.key) && !isTyping(event)) root.toggleAttribute('data-pointer', false);
  };
  // Before any handler of the app, which may move the focus.
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey, true);
  return () => {
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('keydown', onKey, true);
    root.toggleAttribute('data-pointer', false);
  };
}
