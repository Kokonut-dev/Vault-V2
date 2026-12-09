/**
 * v3 client wiring — everything that has to run once for the whole app:
 * live events, queue panel, lyrics, context menus, multi-select, mobile
 * gestures, bottom navigation, ambient artwork colour, sleep/cast controls
 * and the SyncPlay follower.
 *
 * Kept out of the inline bootstrap in index.html so the shell stays readable;
 * index.html calls `initAppExtras()` after the players are initialised.
 */
import { activeMedia as activeMediaElement, activeTime, activeDuration } from './utils/activeMedia.js';
import { store } from './store.js';
import { api } from './api.js';
import { toast } from './components/toast.js';
import { initLiveEvents } from './events.js';
import { initQueuePanel, toggleQueue } from './components/queuePanel.js';
import { initLyrics } from './components/lyrics.js';
import { initContextMenu } from './components/contextMenu.js';
import { initQuickActions } from './components/quickActions.js';
import { applyArtworkAmbience, clearArtworkAmbience } from './utils/color.js';
import { wireCastButton, renderSleepMenu, wireSleepMenu, updateSleepIndicator, onItemFinished } from './components/playerExtras.js';
import { initListenTracker } from './components/listenTracker.js';
import { initVideoExtras } from './components/videoExtras.js';
import { initSyncPlayControl } from './components/syncplayControl.js';
import { initPlaybackPrefs } from './components/playbackPrefs.js';
import { initNowPlaying } from './utils/nowPlaying.js';
import { initLikes } from './utils/likes.js';
import { confirmDialog } from './components/confirmDialog.js';
import { icon } from './utils/icons.js';
import { router } from './router.js';
import { initScrollHints } from './utils/scrollHints.js';
import { formatTime } from './utils/format.js';
import { getSyncSession, setSyncSession, clearSyncSession } from './utils/syncplaySession.js';
import { initDelight } from './utils/delight.js';
import { initLiquidGlassSurfaces } from './utils/liquidGlassSurfaces.js';

// ---------------------------------------------------------------------------
// Multi-select (batch operations on cards)
// ---------------------------------------------------------------------------
const selection = {
  active: false,
  ids: new Set(),
};

