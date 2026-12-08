/**
 * Mini Player — persistent bottom bar
 */
import { store } from '../store.js';
import { api } from '../api.js';
import { formatTime } from '../utils/format.js';
import { setIcon } from '../utils/icons.js';
import { toast } from './toast.js';
import { attachSeekPreview } from './seekPreview.js';
import { isSong, paintLikeButton } from '../utils/likes.js';
import { initCoverStyle } from '../utils/coverStyle.js';
import { attachLiquidGlass } from '../utils/liquidGlass.js';

export function initMiniPlayer() {
  const miniPlayer = document.getElementById('mini-player');
  const miniCoverImg = document.getElementById('mini-cover-img');
  const miniTitle = document.getElementById('mini-title');
  const miniArtist = document.getElementById('mini-artist');
  const miniProgressBar = document.getElementById('mini-progress-bar');
  const miniPlayBtn = document.getElementById('mini-play');
  const miniPrevBtn = document.getElementById('mini-prev');
  const miniNextBtn = document.getElementById('mini-next');
  const miniExpandBtn = document.getElementById('mini-expand');
  const miniMuteBtn = document.getElementById('mini-mute');
  const miniVolume = document.getElementById('mini-volume');
  
  const nowPlaying = document.getElementById('now-playing');
  const nowPlayingClose = document.getElementById('now-playing-close');
  const nowPlayingImg = document.getElementById('now-playing-img');
  const nowPlayingTitle = document.getElementById('now-playing-title');
  const nowPlayingArtist = document.getElementById('now-playing-artist');
  const nowPlayingSlider = document.getElementById('now-playing-slider');
  const nowPlayingCurrent = document.getElementById('now-playing-current');
  const nowPlayingDuration = document.getElementById('now-playing-duration');
  const npPlayBtn = document.getElementById('np-play');
  const npPrevBtn = document.getElementById('np-prev');
  const npNextBtn = document.getElementById('np-next');
  const npShuffleBtn = document.getElementById('np-shuffle');
  const npDownloadBtn = document.getElementById('now-playing-download');
  const nowPlayingBgImg = document.getElementById('now-playing-bg-img');

  // Equaliser from the music player (it was only reachable from the video
  // player and Settings). The dot shows when it's shaping the sound.
  const eqButtons = ['mini-eq', 'now-playing-eq'].map(id => document.getElementById(id)).filter(Boolean);
  const paintEq = () => eqButtons.forEach(btn => {
    const on = Boolean(store.get('eqEnabled'));
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-label', on ? 'Equaliser (on)' : 'Equaliser');
  });
  eqButtons.forEach(btn => btn.addEventListener('click', async () => {
    const { showEQModal } = await import('./eqPanel.js');
    showEQModal();
  }));
  store.subscribe('eqEnabled', paintEq);
  paintEq();

  // Easter egg: the cover in Now Playing spins like a record
  // (components/turntable.js). It loads when Now Playing opens (or the cover
  // is touched first), so it's ready before the first press. Until then a
  // press must not start the browser's own picture drag: that cancels the
  // pointer and the record never engages (it happened on PCs when Now Playing
  // opened under the mouse).
  const npArt = document.getElementById('now-playing-art');
  let turntable = null;
  let firstDown = null;
  const wakeTurntable = (e) => {
    if (e?.type === 'pointerdown') {
      firstDown = e;
      if (e.button === 0 && e.cancelable) e.preventDefault(); // no picture drag / text selection
    }
    if (turntable) return;
    turntable = import('./turntable.js').then(({ attachTurntable }) => {
      npArt.removeEventListener('pointerenter', wakeTurntable);
      npArt.removeEventListener('pointerdown', wakeTurntable);
      openWatch.disconnect();
      attachTurntable(npArt, firstDown);
      firstDown = null;
    }).catch(() => { turntable = null; });
  };
  const openWatch = new MutationObserver(() => {
    if (nowPlaying.classList.contains('active')) wakeTurntable(null);
  });
  if (npArt) {
    npArt.addEventListener('pointerenter', wakeTurntable);
    npArt.addEventListener('pointerdown', wakeTurntable);
    npArt.addEventListener('dragstart', (e) => e.preventDefault());
    openWatch.observe(nowPlaying, { attributes: true, attributeFilter: ['class'] });
  }
  // Liquid glass: the whole bar is a clear lens over the page scrolling under
  // it (only while something moves; at rest it's a picture over the blur).
  attachLiquidGlass(miniPlayer, {
    bezel: 16,
    bend: 17,
    magnify: 0.06,
    wakeOnScroll: true,
    isVisible: () => miniPlayer.classList.contains('active') && miniPlayer.offsetWidth > 0,
  });

  // Settings → Album covers: always a record (and maybe spinning).
  initCoverStyle([
    { box: npArt, img: nowPlayingImg },
    { box: document.getElementById('mini-cover'), img: miniCoverImg },
  ]);
  const npRepeatBtn = document.getElementById('np-repeat');
  
  function updateTrackInfo(item) {
    if (!item) {
      if (nowPlayingBgImg) nowPlayingBgImg.style.display = 'none';
      nowPlaying.classList.remove('has-cover-art');
      miniPlayer.style.display = 'none';
      miniPlayer.classList.remove('active');
      document.body.classList.remove('has-mini-player');
      return;
    }
    
    miniPlayer.style.display = ''; // the stylesheet's grid (inline style="display:none" until a track loads)
    requestAnimationFrame(() => miniPlayer.classList.add('active'));
    document.body.classList.add('has-mini-player');
    
    miniTitle.textContent = item.title;
    miniArtist.textContent = item.artist || item.album || '';
    
    const itemVersion = item.updatedAt ? new Date(item.updatedAt).getTime() : '';
    const coverUrl = (itemVersion && typeof api.getCoverUrlVersioned === 'function')
      ? api.getCoverUrlVersioned(item.id, itemVersion)
      : api.getCoverUrl(item.id);
    miniCoverImg.src = coverUrl;
    miniCoverImg.style.display = 'block';
    miniCoverImg.onerror = () => miniCoverImg.style.display = 'none';
    
    // Now playing
    nowPlayingTitle.textContent = item.title;
    nowPlayingArtist.textContent = item.artist || '';
    nowPlayingImg.style.display = 'block';
    nowPlayingImg.src = coverUrl;
    nowPlayingImg.onerror = () => nowPlayingImg.style.display = 'none';

    // Frosted cover-art backdrop (Spotify-style): same artwork, blurred and
    // dimmed behind a frost layer — see .now-playing-bg in player.css.
    if (nowPlayingBgImg) {
      nowPlayingBgImg.style.display = 'block';
      nowPlayingBgImg.src = coverUrl;
      nowPlayingBgImg.onerror = () => {
        nowPlayingBgImg.style.display = 'none';
        nowPlaying.classList.remove('has-cover-art');
      };
      nowPlayingBgImg.onload = () => nowPlaying.classList.add('has-cover-art');
    }
    if (npDownloadBtn) npDownloadBtn.disabled = false;

    // Heart: save the playing song to Liked Songs (utils/likes.js handles clicks).
    [['mini-like', 16], ['now-playing-like', 22]].forEach(([id, size]) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      if (isSong(item)) {
        btn.hidden = false;
        btn.dataset.likeId = String(item.id);
        btn.dataset.likeTitle = item.title || '';
        btn.dataset.likeSize = String(size);
        paintLikeButton(btn);
      } else {
        btn.hidden = true;
        delete btn.dataset.likeId;
      }
    });
    
    // Visualizer
    initVisualizer();
  }
  
  function updatePlayState(isPlaying) {
    // Icons are inline SVGs (utils/icons.js) — swap the glyph, keep the label.
    setIcon(miniPlayBtn, isPlaying ? 'pause' : 'play', { size: 18 });
    setIcon(npPlayBtn, isPlaying ? 'pause' : 'play', { size: 22 });
    if (miniPlayBtn) miniPlayBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
    if (npPlayBtn) npPlayBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
  }

  function syncMuteIcon() {
    const muted = store.get('isMuted') || store.get('volume') === 0;
    setIcon(miniMuteBtn, muted ? 'volume-x' : 'volume-2', { size: 17 });
  }
  
  // Seek preview on both timelines: hover/drag shows the time you'd jump to.
  const seekToFraction = (fraction) => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'seekPercent', percent: fraction * 100 } }));
  };
  const npProgress = nowPlayingSlider.closest('.now-playing-progress');
  const miniProgress = miniProgressBar.parentElement;
  const miniGhost = document.createElement('div');
  miniGhost.className = 'mini-player-progress-ghost';
  miniProgress.prepend(miniGhost);
  miniProgress.setAttribute('role', 'presentation');
  attachSeekPreview(npProgress, {
    input: nowPlayingSlider,
    onSeek: seekToFraction,
    // While dragging, the clock shows where you'll land.
    onScrub: (fraction) => {
      const total = Number(window.VAULT_AUDIO?.duration?.()) || 0;
      if (total) nowPlayingCurrent.textContent = formatTime(fraction * total);
    },
  });
  attachSeekPreview(miniProgress, { ghost: miniGhost, onSeek: seekToFraction });

  function updateProgress(currentTime, duration, progress) {
    if (!miniProgress.classList.contains('is-dragging')) miniProgressBar.style.width = `${progress}%`;
    // Mid-drag the slider and clock belong to the user, not the playhead.
    if (!npProgress?.classList.contains('is-dragging')) {
      nowPlayingSlider.value = progress;
      nowPlayingCurrent.textContent = formatTime(currentTime);
    }
    nowPlayingDuration.textContent = formatTime(duration);
  }
  
  // Events
  store.subscribe('currentTrack', updateTrackInfo);
  store.subscribe('isPlaying', updatePlayState);
  
  window.addEventListener('vault:timeupdate', (e) => {
    const { currentTime, duration, progress } = e.detail;
    updateProgress(currentTime, duration, progress);
  });
  
  window.addEventListener('vault:track-changed', (e) => {
    updateTrackInfo(e.detail.item);
  });
  
  miniPlayBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'playPause' } }));
  });
  
  miniPrevBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'prev' } }));
  });
  
  miniNextBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'next' } }));
  });
  
  // The expand button, or the track itself (cover + title), opens Now Playing.
  miniExpandBtn.addEventListener('click', () => {
    nowPlaying.classList.add('active');
  });
  document.getElementById('mini-open')?.addEventListener('click', () => {
    nowPlaying.classList.add('active');
  });

  const downloadCurrent = () => {
    const item = store.get('currentTrack');
    if (!item) { toast.info('Nothing is playing yet'); return; }
    if (api.downloadItemFile(item)) toast.success(`Downloading "${item.title}"`);
  };
  npDownloadBtn?.addEventListener('click', downloadCurrent);

  if (miniVolume) {
    miniVolume.value = store.get('volume') ?? 0.8;
    miniVolume.addEventListener('input', (e) => {
      const vol = parseFloat(e.target.value);
      store.set('volume', vol, true);
      store.set('isMuted', vol === 0);
      syncMuteIcon();
    });
  }
  if (miniMuteBtn) {
    miniMuteBtn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'mute' } }));
      syncMuteIcon();
    });
  }
  store.subscribe('volume', (vol) => {
    if (miniVolume && document.activeElement !== miniVolume) miniVolume.value = vol;
    syncMuteIcon();
  });
  store.subscribe('isMuted', syncMuteIcon);
  
  nowPlayingClose.addEventListener('click', () => {
    nowPlaying.classList.remove('active');
  });
  
  npPlayBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'playPause' } }));
  });
  
  npPrevBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'prev' } }));
  });
  
  npNextBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'next' } }));
  });
  
  npShuffleBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'shuffle' } }));
  });
  
  npRepeatBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'repeat' } }));
  });
  
  // Seeking from the slider: see attachSeekPreview above (seeks on release).
  
  // Shuffle / repeat glyphs come from the shared icon set (utils/icons.js) —
  // the accent-coloured "on" state is the only player-specific part.
  function updateShuffleUI(shuffle) {
    if (!npShuffleBtn) return;
    setIcon(npShuffleBtn, 'shuffle', { size: 18 });
    npShuffleBtn.style.color = shuffle ? 'var(--accent)' : '';
  }

  function updateRepeatUI(repeat) {
    if (!npRepeatBtn) return;
    setIcon(npRepeatBtn, repeat === 'one' ? 'repeat-1' : 'repeat', { size: 18 });
    npRepeatBtn.style.color = repeat !== 'off' ? 'var(--accent)' : '';
    npRepeatBtn.style.opacity = repeat === 'off' ? '0.5' : '1';
  }

  // Subscribe to store changes so UI stays in sync from any source (click, keyboard, etc.)
  store.subscribe('shuffle', updateShuffleUI);
  store.subscribe('repeat', updateRepeatUI);

  // Initial state
  const currentTrack = store.get('currentTrack');
  if (currentTrack) updateTrackInfo(currentTrack);
  updatePlayState(store.get('isPlaying'));
  updateShuffleUI(store.get('shuffle'));
  updateRepeatUI(store.get('repeat'));
  syncMuteIcon();
}

