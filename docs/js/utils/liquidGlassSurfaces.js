/**
 * Liquid glass beyond the player bar and the search box (those two attach
 * themselves). It goes on what floats over the page, where there's something
 * moving behind it to bend:
 *   - the top bar, once the page scrolls under it,
 *   - the tab bar on phones,
 *   - right-click / long-press menus,
 *   - toasts,
 *   - dialogs.
 * Not the sidebar or Now Playing (kept as they are), not the queue drawer
 * (a tall panel like the sidebar), not the video controls (they'd bend a
 * playing film and redraw every frame), and not cards or rows (too many).
 *
 * Menus, toasts and dialogs come and go, so one observer on <body> (direct
 * children only) and on the toast stack attaches the glass when they arrive
 * and detaches it when they leave. The look per surface (blur it fades from,
 * veil, tint) is in glass.css.
 */
import { attachLiquidGlass } from './liquidGlass.js';

/** bezel / bend / magnify per surface; small ones bend less. */
export const SHAPES = {
  header: { bezel: 16, bend: 16, magnify: 0.05 },
  tabBar: { bezel: 14, bend: 14, magnify: 0.06 },
  menu: { bezel: 12, bend: 12, magnify: 0.05 },
  toast: { bezel: 12, bend: 12, magnify: 0.05 },
  dialog: { bezel: 18, bend: 18, magnify: 0.04 },
};

const has = (node, cls) => node.classList.contains(cls);
const isElement = (node) => node?.nodeType === 1;

/** Glass for something that just arrived under <body> or in the toast stack. */
export function glassFor(node) {
  if (!isElement(node)) return null;
  if (has(node, 'context-menu')) {
    return attachLiquidGlass(node, { ...SHAPES.menu, isVisible: () => has(node, 'active') });
  }
  if (has(node, 'toast')) {
    return attachLiquidGlass(node, { ...SHAPES.toast, isVisible: () => has(node, 'show') });
  }
  if (has(node, 'modal-backdrop')) {
    const box = node.querySelector(':scope > .modal');
    return box ? attachLiquidGlass(box, { ...SHAPES.dialog, isVisible: () => has(node, 'active'), watch: [node] }) : null;
  }
  if (node.id === 'bottom-nav') {
    return attachLiquidGlass(node, { ...SHAPES.tabBar, isVisible: () => node.offsetWidth > 0 }); // only on phones
  }
  return null;
}

function release(node) {
  if (!isElement(node)) return;
  node._liquidGlass?.detach();
  node.querySelector(':scope > .modal')?._liquidGlass?.detach();
}

let observer = null;

export function initLiquidGlassSurfaces() {
  if (observer || typeof document === 'undefined') return;
  const header = document.getElementById('header');
  if (header) {
    attachLiquidGlass(header, {
      ...SHAPES.header,
      isVisible: () => document.body.classList.contains('is-scrolled'), // transparent at the top
      watch: [document.body],
    });
  }
  const watchStack = (stack) => {
    observer.observe(stack, { childList: true });
    for (const t of stack.children) glassFor(t);
  };
  observer = new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.removedNodes) release(n);
      for (const n of r.addedNodes) {
        if (isElement(n) && n.id === 'toast-container') watchStack(n);
        else glassFor(n);
      }
    }
  });
  observer.observe(document.body, { childList: true });
  for (const n of document.body.children) glassFor(n);
  const stack = document.getElementById('toast-container');
  if (stack) watchStack(stack);
}

export function _resetLiquidGlassSurfaces() {
  observer?.disconnect();
  observer = null;
}
