// Renders into jsdom with react-dom, as the other web tests do. No testing library.
import { readFileSync } from 'node:fs';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

let root: Root | undefined;

export function render(node: ReactNode): HTMLElement {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

export function cleanup(): void {
  act(() => root?.unmount());
  root = undefined;
}

/** A style sheet of the app, as text. Paths are from apps/web, where the tests run. */
export const css = (path: string): string => readFileSync(`src/${path}`, 'utf8');

/** The declarations of the first rule whose selector list is exactly `selector`. */
export function rule(sheet: string, selector: string): string {
  const flat = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  const at = flat.split('}').find((block) => {
    const head = block.slice(0, block.lastIndexOf('{')); // also the first rule of a media query
    return head
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .join(', ')
      .endsWith(selector);
  });
  if (!at) throw new Error(`No rule for ${selector}`);
  return at.slice(at.lastIndexOf('{') + 1);
}