let visualizerRaf = null;
let visualizerStarted = false;

function initVisualizer() {
  const visualizerEl = document.getElementById('visualizer');
  if (!visualizerEl) return;

  if (!visualizerEl.childElementCount) {
    for (let i = 0; i < 32; i++) {
      const bar = document.createElement('div');
      bar.className = 'visualizer-bar';
      bar.style.height = '4px';
      visualizerEl.appendChild(bar);
    }
  }

  if (visualizerStarted) return;
  visualizerStarted = true;

  const bars = visualizerEl.querySelectorAll('.visualizer-bar');
  let buf = new Uint8Array(128);

  function animate() {
    visualizerRaf = requestAnimationFrame(animate);
    const nowPlaying = document.getElementById('now-playing');
    if (!nowPlaying || !nowPlaying.classList.contains('active')) return;
    // Audio is only routed through Web Audio on demand (see audioPlayer.js);
    // ask for the analyser while Now Playing is visible.
    window.VAULT_AUDIO?.useAnalyser?.();
    const analyser = window.VAULT_AUDIO?.getAnalyser();
    if (!analyser) return;
    if (buf.length !== analyser.frequencyBinCount) buf = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(buf);
    bars.forEach((bar, idx) => {
      const value = buf[idx * 2] || 0;
      const height = Math.max(4, (value / 255) * 60);
      bar.style.height = `${height}px`;
      bar.style.opacity = String(0.5 + (value / 255) * 0.5);
    });
  }

  animate();
}
