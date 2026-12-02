const express = require('express');
const router = express.Router();
const fs = require('fs-extra');
const path = require('path');
const paths = require('../utils/paths');
const mime = require('mime-types');
const libraryService = require('../services/library');
const metadataService = require('../services/metadata');
const thumbnailService = require('../services/thumbnail');
const extrasService = require('../services/extras');
const transcodePlan = require('../services/transcodePlan');
const events = require('../services/events');
const logger = require('../utils/logger');
// Shared Range-aware streaming helper (moved to utils so the transcode cache
// route can reuse it — F-16).
const { sendFileWithRange, pipeFile } = require('../utils/fileUtils');
const { itemParam, blockRestricted, visibleItems } = require('../middleware/profileAccess');
const { isAdminProfile, requireAdmin } = require('../middleware/requireAdmin');
const { srtToVtt, assToVtt } = require('../utils/subtitleConvert');

// Age-limited profiles can't open or stream items above their limit.
router.param('id', itemParam);

// Download the original file as an attachment. This is the remote-access
// path: when the UI is hosted elsewhere (GitHub Pages / a tunnel) the plain
// stream URL just plays in the browser, whereas Content-Disposition makes
// the browser save the file. Auth accepts ?token= like the stream route, so
// a plain <a> click works cross-origin without custom headers.
router.get('/download/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (!item.path || !fs.existsSync(item.path)) {
    return res.status(404).json({ error: 'File not found on disk' });
  }
  const fallback = `${item.title || 'vault-media'}${path.extname(item.path || '')}`;
  const filename = path.basename(item.filename || fallback).replace(/[\r\n"]/g, '');
  res.download(item.path, filename, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: 'Download failed' });
  });
});

router.get('/stream/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  if (!fs.existsSync(item.path)) {
    return res.status(404).json({ error: 'File not found on disk' });
  }

  // Update play count and history?
  // We'll let client explicitly POST to history

  sendFileWithRange(req, res, item.path);
});

router.get('/cover/:id', async (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  // Artwork priority: for music, coverArtPath is the primary album cover; for video, posterPath is primary.
  const poster = item.posterPath && fs.existsSync(item.posterPath) ? item.posterPath : null;
  const cover = item.coverArtPath && fs.existsSync(item.coverArtPath) ? item.coverArtPath : null;
  const source = req.query.kind === 'backdrop'
    ? (item.backdropPath && fs.existsSync(item.backdropPath) ? item.backdropPath : null) || cover || poster || item.thumbnailPath
    : (item.type === 'music' ? (cover || poster) : (poster || cover)) || (item.thumbnailPath && fs.existsSync(item.thumbnailPath) ? item.thumbnailPath : null);

  if (!source || !fs.existsSync(source)) {
    // Let the browser remember "no artwork" for a while: every card used to
    // re-request its missing cover on each render. Artwork changes bump the
    // item's updatedAt, which changes the (versioned) URL anyway.
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(404).json({ error: 'Cover not found' });
  }

  // `?size=` serves a resized copy so grids don't pull multi-megabyte art.
  const size = parseInt(req.query.size, 10);
  if (size && size > 0) {
    const resized = await thumbnailService.getOrGenerateResizedImage(source, item.id, Math.min(2048, size));
    if (resized) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      return pipeFile(resized, res);
    }
  }

  // sendFile adds ETag/Last-Modified and answers If-None-Match with 304 —
  // the old stream re-sent the full image on every `no-cache` revalidation.
  res.sendFile(path.resolve(source), {
    headers: { 'Content-Type': mime.lookup(source) || 'image/jpeg', 'Cache-Control': 'no-cache' },
    dotfiles: 'allow',
  }, (err) => {
    if (err && !res.headersSent) res.status(err.statusCode || 500).json({ error: 'Cover unavailable' });
  });
});

