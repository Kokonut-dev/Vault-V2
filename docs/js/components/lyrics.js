/**
 * Lyrics in Now Playing (Spotify/Apple Music pattern).
 *
 * The Lyrics button in the Now Playing header shows or hides the panel (the
 * choice is remembered). Lyrics come from the server: a `Song.lrc` or
 * `Song.txt` next to the audio file, or the lyrics in the file's tags.
 * Synced lyrics highlight the current line, a click seeks there, and an
 * offset nudge fixes files whose timings drift.
 *
 * Lyrics text comes from files and tags, so it is always escaped.
 */
import { api } from '../api.js';
import { store } from '../store.js';
import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/format.js';
import { activeTime } from '../utils/activeMedia.js';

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

function formatOffset(value) {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}s`;
}

function isOpen() {
  return !!container && !container.hidden;
}

function render() {
  if (!container) return;

  if (!lines.length && !plain) {
    container.innerHTML = `<div class="lyrics-empty">${icon('lyrics', { size: 26 })}
      <div class="empty-state-title">No lyrics for this track</div>
      <div class="empty-state-text">Put a <code>.lrc</code> (synced) or <code>.txt</code> file with the same name next to the audio file, or add lyrics to its tags.</div>
    </div>`;
    return;
  }

  if (!synced) {
    container.innerHTML = `<div class="lyrics-plain">${plain.split('\n').map(l => (l.trim() ? `<p>${escapeHtml(l)}</p>` : '<p class="lyrics-gap" aria-hidden="true"></p>')).join('')}</div>`;
    return;
  }

  container.innerHTML = `
    <div class="lyrics-toolbar">
      <button type="button" class="btn btn-ghost btn-sm" data-offset="-0.5" aria-label="Lyrics 0.5 seconds earlier">${icon('minus', { size: 13 })}0.5s</button>
      <span class="lyrics-offset" title="Lyrics timing offset">${formatOffset(offset)}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-offset="0.5" aria-label="Lyrics 0.5 seconds later">+0.5s</button>
    </div>
    <div class="lyrics-lines" role="list">
      ${lines.map((line, index) => `<button type="button" role="listitem" class="lyrics-line" data-index="${index}" data-time="${Number(line.time) || 0}">${escapeHtml(line.text)}</button>`).join('')}
    </div>
  `;

  container.querySelectorAll('[data-offset]').forEach(button => {
    button.addEventListener('click', () => {
      offset = Math.round((offset + Number(button.dataset.offset)) * 10) / 10;
      localStorage.setItem(OFFSET_KEY, String(offset));
      const keep = activeIndex;
      render();
      if (keep >= 0) highlight(keep);
    });
  });

  container.querySelectorAll('.lyrics-line').forEach(node => {
    node.addEventListener('click', () => {
      const time = Number(node.dataset.time) - offset;
      window.dispatchEvent(new CustomEvent('vault:seek', { detail: { time: Math.max(0, time) } }));
    });
  });
}

function highlight(index) {
  if (!container || !synced) return;
  const nodes = container.querySelectorAll('.lyrics-line');
  nodes.forEach((node, i) => {
    node.classList.toggle('active', i === index);
    if (i === index) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
  });
  const node = nodes[index];
  if (node && isOpen() && container.scrollHeight > container.clientHeight) {
    // Scroll the panel only — scrollIntoView also scrolled Now Playing.
    const top = node.offsetTop - container.offsetTop - container.clientHeight / 2 + node.offsetHeight / 2;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
  }
}

export function setLyricTime(currentTime) {
  if (!synced || !lines.length) return;
  const time = currentTime + offset;
  let index = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= time) index = i;
    else break;
  }
  if (index !== activeIndex) {
    activeIndex = index;
    highlight(index);
  }
}

export async function loadLyrics(item, target = container) {
  container = target || container;
  if (!container || !item) return;
  currentItemId = item.id;
  loadedItemId = item.id;
  lines = [];
  synced = false;
  plain = '';
  activeIndex = -1;
  container.innerHTML = '<div class="lyrics-loading"><span class="loading-dots"><span></span><span></span><span></span></span></div>';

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
  if (synced) setLyricTime(activeTime());
}

/** Show or hide the panel; loads the playing song's lyrics when shown. */
export function setLyricsOpen(open, { remember = true } = {}) {
  if (!container) return;
  container.hidden = !open;
  toggleButton?.setAttribute('aria-pressed', String(open));
  toggleButton?.classList.toggle('is-on', open);
  document.getElementById('now-playing')?.classList.toggle('lyrics-open', open);
  if (remember) localStorage.setItem(OPEN_KEY, open ? '1' : '0');
  if (!open) return;
  const item = store.get('currentTrack');
  if (!item) {
    container.innerHTML = `<div class="lyrics-empty">${icon('lyrics', { size: 26 })}<div class="empty-state-text">Play a song to see its lyrics here.</div></div>`;
    return;
  }
  if (item.id !== loadedItemId) loadLyrics(item);
  else if (synced) {
    activeIndex = -1;
    setLyricTime(activeTime());
  }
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
