/**
 * Lyrics in Now Playing (Spotify/Apple Music pattern).
 *
 * The Lyrics button in the Now Playing header shows or hides the panel (the
 * choice is remembered). Lyrics come from the server: a `Song.lrc` or
 * `Song.txt` next to the audio file, or the lyrics in the file's tags.
 * Synced lyrics highlight the current line, a click seeks there, and an
 * offset nudge fixes files whose timings drift.
 *
 * Songs without lyrics (or with wrong ones) can look them up on LRCLIB:
 * "Find lyrics online" lists matches, and the one you pick is saved as
 * Song.lrc / Song.txt next to the song (server: services/lyricsOnline.js).
 *
 * Lyrics text comes from files, tags and the internet, so it is always
 * escaped.
 *
 * Motion follows the Motion setting (html[data-motion], see
 * utils/pageTransition.js): "full" gets the panel sliding open, lines
 * rising in, the current line growing and the ones sung fading back;
 * "reduced" keeps only short fades; "off" has none. Styles: css/v3.css
 * "Lyrics motion".
 */
import { api } from '../api.js';
import { store } from '../store.js';
import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/format.js';
import { activeTime } from '../utils/activeMedia.js';
import { toast } from './toast.js';

const OFFSET_KEY = 'vault_lyrics_offset';
const OPEN_KEY = 'vault_lyrics_open';

let container = null;
let toggleButton = null;
let lines = [];
let synced = false;
let plain = '';
let offset = Number(localStorage.getItem(OFFSET_KEY) || 0);
let activeIndex = -1;
let currentItemId = null;
let loadedItemId = null;
let searchState = null; // Find lyrics online: { item, title, artist, loading, data, error }

// ---------------------------------------------------------------------------
// Motion
// ---------------------------------------------------------------------------
const STAGGER_CAP = 12;

/** 'full' | 'reduced' | 'off' — read from the attribute pageTransition keeps current. */
function motionLevel() {
  const attr = document.documentElement?.dataset?.motion;
  if (attr === 'full' || attr === 'reduced' || attr === 'off') return attr;
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full'; } catch { return 'full'; }
}

function animate(el, frames, options) {
  if (!el || typeof el.animate !== 'function') return null;
  try { return el.animate(frames, options); } catch { return null; }
}

/**
 * Stagger children of `list` outwards from `anchor` (the current line, so
 * the lines you see rise in first, wherever the song is). Capped, like
 * every stagger in the app.
 */
function staggerFrom(list, anchor = 0) {
  if (!list) return;
  [...list.children].forEach((child, i) => {
    child.style.setProperty('--i', String(Math.min(Math.abs(i - anchor), STAGGER_CAP)));
  });
}

/** After new lyrics render: jump to the current line, then rise in around it. */
function settleLines() {
  if (!synced || !container) return;
  activeIndex = -1;
  setLyricTime(activeTime(), { instant: true });
  staggerFrom(container.querySelector('.lyrics-lines'), Math.max(0, activeIndex));
}

/**
 * FLIP: on wide screens the title and controls sit centred, so opening or
 * closing the panel moves them. Glide them from where they were instead of
 * jumping.
 */
function glideFrom(el, before) {
  if (!el || before === null || motionLevel() !== 'full') return;
  const dy = before - el.getBoundingClientRect().top;
  if (Math.abs(dy) < 1) return;
  animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], { duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
}

let closing = null; // the running close animation