// Poster / backdrop / trailer / extras for the detail hero.
router.get('/artwork/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  res.json({
    poster: item.posterPath ? `/api/media/cover/${item.id}` : (item.thumbnailPath ? `/api/media/thumbnail/${item.id}` : null),
    backdrop: item.backdropPath ? `/api/media/cover/${item.id}?kind=backdrop` : (item.thumbnailPath ? `/api/media/thumbnail/${item.id}` : null),
    trailer: item.trailerPath ? `/api/media/trailer/${item.id}` : null,
    extras: (item.extras || []).map((extra, index) => ({
      title: extra.title,
      kind: extra.kind,
      url: `/api/media/extra/${item.id}/${index}`,
    })),
  });
});

router.get('/trailer/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item?.trailerPath || !fs.existsSync(item.trailerPath)) {
    return res.status(404).json({ error: 'No trailer for this item' });
  }
  return require('../utils/fileUtils').sendFileWithRange(req, res, item.trailerPath);
});

router.get('/extra/:id/:index', (req, res) => {
  const item = libraryService.getById(req.params.id);
  const extra = item?.extras?.[parseInt(req.params.index, 10)];
  if (!extra || !fs.existsSync(extra.path)) return res.status(404).json({ error: 'Extra not found' });
  return require('../utils/fileUtils').sendFileWithRange(req, res, extra.path);
});

router.get('/thumbnail/:id', async (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  let thumbPath = item.thumbnailPath;

  if (!thumbPath || !fs.existsSync(thumbPath)) {
    // Try to generate on demand for video
    if (item.type === 'movie' || item.type === 'video') {
      const time = req.query.time ? parseFloat(req.query.time) : null;
      if (time !== null && !isNaN(time)) {
        const outputPath = paths.cacheDir('thumbnails', `${item.id}_t${time}.jpg`);
        if (fs.existsSync(outputPath)) {
          thumbPath = outputPath;
        } else {
          thumbPath = await thumbnailService.generateThumbnailAtTime(item.path, outputPath, time);
        }
      } else {
        thumbPath = await thumbnailService.getOrGenerateThumbnail(item.path, item.id);
      }
    }
  }

  if (thumbPath && fs.existsSync(thumbPath)) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    pipeFile(thumbPath, res);
  } else {
    res.status(404).json({ error: 'Thumbnail not found' });
  }
});

// Trickplay storyboards for scrub previews.
router.get('/trickplay/:id', (req, res) => {
  const manifest = thumbnailService.getTrickplayManifest(req.params.id);
  if (!manifest) return res.status(404).json({ error: 'No trickplay for this item' });
  res.json({
    ...manifest,
    sheets: Array.from({ length: manifest.sheets }, (_, i) => `/api/media/trickplay/${req.params.id}/${i}`),
  });
});

router.get('/trickplay/:id/:sheet', (req, res) => {
  const file = thumbnailService.getTrickplaySheetPath(req.params.id, parseInt(req.params.sheet, 10));
  if (!file) return res.status(404).json({ error: 'Sprite not found' });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  pipeFile(file, res);
});

// Lyrics for Now Playing: a sidecar Song.lrc / Song.txt next to the audio
// file (read fresh, so files added later work without a rescan), else the
// lyrics in the file's tags. See services/lyrics.js.
// Lyrics found online (LRCLIB), saved as Song.lrc / Song.txt next to the
// song. See services/lyricsOnline.js. Off until an admin turns it on.
const lyricsOnline = require('../services/lyricsOnline');

function lyricsError(res, err) {
  if (err instanceof lyricsOnline.SaveError) return res.status(err.status).json({ error: err.message, code: err.code });
  if (err instanceof lyricsOnline.LrclibError) return res.status(502).json({ error: err.message, code: 'LRCLIB_FAILED' });
  logger.warn(`[Lyrics] ${err.message}`);
  return res.status(500).json({ error: 'Saving the lyrics failed', code: 'LYRICS_SAVE_FAILED' });
}

// The whole library: start / follow / stop "find missing lyrics".
router.get('/lyrics-missing', requireAdmin, (req, res) => {
  res.json({ enabled: lyricsOnline.enabled(), ...lyricsOnline.jobStatus() });
});
router.post('/lyrics-missing', requireAdmin, (req, res) => {
  try {
    const songs = visibleItems(req, libraryService.getByType('music'));
    res.status(202).json(lyricsOnline.startFetchMissing(songs));
  } catch (err) {
    lyricsError(res, err);
  }
});
router.delete('/lyrics-missing', requireAdmin, (req, res) => {
  res.json(lyricsOnline.cancelFetchMissing());
});

