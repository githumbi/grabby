// All icons are 16x16, stroke-based with currentColor for theme compatibility
import { paths, type IconSpec } from '../ui/dom';

export const ICON_GRAB: IconSpec = {
  shapes: paths(
    'M5.5 7V3.5a1 1 0 0 1 2 0V7',
    'M7.5 6.5V2.5a1 1 0 0 1 2 0v4',
    'M9.5 7V3.5a1 1 0 0 1 2 0V8',
    'M5.5 7V5.5a1 1 0 0 0-2 0V9a4 4 0 0 0 4 4h1.5a4 4 0 0 0 4-4V6a1 1 0 0 0-2 0',
  ),
};

export const ICON_HISTORY: IconSpec = {
  shapes: [{ tag: 'circle', attrs: { cx: '8', cy: '8', r: '6' } }, ...paths('M8 4.5V8l2.5 1.5')],
};

export const ICON_POWER: IconSpec = {
  shapes: paths('M8 2v5', 'M4.5 4a5.5 5.5 0 1 0 7 0'),
};

export const ICON_DISMISS: IconSpec = {
  shapes: paths('M4 4l8 8M12 4l-8 8'),
};

export const ICON_CHECK_CIRCLE: IconSpec = {
  fill: 'none',
  shapes: [
    { tag: 'circle', attrs: { cx: '8', cy: '8', r: '7', fill: '#22c55e' } },
    { tag: 'path', attrs: { d: 'M5 8l2 2 4-4', stroke: '#fff', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
  ],
};

export const ICON_CHECK_SMALL: IconSpec = {
  viewBox: '0 0 10 10',
  size: 10,
  fill: 'none',
  shapes: [
    { tag: 'path', attrs: { d: 'M2 5.5l2 2 4-4', stroke: '#fff', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
  ],
};

export const ICON_EDIT: IconSpec = {
  size: 12,
  shapes: paths('M10.5 2.5l3 3L6 13H3v-3z', 'M9 4l3 3'),
};

export const ICON_IMAGE: IconSpec = {
  shapes: paths('M2.5 3h11v10h-11z', 'M3 11.5l3.2-3.5 2.6 2.8 1.6-1.6 2.9 2.8', 'M10.5 6h.01'),
};

export const ICON_DELETE: IconSpec = {
  size: 14,
  shapes: paths('M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.7 7v3.5M9.3 7v3.5'),
};