function formatOffset(value) {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}s`;
}

function isOpen() {
  return !!container && !container.hidden && !closing;
}

const findOnlineButton = (label, cls = 'btn btn-ghost btn-sm') => `<button type="button" class="${cls}" data-lyrics-online>${icon('search', { size: 13 })}${label}</button>`;

function wireFindOnline() {
  container.querySelectorAll('[data-lyrics-online]').forEach(button => {
    button.addEventListener('click', () => openSearch());
  });
}

function render({ animate: enter = true } = {}) {
  if (!container) return;
  searchState = null;
  const enterClass = enter ? ' lyrics-animate' : '';

  if (!lines.length && !plain) {
    container.innerHTML = `<div class="lyrics-empty lyrics-enter${enterClass}">${icon('lyrics', { size: 26 })}
      <div class="empty-state-title">No lyrics for this track</div>
      <div class="empty-state-text">Find them online, or put a <code>.lrc</code> (synced) or <code>.txt</code> file with the same name next to the audio file.</div>
      ${findOnlineButton('Find lyrics online', 'btn btn-secondary btn-sm')}
    </div>`;
    wireFindOnline();
    return;
  }

  if (!synced) {
    container.innerHTML = `
      <div class="lyrics-toolbar lyrics-enter${enterClass}">${findOnlineButton('Wrong lyrics?')}</div>
      <div class="lyrics-plain${enterClass}">${plain.split('\n').map(l => (l.trim() ? `<p>${escapeHtml(l)}</p>` : '<p class="lyrics-gap" aria-hidden="true"></p>')).join('')}</div>`;
    if (enter) staggerFrom(container.querySelector('.lyrics-plain'));
    wireFindOnline();
    return;
  }

  container.innerHTML = `
    <div class="lyrics-toolbar${enter ? ' lyrics-enter lyrics-animate' : ''}">
      ${findOnlineButton('Wrong lyrics?')}
      <span class="lyrics-toolbar-gap"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-offset="-0.5" aria-label="Lyrics 0.5 seconds earlier">${icon('minus', { size: 13 })}0.5s</button>
      <span class="lyrics-offset" title="Lyrics timing offset">${formatOffset(offset)}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-offset="0.5" aria-label="Lyrics 0.5 seconds later">+0.5s</button>
    </div>
    <div class="lyrics-lines${enterClass}" role="list">
      ${lines.map((line, index) => `<button type="button" role="listitem" class="lyrics-line" data-index="${index}" data-time="${Number(line.time) || 0}">${escapeHtml(line.text)}</button>`).join('')}
    </div>
  `;
  wireFindOnline();

  container.querySelectorAll('[data-offset]').forEach(button => {
    button.addEventListener('click', () => {
      offset = Math.round((offset + Number(button.dataset.offset)) * 10) / 10;
      localStorage.setItem(OFFSET_KEY, String(offset));
      const keep = activeIndex;
      const scroll = container.scrollTop;
      render({ animate: false });
      container.scrollTop = scroll;
      if (keep >= 0) highlight(keep, { instant: true });
      if (motionLevel() === 'full') {
        animate(container.querySelector('.lyrics-offset'), [
          { transform: 'scale(1)' }, { transform: 'scale(1.3)', offset: 0.35 }, { transform: 'scale(1)' },
        ], { duration: 320, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
      }
      container.querySelector(`[data-offset="${button.dataset.offset}"]`)?.focus();
    });
  });

  container.querySelectorAll('.lyrics-line').forEach(node => {
    node.addEventListener('click', () => {
      const time = Number(node.dataset.time) - offset;
      window.dispatchEvent(new CustomEvent('vault:seek', { detail: { time: Math.max(0, time) } }));
    });
  });
}

function highlight(index, { instant = false } = {}) {
  if (!container || !synced || searchState) return;
  const nodes = container.querySelectorAll('.lyrics-line');
  nodes.forEach((node, i) => {
    node.classList.toggle('active', i === index);
    // Sung lines step back, so the eye stays on what's coming.
    node.classList.toggle('is-past', i < index);
    if (i === index) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
  });
  const node = nodes[index];
  if (node && isOpen() && container.scrollHeight > container.clientHeight) {
    // Use viewport geometry, not offsetTop: the lyric's offset parent is not
    // guaranteed to be the panel (and subtracting unrelated offsets clamps
    // the target to zero, snapping the panel back to the top on each line).
    // Include the current scroll position to convert the relative rect into
    // the panel's scroll coordinate; scrollIntoView would move Now Playing.
    const panel = container.getBoundingClientRect();
    const line = node.getBoundingClientRect();
    const top = container.scrollTop + line.top - panel.top - container.clientHeight / 2 + line.height / 2;
    const max = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTo({ top: Math.max(0, Math.min(max, top)), behavior: instant || motionLevel() !== 'full' ? 'auto' : 'smooth' });
  }
}

// ---------------------------------------------------------------------------
// Find lyrics online (LRCLIB)
// ---------------------------------------------------------------------------

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function candidateRow(c) {
  const kind = c.instrumental || (!c.synced && !c.plain)
    ? '<span class="lyrics-badge">Instrumental</span>'
    : c.synced ? '<span class="lyrics-badge is-synced">Synced</span>' : '<span class="lyrics-badge">Plain</span>';
  const off = c.durationOff !== null && c.durationOff > 3 ? ` <span class="lyrics-off" title="Length differs from your file">(${c.durationOff}s off)</span>` : '';
  const meta = [c.artist, c.album, c.duration ? formatDuration(c.duration) : ''].filter(Boolean).map(escapeHtml).join(' · ');
  const usable = !c.instrumental && (c.synced || c.plain);
  return `
    <li class="lyrics-result">
      <div class="lyrics-result-main">
        <div class="lyrics-result-title">${escapeHtml(c.title)} ${kind}${c.best ? ' <span class="lyrics-badge is-best">Best match</span>' : ''}</div>
        <div class="lyrics-result-meta">${meta}${off}</div>
        ${c.preview ? `<div class="lyrics-result-preview">${escapeHtml(c.preview)}</div>` : ''}
      </div>
      ${usable ? `<button type="button" class="btn btn-secondary btn-sm" data-lyrics-use="${Number(c.id)}" aria-label="Use lyrics: ${escapeHtml(c.title)} by ${escapeHtml(c.artist)}">Use</button>` : ''}
    </li>`;
}

function renderSearch() {
  if (!container || !searchState) return;
  const { title, artist, loading, data, error } = searchState;
  const hasLyrics = lines.length > 0 || !!plain;
  let body = '';
  if (loading) {
    body = '<div class="lyrics-loading" role="status" aria-label="Searching"><span class="loading-dots"><span></span><span></span><span></span></span></div>';
  } else if (error) {
    body = `<div class="lyrics-notice is-error" role="alert">${escapeHtml(error)}</div>`;
  } else if (data && data.enabled === false) {
    body = data.canEnable
      ? `<div class="lyrics-notice"><p>Online lyrics are switched off. Vault can look songs up on <strong>lrclib.net</strong>, a free lyrics database. Only the song’s title, artist, album and length are sent.</p>
          <button type="button" class="btn btn-primary btn-sm" data-lyrics-enable>Turn on LRCLIB</button></div>`
      : '<div class="lyrics-notice"><p>Online lyrics are switched off on this server. Ask the server owner to turn on LRCLIB under Server → Metadata agents.</p></div>';
  } else if (data) {
    body = data.candidates?.length
      ? `<ul class="lyrics-results lyrics-animate">${data.candidates.map(candidateRow).join('')}</ul>`
      : `<div class="lyrics-notice">No lyrics found on LRCLIB.${artist ? ' Check the spelling, or try without the artist.' : ' Adding the artist usually helps.'}</div>`;
  }

  // The search slides in once; after that only its results change.
  const first = !searchState.shown;
  searchState.shown = true;
  container.innerHTML = `
    <div class="lyrics-search${first ? ' lyrics-enter lyrics-animate' : ''}">
      <div class="lyrics-search-head">
        <span class="lyrics-search-title">Find lyrics online</span>
        <button type="button" class="btn btn-ghost btn-sm" data-lyrics-back>${hasLyrics ? 'Back to lyrics' : 'Cancel'}</button>
      </div>
      <form class="lyrics-search-form" data-lyrics-form>
        <input class="form-input" name="title" value="${escapeHtml(title)}" placeholder="Song title" aria-label="Song title" autocomplete="off">
        <input class="form-input" name="artist" value="${escapeHtml(artist)}" placeholder="Artist" aria-label="Artist" autocomplete="off">
        <button type="submit" class="btn btn-secondary btn-sm">Search</button>
      </form>
      <div class="lyrics-search-body lyrics-swap" aria-live="polite">${body}</div>
      <p class="lyrics-search-foot">Lyrics from <a href="https://lrclib.net" target="_blank" rel="noopener noreferrer">LRCLIB</a>. ${hasLyrics ? 'The one you pick replaces the current lyrics file (the old one is kept as .bak).' : 'The one you pick is saved as a .lrc or .txt file next to the song.'}</p>
    </div>`;

  staggerFrom(container.querySelector('.lyrics-results'));
  if (first) container.scrollTop = 0;

  container.querySelector('[data-lyrics-back]')?.addEventListener('click', () => {
    searchState = null;
    render();
    settleLines();
  });
  container.querySelector('[data-lyrics-form]')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    searchState.title = form.elements.title.value.trim();
    searchState.artist = form.elements.artist.value.trim();
    runSearch(true);
  });
  container.querySelector('[data-lyrics-enable]')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    try {
      await api.setAgent('lrclib', { enabled: true });
      toast.success('LRCLIB turned on');
      runSearch(false);
    } catch (err) {
      event.currentTarget.disabled = false;
      toast.error(err.message);
    }
  });
  container.querySelectorAll('[data-lyrics-use]').forEach(button => {
    button.addEventListener('click', () => useCandidate(Number(button.dataset.lyricsUse), button));
  });
}

async function runSearch(withFields) {
  const state = searchState;
  if (!state) return;
  state.loading = true;
  state.error = null;
  renderSearch();
  try {
    const params = withFields ? { title: state.title, artist: state.artist } : {};
    const data = await api.findLyricsOnline(state.item.id, params);
    if (searchState !== state) return;
    state.data = data;
    // First search: show what the server searched for (cleaned-up tags).
    if (!withFields && data.tags) {
      state.title = data.tags.title || state.title;
      state.artist = data.tags.artist || state.artist;
    }
  } catch (err) {
    if (searchState !== state) return;
    state.error = err.message || 'The search failed';
  }
  state.loading = false;
  renderSearch();
}

function openSearch() {
  const item = store.get('currentTrack');
  if (!item || !container) return;
  // Untagged songs: "03 Lucky" → "Lucky"; "Unknown Artist" isn't an artist.
  const title = String(item.title || '').replace(/^\s*(?:0\d{1,2}\s*[-._)]?|\d{1,3}\s*[-._)])\s+(?=\S)/, '');
  const artist = /^unknown( artist)?$/i.test(String(item.artist || '').trim()) ? '' : String(item.artist || '');
  searchState = { item, title, artist, loading: false, data: null, error: null };
  runSearch(false);
}

async function useCandidate(lrclibId, button) {
  const state = searchState;
  if (!state) return;
  const replace = lines.length > 0 || !!plain;
  container.querySelectorAll('[data-lyrics-use]').forEach(b => { b.disabled = true; });
  button.textContent = 'Saving…';
  try {
    const data = await api.saveLyricsOnline(state.item.id, lrclibId, replace);
    if (searchState !== state) return;
    loadedItemId = state.item.id;
    lines = data.lines || [];
    synced = !!data.synced && lines.length > 0;
    plain = synced ? '' : (data.lyrics || lines.map(l => l.text).join('\n'));
    render();
    settleLines();
    toast.success(data.location === 'vault'
      ? 'Lyrics saved in Vault (the music folder is read-only)'
      : `${synced ? 'Synced lyrics' : 'Lyrics'} saved next to the song`);
  } catch (err) {
    if (searchState !== state) return;
    container.querySelectorAll('[data-lyrics-use]').forEach(b => { b.disabled = false; });
    button.textContent = 'Use';
    toast.error(err.message || 'Saving the lyrics failed');
  }
}

export function setLyricTime(currentTime, { instant = false } = {}) {
  if (!synced || !lines.length) return;
  const time = currentTime + offset;
  let index = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= time) index = i;
    else break;
  }
  if (index !== activeIndex) {
    activeIndex = index;
    highlight(index, { instant });
  }
}

export async function loadLyrics(item, target = container) {
  container = target || container;
  if (!container || !item) return;
  currentItemId = item.id;
  loadedItemId = item.id;
  searchState = null;
  lines = [];
  synced = false;
  plain = '';
  activeIndex = -1;
  container.innerHTML = '<div class="lyrics-loading lyrics-loading-delayed" role="status" aria-label="Loading lyrics"><span class="loading-dots"><span></span><span></span><span></span></span></div>';

  try {
    const data = await api.getLyrics(item.id);
    if (currentItemId !== item.id) return; // switched tracks mid-flight
    if (data?.lines?.length) {
      lines = data.lines;
      synced = !!data.synced;
      if (!synced) plain = lines.map(l => l.text).join('\n');
    } else if (data?.lyrics) {
      plain = String(data.lyrics);
    }
  } catch {
    if (currentItemId !== item.id) return;
    loadedItemId = null; // try again next time the panel opens
  }
  render();
  settleLines();
}

/** Show or hide the panel; loads the playing song's lyrics when shown. */
export function setLyricsOpen(open, { remember = true } = {}) {
  if (!container) return;
  const motion = motionLevel();
  const info = container.closest('.now-playing-info');
  const nowPlaying = document.getElementById('now-playing');
  const visible = nowPlaying?.classList.contains('active');
  toggleButton?.setAttribute('aria-pressed', String(open));
  toggleButton?.classList.toggle('is-on', open);
  nowPlaying?.classList.toggle('lyrics-open', open);
  if (remember) localStorage.setItem(OPEN_KEY, open ? '1' : '0');

  if (!open) {
    if (container.hidden || closing) return;
    const finish = () => {
      closing = null;
      const before = info ? info.getBoundingClientRect().top : null;
      container.hidden = true;
      glideFrom(info, before);
    };
    if (motion === 'off' || !visible) { finish(); return; }
    // Fade down and out, then let the controls glide back to the middle.
    closing = animate(container, motion === 'full'
      ? [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(10px) scale(0.985)' }]
      : [{ opacity: 1 }, { opacity: 0 }], { duration: motion === 'full' ? 200 : 140, easing: 'cubic-bezier(0.4, 0, 1, 1)' });
    if (!closing) { finish(); return; }
    const anim = closing;
    anim.onfinish = () => { if (closing === anim) finish(); };
    return;
  }

  // Reopened while closing: stop the close where it is and come back.
  if (closing) {
    const anim = closing;
    closing = null;
    anim.onfinish = null;
    anim.cancel();
  }
  const wasHidden = container.hidden;
  const before = wasHidden && info ? info.getBoundingClientRect().top : null;
  container.hidden = false;
  if (wasHidden && visible && motion !== 'off') {
    glideFrom(info, before);
    animate(container, motion === 'full'
      ? [{ opacity: 0, transform: 'translateY(14px) scale(0.98)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }]
      : [{ opacity: 0 }, { opacity: 1 }], { duration: motion === 'full' ? 380 : 140, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    if (motion === 'full') {
      animate(toggleButton?.querySelector('svg'), [
        { transform: 'scale(1) rotate(0)' }, { transform: 'scale(0.8) rotate(-12deg)', offset: 0.3 },
        { transform: 'scale(1.18) rotate(8deg)', offset: 0.65 }, { transform: 'scale(1) rotate(0)' },
      ], { duration: 460, easing: 'ease-out' });
    }
  }

  const item = store.get('currentTrack');
  if (!item) {
    container.innerHTML = `<div class="lyrics-empty lyrics-enter lyrics-animate">${icon('lyrics', { size: 26 })}<div class="empty-state-text">Play a song to see its lyrics here.</div></div>`;
    return;
  }
  if (item.id !== loadedItemId) loadLyrics(item);
  else if (synced && !searchState) settleLines();
}

export function initLyrics() {
  container = document.getElementById('lyrics-container');
  toggleButton = document.getElementById('now-playing-lyrics');

  toggleButton?.addEventListener('click', () => setLyricsOpen(!isOpen()));
  if (localStorage.getItem(OPEN_KEY) === '1') setLyricsOpen(true, { remember: false });

  window.addEventListener('vault:timeupdate', (event) => {
    const time = event.detail?.currentTime;
    if (typeof time === 'number') setLyricTime(time);
  });

  // A new song: fetch its lyrics now if the panel is showing, otherwise
  // when it is next opened.
  window.addEventListener('vault:track-changed', (event) => {
    const item = event.detail?.item;
    if (!item) return;
    if (isOpen()) loadLyrics(item);
    else loadedItemId = null;
  });

  return { loadLyrics, setLyricTime, setLyricsOpen };
}