// One song: candidates to pick from (title/artist/album can be corrected).
router.get('/lyrics/:id/online', async (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (!lyricsOnline.enabled()) {
    return res.json({ enabled: false, canEnable: isAdminProfile(req.profileId) && !req.accountId, candidates: [] });
  }
  const overrides = {};
  for (const key of ['title', 'artist', 'album']) {
    if (typeof req.query[key] === 'string') overrides[key] = req.query[key].slice(0, 200);
  }
  try {
    const { tags, candidates } = await lyricsOnline.findCandidates(item, overrides);
    res.json({ enabled: true, tags, candidates });
  } catch (err) {
    lyricsError(res, err);
  }
});

// One song: save the picked entry. `replace` swaps an existing lyrics file
// (kept as <file>.bak).
router.post('/lyrics/:id/online', blockRestricted, async (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (!lyricsOnline.enabled()) return res.status(409).json({ error: 'LRCLIB is switched off', code: 'PROVIDER_OFF' });
  try {
    const saved = await lyricsOnline.saveById(item, req.body?.lrclibId, { replace: req.body?.replace === true });
    const now = require('../services/lyrics').lyricsFor(item);
    logger.info(`[Lyrics] saved ${saved.synced ? 'synced' : 'plain'} lyrics for "${item.title}" (${saved.location})`);
    events.broadcast('lyrics:changed', { id: item.id });
    res.json({ id: item.id, location: saved.location, ...now });
  } catch (err) {
    lyricsError(res, err);
  }
});

router.get('/lyrics/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const { synced, lines, lyrics, source } = require('../services/lyrics').lyricsFor(item);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ id: item.id, synced, lyrics, lines, source });
});

// Chapters for the player timeline.
router.get('/chapters/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const markers = extrasService.getMarkers(item.id);
  res.json({
    chapters: (markers.chapters && markers.chapters.length) ? markers.chapters : (item.chapters || []),
    intro: markers.intro || extrasService.getSeriesMarkers(item.seriesKey)?.intro || null,
    outro: markers.outro || extrasService.getSeriesMarkers(item.seriesKey)?.outro || null,
    source: markers.source || (item.chapters?.length ? 'file' : null),
  });
});

// Playback plan: direct play vs transcode + why ("stats for nerds").
router.get('/plan/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  res.json(transcodePlan.plan(item, req.query.quality || 'auto'));
});

// Media sources (subtitles, audio tracks, quality ladder) for the player menus.
router.get('/sources/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  res.json({
    subtitles: (item.subtitles || []).map(s => ({
      id: s.id,
      label: s.label || s.language || 'Subtitle',
      language: s.language || 'unknown',
      forced: !!s.forced,
      default: !!s.default,
      url: `/api/media/subtitle/${item.id}/${encodeURIComponent(s.id)}`,
    })),
    audio: item.audioTracks || [],
    qualities: transcodePlan.QUALITY_LADDER.filter(q => !q.height || q.height <= Math.max(1080, item.height || 1080)).map(q => q.name),
    hdr: !!item.hdr,
    fourK: !!item.fourK,
  });
});

