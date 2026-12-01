/**
 * Queue panel — what's playing, what plays next, and what already played.
 *
 * The audio player plays `store.queue` from `store.queueIndex`: playing an
 * album, playlist or Liked Songs fills it with that list, and "Play next" /
 * "Add to queue" (right-click or press-and-hold any song) slot songs in.
 *
 * Before: the panel listed the whole queue as one undivided list (played,
 * current and upcoming mixed), its Now Playing button wasn't wired up, its
 * Shift+S shortcut was never dispatched, its close/remove icons drew as
 * circles, and it only ever appeared by popping open on "Add to queue".
 *
 * Now:
 *   - Open it from the queue button in the player bar or Now Playing, with
 *     Q, or with "Show queue" on the toast after queueing something.
 *   - Three parts: Now playing · Next up (reorder by dragging the grip —
 *     mouse or touch — or Alt+↑/↓; remove; "Clear") · Played (folded).
 *   - Clicking a song plays it from there. "Save as playlist" keeps it.
 *   - Escape closes it. It sits above Now Playing and below dialogs.
 */
import { store } from '../store.js';
import { api } from '../api.js';
import { icon } from '../utils/icons.js';
import { formatTime, escapeHtml } from '../utils/format.js';
import { toast } from './toast.js';
import { modal } from './modal.js';

let panelEl = null;
let returnFocus = null;
let playedOpen = false;

const isAudio = (item) => item && (item.type === 'music' || item.type === 'audiobook' || item.type === 'podcast');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const totalTime = (items) => formatTime(items.reduce((sum, item) => sum + (Number(item.duration) || 0), 0));

function coverSrc(item) {
  if (item.type !== 'music') return api.getThumbnailUrl(item.id);
  const version = item.updatedAt ? new Date(item.updatedAt).getTime() : '';
  return version && typeof api.getCoverUrlVersioned === 'function'
    ? api.getCoverUrlVersioned(item.id, version)
    : api.getCoverUrl(item.id);
}

function ensurePanel() {
  if (panelEl && document.body.contains(panelEl)) return panelEl;
  panelEl = document.createElement('aside');
  panelEl.className = 'queue-panel';
  panelEl.setAttribute('aria-labelledby', 'queue-title');
  panelEl.setAttribute('aria-hidden', 'true');
  panelEl.inert = true;
  panelEl.innerHTML = `
    <header class="queue-header">
      <div class="queue-heading">
        <h2 class="queue-title" id="queue-title" tabindex="-1">Queue</h2>
        <span class="queue-subtitle" id="queue-subtitle"></span>
      </div>
      <button type="button" class="btn btn-icon queue-close" id="queue-close" aria-label="Close queue" title="Close (Esc)">${icon('x', { size: 18 })}</button>
    </header>
    <div class="queue-body" id="queue-body"></div>
    <footer class="queue-footer" id="queue-footer">
      <button type="button" class="btn btn-secondary btn-sm" id="queue-save">${icon('plus', { size: 15 })}<span>Save as playlist</span></button>
    </footer>
  `;
  document.body.appendChild(panelEl);

  panelEl.querySelector('#queue-close').addEventListener('click', () => toggleQueue(false));
  panelEl.querySelector('#queue-save').addEventListener('click', saveQueueAsPlaylist);
  const body = panelEl.querySelector('#queue-body');
  body.addEventListener('click', onBodyClick);
  body.addEventListener('keydown', onBodyKeydown);
  body.addEventListener('pointerdown', onGripDown);
  body.addEventListener('toggle', (event) => {
    if (event.target.matches?.('.queue-played')) playedOpen = event.target.open;
  }, true);
  return panelEl;
}

