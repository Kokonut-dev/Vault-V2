/**
 * Media Card component
 */
import { api } from '../api.js';
import { formatTime, truncate, escapeHtml, escapeAttr } from '../utils/format.js';
import { lazyLoadElement } from '../utils/lazyLoad.js';
import { icon } from '../utils/icons.js';
import { attachContextMenu } from './contextMenu.js';
import { likeButton } from '../utils/likes.js';

/** Quality badges (resolution / HDR / surround) — Plex-style at-a-glance tags. */
export function qualityBadges(item) {
  const badges = [];
  if (item.fourK || (item.width && item.width >= 3840)) badges.push(['4K', 'fourK']);
  if (item.hdr) badges.push([String(item.hdr).toUpperCase(), 'hdr']);
  else if (item.height && item.height >= 2160) badges.push(['2160p', '']);
  else if (item.height && item.height >= 1080) badges.push(['1080p', '']);
  if (item.surround) badges.push([String(item.surround).toUpperCase(), 'surround']);
  return badges;
}

function defaultPlay(item) {
  if (item.type === 'music') {
    window.dispatchEvent(new CustomEvent('vault:play', { detail: { item } }));
  } else {
    window.dispatchEvent(new CustomEvent('vault:open-video', { detail: { item } }));
  }
}

function defaultClick(item) {
  window.dispatchEvent(new CustomEvent('vault:open-detail', { detail: { item } }));
}

export function createMediaCard(item, options = {}) {
  const { onPlay, onClick, showProgress = true } = options;

  const card = document.createElement('div');
  card.className = 'media-card';
  card.dataset.id = item.id;
  // Identifies the card for the context menu, multi-select and keyboard grid
  // navigation layers (docs/js/app-extras.js).
  card.dataset.itemId = item.id;
  card.dataset.contextMenuFor = item.id;
  // Shows the "Playing" badge while this item plays (utils/nowPlaying.js).
  card.dataset.npId = item.id;
  if (item.watched) card.classList.add('watched');
  // The file is gone (drive unplugged, moved outside the library…); the item
  // stays with its history until a scan removes it — see scanner.scanAll.
  if (item.missing) card.classList.add('missing');
  card.dataset.type = item.type || 'movie'; // F-12: per-type intrinsic sizes in CSS
  // C-11 (UI_REVAMP_PLAN.md): the card used to be role="button" while also
  // containing the real Play <button> — a nested-interactive violation (axe,
  // WCAG 4.1.2). It is now a focusable, named group: Enter/Space on the card
  // still open details and arrow-key grid navigation is unchanged, while the
  // Play button remains a proper, separately reachable control inside it.
  card.setAttribute('role', 'group');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-label', [item.title, item.artist].filter(Boolean).join(', '));
  card.setAttribute('aria-description', 'Press Enter for details');

  const isMusic = item.type === 'music';
  const isVideo = item.type === 'video' || item.type === 'movie';
  const coverType = isMusic ? 'music' : isVideo ? 'video' : '';

  // C-5: artwork shape follows the medium — 2:3 posters for films/series,
  // 1:1 sleeves for music and books, 16:9 frames for home videos.
  const hasPoster = item.type === 'movie' && (item.posterPath || item.poster);
  const art = isMusic || item.type === 'audiobook' || item.type === 'podcast' ? 'square'
    : (item.type === 'movie' ? 'poster' : 'wide');
  card.dataset.art = art;

  const progress = item.progress || 0;
  const hasProgress = showProgress && progress > 0 && progress < 95;
  const itemVersion = item.updatedAt ? new Date(item.updatedAt).getTime() : '';
  const versionedCover = () => (itemVersion && typeof api.getCoverUrlVersioned === 'function'
    ? api.getCoverUrlVersioned(item.id, itemVersion)
    : api.getCoverUrl(item.id));
  // Real artwork first (poster / album cover); the ffmpeg frame grab is only a
  // fallback — it was previously preferred, so films showed random frames.
  const coverUrl = (item.coverArtPath || isMusic || hasPoster)
    ? versionedCover()
    : (item.thumbnailPath ? api.getThumbnailUrl(item.id) : versionedCover());

  card.innerHTML = `
    <div class="media-card-cover ${coverType}">
      <img data-src="${coverUrl}" alt="" loading="lazy" decoding="async">
      <div class="media-card-placeholder" aria-hidden="true">${icon(isMusic ? 'music' : isVideo ? 'video' : 'film', { size: 34 })}</div>
      <div class="media-card-overlay">
        <button class="media-card-play" type="button" aria-label="Play ${escapeAttr(item.title)}">${icon('play', { size: 20 })}</button>
      </div>
      ${likeButton(item, { className: 'media-card-like' })}
      ${hasProgress ? `<div class="media-card-progress"><div class="media-card-progress-bar" style="width:${progress}%"></div></div>` : ''}
      ${item.duration && !isMusic ? `<div class="media-card-duration">${formatTime(item.duration)}</div>` : ''}
      ${item.missing
    ? '<div class="quality-badges"><span class="quality-badge missing" title="The file can’t be found. It’s kept until a scan removes it.">File missing</span></div>'
    : (qualityBadges(item).length ? `<div class="quality-badges">${qualityBadges(item).map(([label, kind]) => `<span class="quality-badge ${kind}">${label}</span>`).join('')}</div>` : '')}
      ${item.watched ? `<div class="media-card-watched" title="Watched">${icon('check', { size: 14 })}</div>` : ''}
    </div>
    <div class="media-card-info">
      <div class="media-card-title" data-np-slot="start" title="${escapeHtml(item.title)}">${escapeHtml(truncate(item.title, 40))}</div>
      <div class="media-card-meta">${getMeta(item)}</div>
    </div>
  `;

  const img = card.querySelector('img[data-src]');
  if (img) {
    img.addEventListener('error', () => {
      img.style.display = 'none';
      const ph = card.querySelector('.media-card-placeholder');
      if (ph) ph.classList.add('visible');
    });
    img.addEventListener('load', () => {
      img.classList.add('loaded');
    });
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add('loaded');
    }
    lazyLoadElement(img);
  }

  const playBtn = card.querySelector('.media-card-play');
  playBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onPlay) onPlay(item, e);
    else defaultPlay(item);
  });

  card.addEventListener('click', (e) => {
    if (e.target.closest('.media-card-play')) return;
    if (onClick) onClick(item, e);
    else defaultClick(item);
  });

  card.addEventListener('keydown', (e) => {
    // Only when the card itself is focused. Without this guard the event from
    // the nested play button bubbles up here, gets preventDefault()-ed and the
    // keyboard user can never activate that button with Space/Enter.
    // Enter only: Space is reserved for play buttons (keyboard.js guardSpace).
    if (e.target !== card) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (onClick) onClick(item, e);
      else defaultClick(item);
    }
  });

  // Right-click / long-press menu with queue, watchlist, watched, playlist,
  // collection, delete-to-trash (Tier 2 item 30).
  attachContextMenu(card, item);

  return card;
}

function getMeta(item) {
  if (item.type === 'music') {
    return escapeHtml(item.artist || item.album || '');
  }
  if (item.type === 'movie') {
    const parts = [];
    if (item.year) parts.push(String(item.year));
    if (item.genre) parts.push(typeof item.genre === 'string' ? item.genre : item.genre[0]);
    if (item.season && item.episode) parts.push(`S${item.season}E${item.episode}`);
    return parts.map(p => escapeHtml(String(p))).join(' • ') || '';
  }
  return escapeHtml(item.genre || (item.duration ? formatTime(item.duration) : '') || '');
}

export function formatYear(item) {
  return item?.year || '';
}