function selectionBar() {
  let bar = document.getElementById('multi-select-bar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'multi-select-bar';
  bar.id = 'multi-select-bar';
  bar.hidden = true;
  bar.innerHTML = `
    <span id="selection-count" class="row-meta"></span>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="all">${icon('check', { size: 14 })}<span>Select all</span></button>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="watched">${icon('eye', { size: 14 })}<span>Watched</span></button>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="list">${icon('bookmark', { size: 14 })}<span>My list</span></button>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="playlist">${icon('plus', { size: 14 })}<span>Playlist</span></button>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="queue">${icon('list', { size: 14 })}<span>Queue</span></button>
    <button type="button" class="btn btn-ghost btn-sm danger" data-sel="delete">${icon('trash', { size: 14 })}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-sel="close" aria-label="Cancel selection">${icon('x', { size: 14 })}</button>
  `;
  document.body.appendChild(bar);

  bar.querySelector('[data-sel="close"]').addEventListener('click', () => setSelectionMode(false));
  bar.querySelector('[data-sel="all"]').addEventListener('click', () => selectAll());
  bar.querySelector('[data-sel="watched"]').addEventListener('click', async () => {
    const items = selectedItems();
    for (const item of items) {
      try { await api.setWatched(item.id, true); } catch { /* best effort */ }
    }
    toast.success(`Marked ${items.length} item${items.length === 1 ? '' : 's'} watched`);
    setSelectionMode(false);
    window.dispatchEvent(new CustomEvent('vault:library-refresh'));
  });
  bar.querySelector('[data-sel="list"]').addEventListener('click', async () => {
    const items = selectedItems();
    for (const item of items) {
      try { await api.addToWatchlist(item.id); } catch { /* best effort */ }
    }
    toast.success(`Added ${items.length} to your list`);
    setSelectionMode(false);
  });
  bar.querySelector('[data-sel="playlist"]').addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:add-to-playlist', { detail: { items: selectedItems() } }));
  });
  bar.querySelector('[data-sel="queue"]').addEventListener('click', () => {
    // The queue plays audio; films and videos in the selection are skipped.
    const items = selectedItems();
    const audio = items.filter(item => item.type === 'music' || item.type === 'audiobook' || item.type === 'podcast');
    audio.forEach(item => store.addToQueue(item));
    const skipped = items.length - audio.length;
    if (!audio.length) {
      toast.info('Only songs, audiobooks and podcasts can go in the queue');
    } else {
      toast.undo(`Queued ${audio.length} item${audio.length === 1 ? '' : 's'}${skipped ? ` (${skipped} video${skipped === 1 ? '' : 's'} skipped)` : ''}`,
        () => toggleQueue(true), { title: 'Queue', label: 'Show queue', duration: 5000 });
    }
    setSelectionMode(false);
  });
  bar.querySelector('[data-sel="delete"]').addEventListener('click', async () => {
    const items = selectedItems();
    const { confirmed: ok } = await confirmDialog({
      title: `Delete ${items.length} item${items.length === 1 ? '' : 's'}?`,
      message: 'Files move to the trash and can be restored for the retention window.',
      confirmLabel: 'Move to trash',
      danger: true,
    });
    if (!ok) return;
    let moved = 0;
    for (const item of items) {
      try {
        const result = await api.deleteItem(item.id, true);
        if (result?.trashId) moved += 1;
      } catch { /* keep going */ }
    }
    store.set('library', store.get('library').filter(i => !selection.ids.has(i.id)));
    toast.success(`${moved} moved to trash — restore them from Settings → Trash`);
    setSelectionMode(false);
    window.dispatchEvent(new CustomEvent('vault:library-refresh'));
  });
  return bar;
}

function currentItems() {
  const view = document.getElementById('view-container');
  const ids = [...view.querySelectorAll('[data-context-menu-for], [data-item-id]')]
    .map(node => node.dataset.contextMenuFor || node.dataset.itemId);
  const library = store.get('library') || [];
  const unique = [...new Set(ids)];
  return unique.map(id => library.find(i => i.id === id)).filter(Boolean);
}

function selectedItems() {
  return currentItems().filter(item => selection.ids.has(item.id));
}

function selectAll() {
  const items = currentItems();
  const allSelected = items.every(item => selection.ids.has(item.id));
  selection.ids = new Set(allSelected ? [] : items.map(i => i.id));
  paintSelection();
}

function paintSelection() {
  const bar = selectionBar();
  bar.querySelector('#selection-count').textContent = `${selection.ids.size} selected`;
  document.querySelectorAll('[data-context-menu-for], [data-item-id]').forEach(node => {
    const id = node.dataset.contextMenuFor || node.dataset.itemId;
    const selected = selection.ids.has(id);
    node.classList.toggle('selected', selected);
    node.classList.toggle('selectable', selection.active);
    if (selection.active && !node.querySelector('.selection-check')) {
      const check = document.createElement('span');
      check.className = 'selection-check';
      check.innerHTML = icon('check', { size: 13 });
      if (getComputedStyle(node).position === 'static') node.style.position = 'relative';
      node.appendChild(check);
    }
    const check = node.querySelector('.selection-check');
    if (check) check.style.display = selected || selection.active ? 'grid' : 'none';
  });
}

export function setSelectionMode(active) {
  selection.active = active;
  if (!active) selection.ids = new Set();
  selectionBar().hidden = !active;
  document.body.classList.toggle('selection-mode', active);
  paintSelection();
}