router.get('/subtitle/:id/:subtitleId', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  let subtitleId = req.params.subtitleId;
  // Sanitize subtitleId to prevent path traversal — only allow safe chars, no .., no /
  if (typeof subtitleId !== 'string') return res.status(400).json({ error: 'Invalid subtitle id' });
  subtitleId = path.basename(subtitleId); // strip directory
  if (subtitleId.includes('..') || subtitleId.includes('/') || subtitleId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid subtitle id' });
  }
  // Only allow alphanumeric, dash, underscore, dot, space, parentheses
  if (!/^[\w\-\.\s\(\)\[\]]+$/.test(subtitleId) && !/^[\w\-]+\.(vtt|srt|ass|ssa)$/i.test(subtitleId)) {
    // Still allow if it's a simple id from metadata, but block traversal
    if (subtitleId.length > 255) return res.status(400).json({ error: 'Invalid subtitle id' });
  }

  let subtitlePath = null;
  // Only subtitle files are ever served from here. (The direct lookup below
  // used to hand out *any* file next to the media file — .nfo files, other
  // videos, stray notes — as text/plain.)
  const SUBTITLE_EXT = /\.(vtt|srt|ass|ssa)$/i;
  // "Inside dir" with a separator, so /media/Movie doesn't also allow
  // /media/Movie2/…
  const inside = (file, dir) => {
    const base = path.resolve(dir);
    const resolved = path.resolve(file);
    return resolved.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
  };

  if (item.subtitles && Array.isArray(item.subtitles)) {
    // Exact id or file name (a substring match let "a" pick any subtitle).
    const sub = item.subtitles.find(s => s.id === subtitleId || (s.path && path.basename(s.path) === subtitleId));
    if (sub && sub.path) {
      // Ensure subtitle path is inside same directory as media file (prevent traversal)
      const mediaDir = path.dirname(item.path);
      if (SUBTITLE_EXT.test(sub.path) && (inside(sub.path, mediaDir) || inside(sub.path, paths.CACHE_DIR))) {
        subtitlePath = sub.path;
      }
    }
  }

  // Also try to find by direct file lookup (only in media dir)
  if (!subtitlePath) {
    const dir = path.dirname(item.path);
    const base = path.basename(item.path, path.extname(item.path));
    const possible = [
      path.join(dir, `${base}.vtt`),
      path.join(dir, `${base}.srt`),
      path.join(dir, `${base}.ass`),
      path.join(dir, `${base}.ssa`),
      path.join(dir, subtitleId),
    ];
    for (const p of possible) {
      // Must be a subtitle file inside the media dir
      if (!SUBTITLE_EXT.test(p) || !inside(p, dir)) continue;
      if (fs.existsSync(p)) {
        subtitlePath = p;
        break;
      }
    }
  }

  if (!subtitlePath || !fs.existsSync(subtitlePath)) {
    return res.status(404).json({ error: 'Subtitle not found' });
  }

  const ext = path.extname(subtitlePath).toLowerCase();

  if (ext === '.vtt') {
    res.setHeader('Content-Type', 'text/vtt');
    pipeFile(subtitlePath, res);
  } else {
    // SRT and ASS/SSA are converted to WebVTT, the only format browsers play.
    try {
      const content = fs.readFileSync(subtitlePath, 'utf-8');
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.send(ext === '.srt' ? srtToVtt(content) : assToVtt(content));
    } catch (err) {
      logger.warn(`Subtitle conversion failed for ${item.id}: ${err.message}`);
      res.status(500).json({ error: 'Failed to convert subtitle' });
    }
  }
});


router.get('/info/:id', async (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  try {
    let probeData = null;
    if (item.type === 'music') {
      // Already have metadata
      probeData = {
        codec: item.codec,
        bitrate: item.bitrate,
        sampleRate: item.sampleRate,
        duration: item.duration,
        fileSize: item.fileSize,
        title: item.title,
        artist: item.artist,
        album: item.album,
      };
    } else {
      probeData = await metadataService.probeVideo(item.path);
      probeData.fileSize = item.fileSize;
      probeData.title = item.title;
    }
    // Where the file sits on the server's disk is for admins only.
    if (isAdminProfile(req.profileId)) probeData.filePath = item.path;
    else delete probeData.filePath;

    res.json(probeData);
  } catch (err) {
    logger.warn(`Media info failed for ${item.id}: ${err.message}`);
    // ffprobe's message includes the file path.
    res.status(500).json({ error: 'Failed to get media info', ...(isAdminProfile(req.profileId) ? { details: err.message } : {}) });
  }
});

router.get('/subtitles/:id', (req, res) => {
  const item = libraryService.getById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  res.json({ subtitles: item.subtitles || [] });
});

module.exports = router;
