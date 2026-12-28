/*
 * Icon paths adapted from Lucide (https://lucide.dev).
 * ISC License. Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of
 * Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without
 * fee is hereby granted, provided that the above copyright notice and this permission notice
 * appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES.
 */
import type { Category } from '@wayfinder/shared';

type Shape =
  | { d: string }
  | { cx: number; cy: number; r: number }
  | { x: number; y: number; width: number; height: number; rx: number };

const ICONS = {
  search: [{ cx: 11, cy: 11, r: 8 }, { d: 'm21 21-4.3-4.3' }],
  sparkle: [
    {
      d: 'M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0l1.58 6.14a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96l-6.14 1.58a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z',
    },
  ],
  clock: [{ cx: 12, cy: 12, r: 10 }, { d: 'M12 6v6l4 2' }],
  car: [
    {
      d: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2',
    },
    { cx: 7, cy: 17, r: 2 },
    { d: 'M9 17h6' },
    { cx: 17, cy: 17, r: 2 },
  ],
  fuel: [
    { d: 'M3 22h12' },
    { d: 'M4 9h10' },
    { d: 'M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18' },
    { d: 'M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0V9.83a2 2 0 0 0-.59-1.42L18 5' },
  ],
  coffee: [
    { d: 'M10 2v2' },
    { d: 'M14 2v2' },
    { d: 'M6 2v2' },
    {
      d: 'M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1',
    },
  ],
  pharmacy: [
    { d: 'm10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z' },
    { d: 'm8.5 8.5 7 7' },
  ],
  grocery: [
    { cx: 8, cy: 21, r: 1 },
    { cx: 19, cy: 21, r: 1 },
    { d: 'M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12' },
  ],
  restaurant: [
    { d: 'M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2' },
    { d: 'M7 2v20' },
    { d: 'M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7' },
  ],
  ev: [
    {
      d: 'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
    },
  ],
  parking: [{ x: 3, y: 3, width: 18, height: 18, rx: 2 }, { d: 'M9 17V7h4a3 3 0 0 1 0 6H9' }],
  atm: [
    { x: 2, y: 6, width: 20, height: 12, rx: 2 },
    { cx: 12, cy: 12, r: 2 },
    { d: 'M6 12h.01M18 12h.01' },
  ],
  check: [{ d: 'M20 6 9 17l-5-5' }],
  'dashed-circle': [
    { d: 'M10.1 2.18a10 10 0 0 1 3.8 0' },
    { d: 'M13.9 21.82a10 10 0 0 1-3.8 0' },
    { d: 'M17.61 3.72a10 10 0 0 1 2.69 2.7' },
    { d: 'M2.18 13.9a10 10 0 0 1 0-3.8' },
    { d: 'M20.28 17.61a10 10 0 0 1-2.7 2.69' },
    { d: 'M21.82 10.1a10 10 0 0 1 0 3.8' },
    { d: 'M3.72 6.39a10 10 0 0 1 2.7-2.69' },
    { d: 'M6.39 20.28a10 10 0 0 1-2.69-2.7' },
  ],
  question: [
    { cx: 12, cy: 12, r: 10 },
    { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3' },
    { d: 'M12 17h.01' },
  ],
  info: [{ cx: 12, cy: 12, r: 10 }, { d: 'M12 16v-4' }, { d: 'M12 8h.01' }],
  warning: [
    { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' },
    { d: 'M12 9v4' },
    { d: 'M12 17h.01' },
  ],
  more: [
    { cx: 12, cy: 12, r: 1 },
    { cx: 19, cy: 12, r: 1 },
    { cx: 5, cy: 12, r: 1 },
  ],
  plus: [{ d: 'M5 12h14' }, { d: 'M12 5v14' }],
  close: [{ d: 'M18 6 6 18' }, { d: 'm6 6 12 12' }],
  chevron: [{ d: 'm9 18 6-6-6-6' }],
  arrow: [{ d: 'M5 12h14' }, { d: 'm12 5 7 7-7 7' }],
  message: [{ d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }],
  mic: [
    { d: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z' },
    { d: 'M19 10v2a7 7 0 0 1-14 0v-2' },
    { d: 'M12 19v3' },
  ],
  play: [{ d: 'm6 3 14 9-14 9z' }],
  flag: [{ d: 'M4 22V4' }, { d: 'M4 4h13l-2.5 4 2.5 4H4' }],
  locate: [
    { d: 'M2 12h3M19 12h3M12 2v3M12 19v3' },
    { cx: 12, cy: 12, r: 7 },
    { cx: 12, cy: 12, r: 3 },
  ],
  compass: [
    { cx: 12, cy: 12, r: 10 },
    { d: 'm16.24 7.76-1.8 5.41a2 2 0 0 1-1.27 1.27L7.76 16.24l1.8-5.41a2 2 0 0 1 1.27-1.27z' },
  ],
  'map-pin': [
    {
      d: 'M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0',
    },
    { cx: 12, cy: 10, r: 3 },
  ],
  route: [
    { cx: 6, cy: 19, r: 3 },
    { d: 'M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15' },
    { cx: 18, cy: 5, r: 3 },
  ],
  barrier: [
    { x: 2, y: 6, width: 20, height: 8, rx: 1 },
    { d: 'M17 14v7M7 14v7M17 3v3M7 3v3' },
    { d: 'M10 14 2.3 6.3M14 6l7.7 7.7M8 6l8 8' },
  ],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;
export type IconSize = 16 | 20 | 24;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** The icon of each stop category. */
export const CATEGORY_ICONS: Readonly<Record<Category, IconName>> = {
  fuel: 'fuel',
  coffee: 'coffee',
  pharmacy: 'pharmacy',
  grocery: 'grocery',
  restaurant: 'restaurant',
  ev_charging: 'ev',
  parking: 'parking',
  atm: 'atm',
};

/** A category's icon, or the map pin for anything else. */
export function categoryIcon(category: string | null | undefined): IconName {
  return (category && CATEGORY_ICONS[category as Category]) || 'map-pin';
}

/**
 * A 24 px line icon drawn in the current text colour. Decorative (hidden from assistive
 * technology) unless it has a label.
 */
export function Icon(props: { name: IconName; size?: IconSize; label?: string }) {
  const size = props.size ?? 20;
  const a11y = props.label
    ? { role: 'img', 'aria-label': props.label }
    : { 'aria-hidden': true, focusable: 'false' as const };
  return (
    <svg
      className="wf-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...a11y}
    >
      {ICONS[props.name].map((shape, i) =>
        'd' in shape ? (
          <path key={i} d={shape.d} />
        ) : 'r' in shape ? (
          <circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} />
        ) : (
          <rect key={i} {...shape} />
        ),
      )}
    </svg>
  );
}