export function initMultiSelect() {
  selectionBar();
  document.addEventListener('click', (event) => {
    if (!selection.active) return;
    const selectable = event.target.closest('[data-context-menu-for], [data-item-id]');
    if (!selectable) return;
    const id = selectable.dataset.contextMenuFor || selectable.dataset.itemId;
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    if (selection.ids.has(id)) selection.ids.delete(id);
    else selection.ids.add(id);
    paintSelection();
  }, true);
  return { setSelectionMode };
}

// ---------------------------------------------------------------------------
// Mobile gestures (player): swipe to seek / volume, double-tap to skip
// ---------------------------------------------------------------------------
function initGestures() {
  const container = document.getElementById('video-container');
  if (!container) return;

  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let startVolume = 1;
  let mode = null;
  let lastTap = 0;
  let lastTapX = 0;

  const hint = document.createElement('div');
  hint.className = 'gesture-toast';
  document.body.appendChild(hint);
  let hintTimer = null;
  const showHint = (text) => {
    hint.textContent = text;
    hint.classList.add('active');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.classList.remove('active'), 700);
  };

  const video = () => document.getElementById('video-element');

  container.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    startTime = Date.now();
    startVolume = video()?.volume ?? 1;
    mode = null;

    const now = Date.now();
    if (now - lastTap < 300 && Math.abs(touch.clientX - lastTapX) < 40) {
      const rect = container.getBoundingClientRect();
      const left = touch.clientX - rect.left < rect.width / 2;
      const el = video();
      if (el) {
        el.currentTime = Math.max(0, el.currentTime + (left ? -10 : 10));
        showHint(left ? '−10s' : '+10s');
      }
      event.preventDefault();
    }
    lastTap = now;
    lastTapX = touch.clientX;
  }, { passive: true });

  container.addEventListener('touchmove', (event) => {
    const touch = event.touches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    if (!mode && Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.2) mode = 'seek';
    if (mode === 'seek') {
      event.preventDefault();
      showHint(`${dx > 0 ? '→' : '←'} ${Math.round(dx / 6)}s`);
    }
  }, { passive: false });

  container.addEventListener('touchend', (event) => {
    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const elapsed = (Date.now() - startTime) / 1000;
    if (mode === 'seek' && Math.abs(dx) > 24 && elapsed < 1.2) {
      const el = video();
      if (el) {
        const delta = dx / 6;
        el.currentTime = Math.max(0, el.currentTime + delta);
        toast.info(`${delta > 0 ? 'Skipped forward' : 'Skipped back'} ${Math.abs(Math.round(delta))}s`);
      }
    }
    mode = null;
  });
}