async function saveQueueAsPlaylist() {
  const queue = store.get('queue') || [];
  if (!queue.length) return toast.info('The queue is empty');

  const name = await modal.prompt({
    title: 'Save queue as playlist',
    label: 'Playlist name',
    value: `Queue ${new Date().toLocaleDateString()}`,
    confirmLabel: 'Save playlist',
  });
  if (!name) return;

  try {
    await api.createPlaylist({ name, items: queue.map(i => i.id) });
    toast.success(`Saved "${name}"`);
    window.dispatchEvent(new CustomEvent('vault:playlists-changed'));
  } catch (err) {
    toast.error(`Could not save playlist: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function row(item, i, kind) {
  const title = escapeHtml(item.title || 'Untitled');
  const meta = escapeHtml(item.artist || item.album || item.type || '');
  const current = kind === 'current';
  const label = current ? `${item.title || 'Untitled'}, now playing` : `Play ${item.title || 'Untitled'}`;
  return `
    <div class="queue-item queue-item-${kind}" data-index="${i}" role="listitem"${current ? ` data-np-id="${escapeHtml(String(item.id))}"` : ''}>
      ${kind === 'next' ? `<span class="queue-grip" data-grip aria-hidden="true" title="Drag to reorder">${icon('grip', { size: 16 })}</span>` : ''}
      <button type="button" class="queue-item-main" data-play="${i}" aria-label="${escapeHtml(label)}"${kind === 'next' ? ' aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"' : ''}>
        <span class="queue-item-cover"><img src="${coverSrc(item)}" alt="" loading="lazy" data-img-fallback="hide">${icon(item.type === 'music' ? 'music' : 'headphones', { size: 16 })}</span>
        <span class="queue-item-info">
          <span class="queue-item-title"${current ? ' data-np-slot="start"' : ''}>${title}</span>
          <span class="queue-item-meta">${meta}</span>
        </span>
        <span class="queue-item-time">${item.duration ? formatTime(item.duration) : ''}</span>
      </button>
      ${current ? '' : `<button type="button" class="btn btn-icon queue-remove" data-remove="${i}" aria-label="Remove ${title} from the queue" title="Remove">${icon('x', { size: 15 })}</button>`}
    </div>`;
}

function renderQueuePanel() {
  if (!panelEl) return;
  const queue = store.get('queue') || [];
  const index = store.get('queueIndex') ?? -1;
  const body = panelEl.querySelector('#queue-body');
  const subtitle = panelEl.querySelector('#queue-subtitle');
  const footer = panelEl.querySelector('#queue-footer');
  const focusedIndex = document.activeElement && body.contains(document.activeElement)
    ? document.activeElement.closest('[data-index]')?.dataset.index : null;

  const current = index >= 0 && index < queue.length ? queue[index] : null;
  const firstNext = current ? index + 1 : 0;
  const upcoming = queue.slice(firstNext);
  const played = current ? queue.slice(0, index) : [];

  subtitle.textContent = queue.length ? `${plural(queue.length, 'song')} · ${totalTime(queue)}` : '';
  footer.hidden = !queue.length;

  if (!queue.length) {
    body.innerHTML = `
      <div class="queue-empty">
        <span class="queue-empty-icon">${icon('queue', { size: 26 })}</span>
        <p class="queue-empty-title">Nothing in the queue</p>
        <p class="queue-empty-text">Play an album, a playlist or Liked Songs and its songs line up here. To add a song, right-click it (or press and hold on a touch screen) and pick <strong>Play next</strong> or <strong>Add to queue</strong>.</p>
      </div>`;
    return;
  }

  const shuffle = Boolean(store.get('shuffle'));
  const repeat = store.get('repeat');
  const notes = [
    shuffle ? `${icon('shuffle', { size: 13 })}<span>Shuffle is on, so these play in a random order.</span>` : '',
    repeat === 'one' ? `${icon('repeat-1', { size: 13 })}<span>Repeat one is on: the current song plays again.</span>` : '',
    repeat === 'all' && upcoming.length ? `${icon('repeat', { size: 13 })}<span>Repeat is on: the queue starts over at the end.</span>` : '',
  ].filter(Boolean);

  body.innerHTML = `
    ${current ? `
      <section class="queue-section" aria-labelledby="queue-now-h">
        <h3 class="queue-section-title" id="queue-now-h">Now playing</h3>
        <div role="list">${row(current, index, 'current')}</div>
      </section>` : ''}
    <section class="queue-section" aria-labelledby="queue-next-h">
      <div class="queue-section-head">
        <h3 class="queue-section-title" id="queue-next-h">Next up${upcoming.length ? ` <span class="queue-count">${plural(upcoming.length, 'song')} · ${totalTime(upcoming)}</span>` : ''}</h3>
        ${upcoming.length ? '<button type="button" class="btn btn-ghost btn-sm" id="queue-clear">Clear</button>' : ''}
      </div>
      ${notes.map((n) => `<p class="queue-note">${n}</p>`).join('')}
      ${upcoming.length
        ? `<div role="list" class="queue-list" id="queue-next">${upcoming.map((item, k) => row(item, firstNext + k, 'next')).join('')}</div>`
        : `<p class="queue-hint">Nothing after this song. Right-click a song (or press and hold) and pick <strong>Play next</strong> or <strong>Add to queue</strong>.</p>`}
    </section>
    ${played.length ? `
      <details class="queue-section queue-played"${playedOpen ? ' open' : ''}>
        <summary class="queue-section-title">Played <span class="queue-count">${plural(played.length, 'song')}</span></summary>
        <div role="list">${played.map((item, k) => row(item, k, 'played')).join('')}</div>
      </details>` : ''}
  `;

  if (focusedIndex != null) {
    body.querySelector(`[data-index="${focusedIndex}"] .queue-item-main`)?.focus({ preventScroll: false });
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function playAt(idx) {
  const queue = store.get('queue') || [];
  const item = queue[idx];
  if (!item) return;
  window.dispatchEvent(new CustomEvent('vault:play', { detail: { item, queue, index: idx } }));
}

function clearUpcoming() {
  const queue = store.get('queue') || [];
  const index = store.get('queueIndex') ?? -1;
  const keep = index >= 0 ? queue.slice(0, index + 1) : [];
  const removed = queue.length - keep.length;
  if (!removed) return;
  const before = queue;
  store.set('queue', keep, true);
  if (!keep.length) store.set('queueIndex', -1, true);
  toast.undo(`Removed ${plural(removed, 'song')} from Next up`, () => {
    store.set('queue', before, true);
    store.set('queueIndex', index, true);
  }, { title: 'Queue cleared' });
}

/** Move one upcoming song from `from` to `to` (absolute queue indexes). */
function move(from, to) {
  const queue = store.get('queue') || [];
  const index = store.get('queueIndex') ?? -1;
  const min = index >= 0 ? index + 1 : 0;
  to = Math.max(min, Math.min(queue.length - 1, to));
  if (from === to || from < min || !queue[from]) return false;
  const next = [...queue];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  store.set('queue', next, true);
  return true;
}

function onBodyClick(event) {
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    store.removeFromQueue(Number(remove.dataset.remove));
    return;
  }
  if (event.target.closest('#queue-clear')) {
    clearUpcoming();
    return;
  }
  const play = event.target.closest('[data-play]');
  if (play && !play.closest('.queue-item-current')) playAt(Number(play.dataset.play));
}

function onBodyKeydown(event) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.ctrlKey || event.metaKey) return;
  // ↑/↓ walk the songs; Alt+↑/↓ moves an upcoming song.
  if (!event.altKey) {
    const buttons = [...panelEl.querySelectorAll('.queue-item-main')].filter((b) => b.offsetParent !== null);
    const at = buttons.indexOf(event.target.closest('.queue-item-main'));
    if (at < 0) return;
    const next = buttons[at + (event.key === 'ArrowUp' ? -1 : 1)];
    event.preventDefault();
    next?.focus();
    return;
  }
  const itemEl = event.target.closest('.queue-item-next');
  if (!itemEl) return;
  event.preventDefault();
  const from = Number(itemEl.dataset.index);
  const to = from + (event.key === 'ArrowUp' ? -1 : 1);
  if (move(from, to)) {
    panelEl.querySelector(`[data-index="${Math.max(0, to)}"] .queue-item-main`)?.focus();
  }
}

/**
 * Reorder by dragging the grip — pointer events, so it works with a mouse,
 * a pen and a finger alike (HTML drag-and-drop does nothing on touch).
 */
function onGripDown(event) {
  const grip = event.target.closest('[data-grip]');
  if (!grip || event.button > 0) return;
  const itemEl = grip.closest('.queue-item-next');
  const list = itemEl?.parentElement;
  if (!itemEl || !list) return;
  event.preventDefault();
  const from = Number(itemEl.dataset.index);
  const rows = [...list.querySelectorAll('.queue-item-next')];
  const rects = rows.map((r) => r.getBoundingClientRect());
  const startY = event.clientY;
  let target = from;
  itemEl.classList.add('dragging');
  list.classList.add('is-sorting');
  try { grip.setPointerCapture(event.pointerId); } catch { /* old browsers */ }

  const onMove = (e) => {
    const dy = e.clientY - startY;
    itemEl.style.transform = `translateY(${dy}px)`;
    const y = e.clientY;
    let slot = rows.length - 1;
    for (let k = 0; k < rects.length; k += 1) {
      if (y < rects[k].top + rects[k].height / 2) { slot = k; break; }
    }
    target = Number(rows[slot].dataset.index);
    rows.forEach((r, k) => r.classList.toggle('drop-before', k === slot && target < from && r !== itemEl));
    rows.forEach((r, k) => r.classList.toggle('drop-after', k === slot && target > from && r !== itemEl));
  };
  const onUp = () => {
    grip.removeEventListener('pointermove', onMove);
    grip.removeEventListener('pointerup', onUp);
    grip.removeEventListener('pointercancel', onUp);
    itemEl.style.transform = '';
    itemEl.classList.remove('dragging');
    list.classList.remove('is-sorting');
    rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
    if (!move(from, target)) renderQueuePanel();
  };
  grip.addEventListener('pointermove', onMove);
  grip.addEventListener('pointerup', onUp);
  grip.addEventListener('pointercancel', onUp);
}

// ---------------------------------------------------------------------------
// Open / close
// ---------------------------------------------------------------------------

function syncToggles(open) {
  document.querySelectorAll('[data-queue-toggle]').forEach((button) => {
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('is-active', open);
  });
}

export function isQueueOpen() {
  return Boolean(panelEl?.classList.contains('active'));
}

export function toggleQueue(show = null) {
  const panel = ensurePanel();
  const wasOpen = panel.classList.contains('active');
  const shouldShow = show === null ? !wasOpen : Boolean(show);
  if (shouldShow === wasOpen) {
    if (shouldShow) renderQueuePanel();
    return shouldShow;
  }
  panel.classList.toggle('active', shouldShow);
  panel.setAttribute('aria-hidden', String(!shouldShow));
  panel.inert = !shouldShow;
  document.body.classList.toggle('queue-open', shouldShow);
  syncToggles(shouldShow);
  if (shouldShow) {
    renderQueuePanel();
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.querySelector('#queue-title')?.focus({ preventScroll: true });
  } else if (panel.contains(document.activeElement) || document.activeElement === document.body) {
    const back = returnFocus && document.contains(returnFocus) ? returnFocus : null;
    back?.focus({ preventScroll: true });
    returnFocus = null;
  }
  return shouldShow;
}

/** Queue a song from anywhere (context menu "Play next" / "Add to queue"). */
function queueItem(item, next) {
  if (!isAudio(item)) {
    toast.info('Only songs, audiobooks and podcasts can go in the queue');
    return;
  }
  store.addToQueue(item, next);
  const what = `"${item.title || 'Untitled'}"`;
  const message = next ? `${what} plays next` : `${what} added to the queue`;
  if (isQueueOpen()) {
    toast.success(message);
    return;
  }
  toast.undo(message, () => toggleQueue(true), {
    title: 'Queue', label: 'Show queue', duration: 5000,
  });
}

let started = false;
export function initQueuePanel() {
  if (started) return { toggleQueue, renderQueuePanel };
  started = true;
  // Queue / player changes from anywhere keep the panel in sync (only drawn while open).
  const refresh = () => { if (isQueueOpen()) renderQueuePanel(); };
  ['queue', 'queueIndex', 'shuffle', 'repeat'].forEach((key) => store.subscribe(key, refresh));

  // Every queue button (player bar, Now Playing), now and later.
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-queue-toggle]');
    if (button) toggleQueue();
  });
  syncToggles(false);

  window.addEventListener('vault:queue', (event) => {
    const { item, next } = event.detail || {};
    if (item) queueItem(item, Boolean(next));
  });
  window.addEventListener('vault:queue-toggle', (event) => toggleQueue(event.detail?.show ?? null));
  window.addEventListener('vault:escape', () => {
    if (!isQueueOpen() || document.querySelector('.modal-backdrop.active')) return;
    toggleQueue(false);
  });
  window.addEventListener('vault:queue-refresh', refresh);
  return { toggleQueue, renderQueuePanel };
}
