/**
 * Cross-cutting actions fired by the context menu, lyrics, audiobooks and the
 * player: add to playlist / collection, metadata match, offline download,
 * seek, library refresh, HLS fallback and sleep-timer feedback.
 *
 * These were dispatched as `vault:*` events but nothing listened, so the menu
 * entries silently did nothing. One module owns them all.
 */
import { seekActive } from '../utils/activeMedia.js';
import { api } from '../api.js';
import { store } from '../store.js';
import { toast } from './toast.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, formatTime } from '../utils/format.js';
import { modal, promptModal } from './modal.js';
import { openEditDetails } from './editDetails.js';

function closeModalOnEscape(backdrop) {
  const close = () => backdrop.remove();
  backdrop.querySelector('.modal-close')?.addEventListener('click', close);
  backdrop.addEventListener('click', event => { if (event.target === backdrop) close(); });
  window.addEventListener('vault:escape', close, { once: true });
  return close;
}

function openModal(title, body) {
  const { backdrop } = modal.create({ title, content: body });
  closeModalOnEscape(backdrop);
  return backdrop;
}

// ---------------------------------------------------------------------------
// Add to playlist
// ---------------------------------------------------------------------------
async function addToPlaylist(detail) {
  const items = detail.items || (detail.item ? [detail.item] : []);
  if (!items.length) return;

  let playlists = [];
  try {
    playlists = (await api.getPlaylists()).playlists || [];
  } catch (err) {
    return toast.error(`Could not load playlists: ${err.message}`);
  }

  const backdrop = openModal(`Add ${items.length} item${items.length === 1 ? '' : 's'} to a playlist`, `
    <div class="page-actions" style="display:flex; gap:8px; margin-bottom:12px">
      <button class="btn btn-secondary btn-sm" id="new-pl">${icon('plus', { size: 14 })}<span>New playlist</span></button>
    </div>
    <div class="health-list">
      ${playlists.length ? playlists.map(playlist => `
        <button type="button" class="health-item" data-pl="${playlist.id}" style="width:100%; text-align:left; cursor:pointer">
          ${icon(playlist.type === 'collection' ? 'layout-grid' : 'list', { size: 16 })}
          <div class="row-main">
            <div class="row-title">${escapeHtml(playlist.name)}</div>
            <div class="row-meta">${(playlist.items || []).length} item(s)</div>
          </div>
          ${icon('plus', { size: 15 })}
        </button>`).join('') : '<div class="row-meta">No playlists yet — create one below.</div>'}
    </div>
  `);

  const addTo = async (playlistId) => {
    let added = 0;
    for (const item of items) {
      try {
        await api.addToPlaylist(playlistId, item.id);
        added += 1;
      } catch { /* item may already be in the list */ }
    }
    toast.success(`Added ${added} item(s)`);
    window.dispatchEvent(new CustomEvent('vault:playlists-changed'));
    backdrop.remove();
  };

  backdrop.querySelectorAll('[data-pl]').forEach(button => {
    button.addEventListener('click', () => addTo(button.dataset.pl));
  });
  backdrop.querySelector('#new-pl').addEventListener('click', async () => {
    const name = await promptModal({ title: 'New playlist', label: 'Name', confirmLabel: 'Create' });
    if (!name) return;
    try {
      const created = await api.createPlaylist({ name });
      await addTo(created.id);
    } catch (err) {
      toast.error(`Could not create playlist: ${err.message}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Add to collection
// ---------------------------------------------------------------------------
async function addToCollection(detail) {
  const items = detail.items || (detail.item ? [detail.item] : []);
  if (!items.length) return;

  let collections = [];
  try {
    collections = (await api.getCollections()).collections || [];
  } catch (err) {
    return toast.error(`Could not load collections: ${err.message}`);
  }

  const backdrop = openModal(`Add to a collection`, `
    <div class="page-actions" style="display:flex; gap:8px; margin-bottom:12px">
      <button class="btn btn-secondary btn-sm" id="new-col">${icon('plus', { size: 14 })}<span>New collection</span></button>
    </div>
    <div class="health-list">
      ${collections.length ? collections.map(collection => `
        <button type="button" class="health-item" data-col="${collection.id}" style="width:100%; text-align:left; cursor:pointer">
          ${icon('folder', { size: 16 })}
          <div class="row-main">
            <div class="row-title">${escapeHtml(collection.name)}</div>
            <div class="row-meta">${(collection.items || []).length} item(s)${collection.kind === 'smart' ? ' · smart' : ''}</div>
          </div>
          ${icon('plus', { size: 15 })}
        </button>`).join('') : '<div class="row-meta">No collections yet.</div>'}
    </div>
  `);

  backdrop.querySelectorAll('[data-col]').forEach(button => {
    button.addEventListener('click', async () => {
      let added = 0;
      for (const item of items) {
        try {
          await api.addToCollection(button.dataset.col, item.id);
          added += 1;
        } catch { /* duplicate */ }
      }
      toast.success(`Added ${added} item(s) to the collection`);
      window.dispatchEvent(new CustomEvent('vault:collections-changed'));
      backdrop.remove();
    });
  });
  backdrop.querySelector('#new-col').addEventListener('click', async () => {
    const name = await promptModal({ title: 'New collection', label: 'Name', confirmLabel: 'Create' });
    if (!name) return;
    try {
      const created = await api.createCollection({ name });
      const id = created.id || created.collection?.id;
      for (const item of items) {
        try { await api.addToCollection(id, item.id); } catch { /* duplicate */ }
      }
      toast.success(`Created “${name}” with ${items.length} item(s)`);
      backdrop.remove();
    } catch (err) {
      toast.error(err.message);
    }
  });
}

// ---------------------------------------------------------------------------
// Metadata match (TMDB / MusicBrainz / NFO)
// ---------------------------------------------------------------------------
const PROVIDER_NAMES = { tmdb: 'TMDB', musicbrainz: 'MusicBrainz', nfo: 'NFO files' };

/** A tag the scanner filled in as a placeholder isn't worth searching for. */
function searchableTag(value) {
  const text = String(value || '').trim();
  return text && !/^unknown( artist| album)?$/i.test(text) ? text : '';
}

function matchResultRow(match, index) {
  const isMusic = match.provider === 'musicbrainz';
  const thumb = match.thumb || match.poster;
  const meta = isMusic
    ? [match.kind === 'album' ? 'Album' : null, match.artist, match.kind === 'recording' ? match.album : null, match.year, match.kind === 'album' && match.tracks ? `${match.tracks} tracks` : null]
    : [match.year, match.overview ? String(match.overview).slice(0, 110) : null];
  return `
    <div class="health-item match-result">
      <span class="match-thumb" aria-hidden="true">${icon(isMusic ? 'music' : 'film', { size: 16 })}${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
      <div class="row-main">
        <div class="row-title">${escapeHtml(match.title || match.name || '')}</div>
        <div class="row-meta">${meta.filter(Boolean).map(v => escapeHtml(String(v))).join(' · ')}</div>
      </div>
      <button class="btn btn-secondary btn-sm" type="button" data-apply="${index}">Apply</button>
    </div>`;
}

async function matchMetadata(detail) {
  const item = detail.item;
  if (!item) return;
  const guessedType = item.type === 'music' ? 'music' : item.seriesKey ? 'tv' : 'movie';
  const isAdmin = store.get('profile')?.isAdmin === true;
  // Untagged songs are titled from the file name: "02 Karma Police" or
  // "3 - Lucky" → the song title. ("7 Rings" and "99 Luftballons" stay.)
  const title = item.type === 'music' ? String(item.title || '').replace(/^\s*(?:0\d{1,2}\s*[-._)]?|\d{1,3}\s*[-._)])\s*(?=\S)/, '') : (item.title || '');

  const backdrop = openModal(`Fix metadata — ${item.title}`, `
    <form id="match-form" class="match-form">
      <div class="match-form-row">
        <input class="form-input" id="match-query" value="${escapeHtml(title)}" aria-label="Title" placeholder="Title">
        <select class="form-input" id="match-type" aria-label="Kind">
          ${['movie', 'tv', 'music'].map(t => `<option value="${t}"${t === guessedType ? ' selected' : ''}>${t === 'tv' ? 'TV show' : t === 'music' ? 'Music' : 'Movie'}</option>`).join('')}
        </select>
      </div>
      <div class="match-form-row" data-music-only>
        <input class="form-input" id="match-artist" value="${escapeHtml(searchableTag(item.artist))}" aria-label="Artist" placeholder="Artist">
        <input class="form-input" id="match-album" value="${escapeHtml(searchableTag(item.album))}" aria-label="Album" placeholder="Album (optional)">
      </div>
      <div class="match-form-row match-form-actions">
        <span class="row-meta" data-music-only>Clear the title to find the album instead of the song.</span>
        <button class="btn btn-primary" type="submit">Search</button>
      </div>
    </form>
    <div id="match-results" class="match-results" aria-live="polite"><div class="row-meta">Search an online provider to replace this item's details and artwork.</div></div>
  `);

  const form = backdrop.querySelector('#match-form');
  const results = backdrop.querySelector('#match-results');
  const typeSelect = backdrop.querySelector('#match-type');
  const syncType = () => {
    const music = typeSelect.value === 'music';
    form.querySelectorAll('[data-music-only]').forEach(node => { node.hidden = !music; });
  };
  typeSelect.addEventListener('change', syncType);
  syncType();

  const offMessage = (off) => off.map((provider) => {
    const name = PROVIDER_NAMES[provider] || provider;
    const why = provider === 'tmdb' ? `${name} is switched off or has no API key` : `${name} is switched off`;
    const action = isAdmin
      ? (provider === 'musicbrainz'
        ? ' <button class="btn btn-secondary btn-sm" type="button" data-enable-provider="musicbrainz">Turn on MusicBrainz</button>'
        : ' — set it up under <a href="/system" data-route="/system" data-close-match>Server → Metadata agents</a>.')
      : ' — ask the server owner to turn it on.';
    return `<div class="match-notice">${escapeHtml(why)}${action}</div>`;
  }).join('');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const type = typeSelect.value;
    const query = backdrop.querySelector('#match-query').value.trim();
    const params = { q: query, type };
    if (type === 'music') {
      params.artist = backdrop.querySelector('#match-artist').value.trim();
      params.album = backdrop.querySelector('#match-album').value.trim();
    }
    if (!query && !params.album) {
      results.innerHTML = `<div class="row-meta">${type === 'music' ? 'Enter a song title, or an album.' : 'Enter a title to search for.'}</div>`;
      return;
    }
    results.innerHTML = '<div class="skeleton skeleton-line"></div>';
    let matches = [];
    let errors = [];
    let off = [];
    try {
      const data = await api.searchMetadata(params);
      matches = data.results || [];
      errors = (data.errors || []).map(e => (typeof e === 'string' ? { message: e } : e));
      off = data.off || [];
    } catch (err) {
      results.innerHTML = `<div class="row-meta">Search failed: ${escapeHtml(err.message)}</div>`;
      return;
    }

    const errorText = errors.map(e => `<div class="match-notice is-error">${escapeHtml(e.provider ? `${PROVIDER_NAMES[e.provider] || e.provider}: ${e.message}` : e.message)}</div>`).join('');
    results.innerHTML = matches.length
      ? matches.map(matchResultRow).join('') + errorText
      : (off.length ? offMessage(off) : `${errorText}<div class="row-meta">${errors.length ? '' : 'No matches found. Try fewer words, or check the spelling of the artist.'}</div>`);

    // The Cover Art Archive has no image for many releases (404): show the icon.
    results.querySelectorAll('.match-thumb img').forEach(img => {
      img.addEventListener('error', () => img.remove(), { once: true });
    });

    results.querySelector('[data-close-match]')?.addEventListener('click', () => backdrop.remove());

    results.querySelector('[data-enable-provider]')?.addEventListener('click', async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      try {
        await api.setAgent(button.dataset.enableProvider, { enabled: true });
        toast.success('MusicBrainz turned on');
        form.requestSubmit?.();
      } catch (err) {
        button.disabled = false;
        toast.error(err.message);
      }
    });

    results.querySelectorAll('[data-apply]').forEach(button => {
      button.addEventListener('click', async () => {
        const match = matches[Number(button.dataset.apply)];
        button.disabled = true;
        button.textContent = 'Applying…';
        try {
          const res = await api.applyMetadata(item.id, match, true);
          if (res?.coverSaved === false) toast.success('Details applied — MusicBrainz has no cover for this release, so the current one stays');
          else toast.success('Metadata applied — the library will refresh');
          backdrop.remove();
          window.dispatchEvent(new CustomEvent('vault:library-refresh'));
        } catch (err) {
          button.disabled = false;
          button.textContent = 'Apply';
          toast.error(`Apply failed: ${err.message}`);
        }
      });
    });
  });

  // Search immediately so the dialog opens with candidates.
  if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { cancelable: true }));
}

// ---------------------------------------------------------------------------
// Misc handlers
// ---------------------------------------------------------------------------
function handleSeek(detail) {
  const time = Number(detail?.time);
  if (!Number.isFinite(time)) return;
  if (seekActive(time)) toast.info(`Jumped to ${formatTime(time)}`);
}

async function handleLibraryRefresh() {
  try {
    const data = await api.getLibrary({ limit: 1000 });
    store.setLibrary(data.items || []);
    window.dispatchEvent(new CustomEvent('vault:library-changed', { detail: { reason: 'refresh' } }));
  } catch { /* offline: keep the cached library */ }
}

function handleHlsFailed(detail) {
  const video = document.getElementById('video-element');
  const itemId = detail?.itemId;
  if (!video || !itemId) return;
  const resume = video.currentTime || 0;
  video.src = api.getTranscodeUrl(itemId, '720p');
  video.addEventListener('loadedmetadata', function once() {
    video.removeEventListener('loadedmetadata', once);
    video.currentTime = resume;
    video.play().catch(() => {});
  });
  toast.info('Adaptive stream failed — using the progressive transcode');
}

export function initQuickActions() {
  window.addEventListener('vault:add-to-playlist', (event) => addToPlaylist(event.detail || {}).catch(() => {}));
  window.addEventListener('vault:add-to-collection', (event) => addToCollection(event.detail || {}).catch(() => {}));
  window.addEventListener('vault:match-metadata', (event) => matchMetadata(event.detail || {}).catch(() => {}));
  // "Edit details" from the context menu, for any media type (comics and
  // audiobooks have no detail page of their own).
  window.addEventListener('vault:edit-details', (event) => {
    const item = event.detail?.item;
    if (!item) return;
    const current = (store.get('library') || []).find(i => i.id === item.id) || item;
    openEditDetails(current, { onSaved: () => window.dispatchEvent(new CustomEvent('vault:library-refresh')) });
  });
  window.addEventListener('vault:download', (event) => {
    const item = event.detail?.item;
    if (!item) return;
    if (window.vaultExtras?.downloadItemForOffline) window.vaultExtras.downloadItemForOffline(item);
    else toast.info('Offline downloads are unavailable in this browser');
  });
  window.addEventListener('vault:seek', (event) => handleSeek(event.detail));
  window.addEventListener('vault:library-refresh', () => handleLibraryRefresh());
  window.addEventListener('vault:hls-failed', (event) => handleHlsFailed(event.detail));
  window.addEventListener('vault:sleep-triggered', () => toast.info('Sleep timer finished — playback paused'));
  window.addEventListener('vault:bookmarks-changed', () => {
    // Views that render bookmark lists re-read them on this event; nothing
    // else to do here beyond keeping the event from being unhandled.
  });
}

export default { initQuickActions };