// ---------------------------------------------------------------------------
// Bottom navigation (mobile)
// ---------------------------------------------------------------------------
function initBottomNav() {
  if (document.getElementById('bottom-nav')) return;
  const nav = document.createElement('nav');
  nav.className = 'bottom-nav';
  nav.id = 'bottom-nav';
  nav.setAttribute('aria-label', 'Primary');
  // [path, icon, label, other routes that belong to the tab]
  const links = [
    ['/', 'home', 'Home', ['/home', '/continue']],
    ['/movies', 'film', 'Movies', ['/movie/', '/watch/']],
    ['/music', 'music', 'Music', ['/album/', '/artist', '/playlists']],
    ['/shows', 'tv', 'Shows', ['/show/']],
    ['/settings', 'settings', 'More', []],
  ];
  // Real router links: the old "#/movies" hrefs flipped the app into hash
  // routing (…/movies#/movies) and the active tab was read from
  // location.hash, so "Home" stayed highlighted on every page.
  nav.innerHTML = links.map(([href, iconName, label]) => `<a href="${router.hrefFor(href)}" data-path="${href}">${icon(iconName, { size: 20 })}<span>${label}</span></a>`).join('');
  document.body.appendChild(nav);
  nav.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-path]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.navigate(link.dataset.path);
  });

  const paint = () => {
    const path = router.getCurrentPath();
    nav.querySelectorAll('a').forEach((a) => {
      const [base, , , related] = links.find(l => l[0] === a.dataset.path);
      const active = base === '/'
        ? path === '/' || related.some(r => path === r || path.startsWith(`${r}/`))
        : path === base || path.startsWith(`${base}/`) || related.some(r => path.startsWith(r));
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  };
  window.addEventListener('vault:route-changed', paint);
  window.addEventListener('popstate', paint);
  window.addEventListener('hashchange', paint);
  paint();
}

// ---------------------------------------------------------------------------
// Ambient artwork colour
// ---------------------------------------------------------------------------
function initAmbient() {
  let ambient = document.getElementById('ambient');
  if (!ambient) {
    ambient = document.createElement('div');
    ambient.id = 'ambient';
    ambient.setAttribute('aria-hidden', 'true');
    document.body.prepend(ambient);
  }

  window.addEventListener('vault:open-detail', async (event) => {
    const item = event.detail?.item;
    const url = item?.poster || item?.cover || item?.thumbnail;
    if (url) await applyArtworkAmbience(url, { element: ambient });
  });
  window.addEventListener('vault:track-changed', async (event) => {
    const item = event.detail?.item;
    const url = item?.cover || item?.poster || item?.thumbnail;
    if (url) await applyArtworkAmbience(url, { element: ambient, alpha: 0.22, accent: true });
  });
  window.addEventListener('vault:close-detail', () => clearArtworkAmbience());
}

// ---------------------------------------------------------------------------
// SyncPlay — the host publishes play/pause/seek, guests follow
// ---------------------------------------------------------------------------
// (Before: nothing ever published the host's playback, guests read `paused`
// from events that carry `playing`, a position of 0 was ignored, and the
// member credentials were read from the wrong place, so rooms never synced.)
const SYNC_TICK_MS = 5000;
const syncplay = { itemId: null, timer: null, opening: null };

const syncMedia = () => activeMediaElement();

/** Seek/nudge/play/pause the local player to match the room. */
async function followRoom({ itemId, playing, position }) {
  if (itemId && itemId !== syncplay.itemId) {
    if (syncplay.opening === itemId) return;
    syncplay.opening = itemId;
    try {
      const item = await api.getItem(itemId);
      syncplay.itemId = itemId;
      window.dispatchEvent(new CustomEvent('vault:open-video', { detail: { item: item?.item || item } }));
      toast.info('Following the host');
    } catch { /* not visible to this profile */ } finally {
      syncplay.opening = null;
    }
    return;
  }
  const media = syncMedia();
  if (!media || media.readyState < 1) return;
  const target = Number(position);
  if (Number.isFinite(target)) {
    const drift = media.currentTime - target;
    if (Math.abs(drift) > 2.5) {
      media.currentTime = Math.max(0, target);
    } else if (Math.abs(drift) > 0.75) {
      media.playbackRate = drift > 0 ? 0.96 : 1.04;
      setTimeout(() => { media.playbackRate = 1; }, 1500);
    }
  }
  if (playing === false && !media.paused) media.pause();
  if (playing === true && media.paused) media.play().catch(() => {});
}

function publishHostState() {
  const s = getSyncSession();
  const media = syncMedia();
  if (!s?.host || !media) return;
  api.syncPlayState(s.roomId, s.token, { playing: !media.paused, position: media.currentTime }).catch(handleSyncError);
}

function handleSyncError(err) {
  // The room closed or this member was dropped: stop syncing.
  if (err?.status === 404 || err?.code === 'NOT_A_MEMBER') clearSyncSession();
}

async function syncTick() {
  const s = getSyncSession();
  if (!s) return;
  const media = syncMedia();
  if (s.host) {
    if (media) publishHostState();
    else api.getRoom(s.roomId, s.token).catch(handleSyncError); // stay "seen"
    return;
  }
  try {
    const reply = await api.syncPlayState(s.roomId, s.token, { position: media ? media.currentTime : 0 });
    if (reply.role === 'host') {
      // The host left and this device took over.
      setSyncSession({ ...s, host: true });
      toast.info('You are now the host of the watch party');
      return;
    }
    if (media || reply.itemId) followRoom({ itemId: reply.itemId, playing: reply.playing, position: reply.action === 'ok' ? undefined : reply.expected });
  } catch (err) {
    handleSyncError(err);
  }
}

function onHostMediaEvent(event) {
  const s = getSyncSession();
  if (!s?.host || event.target !== syncMedia()) return;
  publishHostState();
}

export function initSyncPlayFollower() {
  // Host commands arrive over SSE (only to this room's devices).
  window.addEventListener('vault:syncplay-state', (event) => {
    const s = getSyncSession();
    const data = event.detail;
    if (!s || s.host || !data || data.roomId !== s.roomId) return;
    followRoom(data);
  });

  // Media events don't bubble, but they can be caught on the way down.
  for (const type of ['play', 'pause', 'seeked']) document.addEventListener(type, onHostMediaEvent, true);

  // The item being played: the host tells the room when it changes.
  const onItem = (event) => {
    const item = event.detail?.item;
    if (!item?.id || item.id === syncplay.itemId || item.external || item.live) return;
    syncplay.itemId = item.id;
    const s = getSyncSession();
    // Then the real position straight away (setItem starts the room at 0).
    if (s?.host) api.syncPlayItem(s.roomId, s.token, item.id).then(publishHostState, handleSyncError);
  };
  window.addEventListener('vault:timeupdate', onItem);
  window.addEventListener('vault:track-changed', onItem);

  const start = () => {
    clearInterval(syncplay.timer);
    const s = getSyncSession();
    syncplay.timer = s ? setInterval(syncTick, SYNC_TICK_MS) : null;
    // A host who just started/joined from the player publishes straight away
    // instead of on the next tick, so guests don't wait 5 s at 0:00.
    if (s?.host) publishHostState();
  };
  window.addEventListener('vault:syncplay-session', start);
  start();
}

// ---------------------------------------------------------------------------
// Offline downloads (PWA) — cache a few items for the commute
// ---------------------------------------------------------------------------
/** Cache key of a saved stream: its absolute address without the query string. */
function offlineStreamKey(id) {
  return new URL(`${api.baseUrl || ''}/api/media/stream/${id}`, window.location.href).href;
}

export async function downloadItemForOffline(item) {
  if (!('caches' in window)) {
    toast.info('Offline downloads need a service-worker capable browser');
    return false;
  }
  const cache = await caches.open('vault-offline');
  toast.info(`Downloading "${item.title}"…`, 'Offline');
  try {
    // Fetched with the short-lived media link, but stored under the plain
    // stream address: the token rotates, and the service worker looks saved
    // streams up by path (and no token sits in the cache).
    const response = await fetch(api.getStreamUrl(item.id));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await cache.put(offlineStreamKey(item.id), response);
    const meta = (await cache.match('/vault-offline-index').then(r => r?.json())) || { items: [] };
    meta.items = [...meta.items.filter(entry => entry.id !== item.id), {
      id: item.id, title: item.title, duration: item.duration, size: item.size, addedAt: Date.now(),
    }];
    await cache.put('/vault-offline-index', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
    toast.success(`"${item.title}" is available offline`);
    window.dispatchEvent(new CustomEvent('vault:offline-changed'));
    return true;
  } catch (err) {
    toast.error(`Download failed: ${err.message}`);
    return false;
  }
}

export async function listOfflineItems() {
  if (!('caches' in window)) return [];
  try {
    const cache = await caches.open('vault-offline');
    const response = await cache.match('/vault-offline-index');
    return response ? (await response.json()).items || [] : [];
  } catch {
    return [];
  }
}

export async function removeOfflineItem(id) {
  const cache = await caches.open('vault-offline');
  const meta = (await cache.match('/vault-offline-index').then(r => r?.json())) || { items: [] };
  const entry = meta.items.find(i => i.id === id);
  meta.items = meta.items.filter(i => i.id !== id);
  await cache.put('/vault-offline-index', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  // Delete every cached stream URL that belongs to this item.
  for (const request of await cache.keys()) {
    if (request.url.includes(encodeURIComponent(entry?.id || id)) || (entry && request.url.includes(entry.id))) {
      await cache.delete(request);
    }
  }
  window.dispatchEvent(new CustomEvent('vault:offline-changed'));
}

// ---------------------------------------------------------------------------
// Player extras: sleep menu, cast, bookmarks-in-context-menu
// ---------------------------------------------------------------------------
function initPlayerExtras() {
  window.addEventListener('vault:item-finished', onItemFinished);
  window.addEventListener('vault:sleep-changed', updateSleepIndicator);
  setInterval(updateSleepIndicator, 30000);

  const castButton = document.getElementById('cast-button');
  wireCastButton(castButton);

  document.querySelectorAll('[data-player-menu]').forEach(menu => {
    if (menu.querySelector('.player-menu-section')) return;
    menu.insertAdjacentHTML('beforeend', renderSleepMenu());
    wireSleepMenu(menu);
  });

}

// ---------------------------------------------------------------------------
// Keyboard grid navigation (arrow keys move a focus ring through cards)
// ---------------------------------------------------------------------------
function initGridKeyboardNav() {
  document.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    // Only the page's own cards, or nothing focused yet: arrows in the
    // sidebar, the queue panel, Now Playing or a menu stay theirs.
    const inView = target instanceof Element && target.closest('#view-container');
    if (!inView && target !== document.body && target !== document.documentElement) return;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) return;
    if (document.querySelector('.modal-backdrop.active')) return;

    const cards = [...document.querySelectorAll('#view-container [data-context-menu-for], #view-container [data-item-id], #view-container .media-card')];
    if (!cards.length) return;
    const current = cards.findIndex(card => card === target || card.contains(target));

    let step = 0;
    if (event.key === 'ArrowRight') step = 1;
    else if (event.key === 'ArrowLeft') step = -1;
    else {
      // Vertical movement jumps by the number of cards in the first row.
      const firstTop = cards[0].getBoundingClientRect().top;
      const perRow = Math.max(1, cards.filter(card => Math.abs(card.getBoundingClientRect().top - firstTop) < 4).length);
      step = (event.key === 'ArrowDown' ? 1 : -1) * perRow;
    }

    if (current < 0) {
      event.preventDefault();
      cards[0].focus();
      return;
    }
    const next = cards[current + step];
    if (next) {
      event.preventDefault();
      next.focus();
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function initAppExtras() {
  initLiveEvents();
  initQueuePanel();
  initLyrics();
  initContextMenu();
  initQuickActions();
  initMultiSelect();
  initGestures();
  initBottomNav();
  initLiquidGlassSurfaces(); // top bar, tab bar, menus, toasts, dialogs
  initScrollHints();
  initAmbient();
  initSyncPlayFollower();
  initSyncPlayControl();
  initPlayerExtras();
  initVideoExtras();
  initListenTracker();
  initPlaybackPrefs();
  initGridKeyboardNav();
  initNowPlaying();
  initLikes();
  initDelight();

  window.vaultExtras = {
    downloadItemForOffline,
    listOfflineItems,
    removeOfflineItem,
    setSelectionMode,
    formatTime,
  };

  // Bookmark/time helpers the audio + video players read (used by the sleep
  // timer, bookmark capture and the lyrics window). Previously referenced as
  // `window.vaultPlayback` but never defined, so seeks silently did nothing.
  window.vaultPlayback = window.vaultPlayback || {
    currentTime: () => activeTime(),
    duration: () => activeDuration(),
    paused() {
      const media = activeMediaElement();
      return media ? media.paused : true;
    },
    seek(time) {
      window.dispatchEvent(new CustomEvent('vault:seek', { detail: { time } }));
    },
  };

  return window.vaultExtras;
}
