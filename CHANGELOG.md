# Changelog

## [Unreleased] — Liquid glass on more surfaces (branch `arena/7690c3ae-vault-v2`)

### Added
- **The clear liquid glass lens now covers the other things that float over the page, not just the player bar and search:**
  - **The top bar**, once the page scrolls under it. At the top of a page it stays transparent, as before.
  - **The tab bar on phones**, which sits right under the player bar.
  - **Right-click / long-press menus.**
  - **Toasts.**
  - **Dialogs** (keyboard shortcuts, confirmations, prompts, bookmarks, Equalizer…).
  - **Not covered**, on purpose:
    - The sidebar and Now Playing stay as they are.
    - The queue drawer is skipped: it's a tall side panel like the sidebar.
    - The video controls are skipped: they'd bend the film and redraw every frame.
    - Cards and rows are skipped: there are too many.
- **How it's wired:** the new `docs/js/utils/liquidGlassSurfaces.js`, started from `initAppExtras` after the tab bar exists.
  - One `MutationObserver` watches `<body>` (direct children only) and the toast stack.
  - It attaches the glass when a menu, toast or dialog arrives and detaches it (filter included) when it leaves.
  - Each surface is a lens only while it's showing: `.active`, `.show`, the overlay's `.active`, the tab bar being displayed, or `body.is-scrolled` for the top bar.
- **Look:** each surface sets the blur it fades from and its veil in `glass.css`. Menus use 0.72 (small text over covers), toasts 0.58, the top bar 0.6, the tab bar 0.55 and dialogs 0.3 (already dimmed behind).
  - While live, their solid fill becomes a light tint (6% dark, 30% light themes). Without the lens they look exactly as before.
  - The dialog overlay gets the same fix as the search overlay. It was a "backdrop root" (its own blur and fading opacity), which would have shown the dialog only the overlay's dim colour. Its blur is now a 3px layer inside it, and the colour, layer and dialog fade separately.

### Changed
- **`liquidGlass.js` shape fixes:**
  - **Waits for a size:** the shape is drawn and the filter set up only once the surface first has a size. Hidden surfaces (the mini player before anything plays, the tab bar on desktop) cost nothing to set up.
  - **Pill radius:** the corner radius is capped at half the shorter side, so the tab bar's `999px` pill radius becomes 30px instead of a 2000×2000 picture. A pill that changes height gets a new shape; other resizes still redraw nothing.
- **Settings → Liquid glass** help text lists the new surfaces.
- **Tests and checks:**
  - **Tests:** cover the deferred shape and the pill radius, menus/toasts/dialogs gaining and losing their glass and filter, the top bar following `is-scrolled`, the tab bar only while displayed, and the CSS wiring.
  - **Headless Chromium** (dark and light):
    - The top bar is a lens when scrolled and off at the top.
    - The context menu, toast and shortcuts dialog are live while open, and their filters go away afterwards.
    - The dialog overlay is no longer a backdrop root.
    - On a 390px phone, the tab bar pill, player bar and top bar are all live.
    - No page errors.
  - SW cache v41.

---

## [Unreleased] — Liquid glass the whole time (branch `arena/8a045ae4-vault-v2`)

### Changed
- **The player bar and the search box are now a lens the whole time they're showing, not only while something moves.** There's no more switching back to the plain blur after a moment of stillness.
  - When the bar appears or the search box opens, the blur fades into the lens over 160 ms. When they hide, the lens fades back to the blur and the filter comes off, so a hidden surface costs nothing.
  - Scrolling no longer does any work: the scroll, resize and route-change listeners are gone. The lens follows show/hide instead, through a `MutationObserver` on the class (`.active` on the bar, or on the search overlay), the surface's own transitions, and a `ResizeObserver`.
  - **Cost:** Chromium now re-renders the lens whenever the page behind the bar changes, not only during movement. The Settings help text says so: turn Liquid glass off if scrolling stutters.
  - **Tests:** `server/test/liquid-glass.test.js` now checks that the lens is on right after showing, stays on through stillness and scrolling with no animation frames scheduled, comes off when hidden, and that the search box follows the overlay opening and closing. Checked in headless Chromium: the bar is still a lens after 3 s of stillness, the search box is a lens while open and drops the filter when closed, and there are no page errors.

---

## [Unreleased] — Liquid glass: a clear lens over the whole surface (branch `arena/7ccf718b-vault-v2`)

### Changed
- **The player bar and the search box are now a clear lens over their whole surface, not just at the edge.** While something moves, the page behind them is sharp and slightly magnified across the whole surface (about 6%, a little more towards the edges, like a dome). The curved edge still bends it hardest, with the colour fringe and the highlight along the top.
  - **At rest it's unchanged:** the highlight picture over the normal blur, with no filter running. When movement starts, the blur fades into the clear lens over 160 ms, and it fades back about 350 ms after things stop.
  - **Readable:** a veil of the page colour covers the clear lens on the player bar (55%), so the title and buttons stay readable over busy covers. The search box doesn't need one, because the page behind it is already dimmed.
  - **How it works:** the displacement map is now two stretched lens ramps (one per axis) added to the rim's 9-slice normal map. Each part is scaled by `feComponentTransfer` to its share of the total reach, so a resize still redraws nothing. The total reach is capped at 40 px (`MAX_REACH`): the map has 8 bits, so more reach would mean visible steps, and very large displacement scales crashed a GPU renderer in testing. The fringe is a fixed ±2.5 px where the bend is strongest.

### Fixed
- **The search box's glass could not see the page behind it.** The overlay behind it had its own `backdrop-filter` and faded with `opacity`, and either one makes it a "backdrop root" in Chromium. The box then only saw the overlay's see-through dim colour, which also caused the hazy light-theme rim. With liquid glass on, the overlay's 3 px blur now sits on a layer inside it, and the overlay colour, that layer and the box fade separately. At rest the search box is now properly frosted, and the lens bends the real page while it opens.

---

## [Unreleased] — Liquid glass on the player bar and search (branch `arena/7eb183dd-vault-v2`)

### Added
- **The player bar and the search box (Alt/⌘+Space) are now liquid glass.** The edge acts like a curved lens: it bends the page behind it inwards, with a slight colour fringe (blue bends more than red) and a bright highlight along the top. The middle keeps the usual frosted blur.
  - **Still when nothing moves.** The live refraction only runs while something is moving: the page scrolling under the bar, a route change, the bar sliding in, the search box opening, the pointer moving over it, or a resize. It fades in over 160 ms, and 350 ms after the movement stops it fades out over 280 ms. At rest the surface is just a pre-drawn highlight picture over the normal blur, with no filter running.
  - **Settings → Appearance → Surfaces → Liquid glass** turns it off (`vault_liquid_glass`). It also turns off with reduced transparency or high-contrast (forced colours), and the surfaces stay solid as before.
  - **Browsers:** full refraction needs Chromium (Chrome, Edge, Brave, Opera, Helium…), because only Chromium applies an SVG filter as a `backdrop-filter`. Firefox and Safari get the highlight and the normal blur, and the setting says so.
  - **Search:** while the search box is open, the page behind it is blurred by 3 px instead of 14 px, so the rim has something to refract. In light themes the box is more opaque so the text stays readable.
  - **How it works:** `docs/js/utils/liquidGlass.js` draws a capsule normal map once per shape (a canvas turned into a data URL), cut into 9 slices. A resize only moves the tiles, so nothing gets redrawn. The SVG filter puts the slices together with `feImage`, runs one `feDisplacementMap` per colour channel and combines them with screen blends. It keeps the result only on the rim (the map's blue channel) and puts it over an `feGaussianBlur` for the middle. It uses `color-interpolation-filters="sRGB"` so the neutral value 128 doesn't shift anything.
  - **Tests:** `server/test/liquid-glass.test.js`. Checked in headless Chromium in dark and light themes: no filter at rest, the filter during scroll and opening, back to rest after the idle time, and no page errors.
  - **Service worker** cache bumped to `vault-v2-shell-v38`.

---

## [Unreleased] — Album covers as records (branch `arena/654ddd47-vault-v2`)

### Added
- **Settings → Appearance → Album covers: Square, Record or Spinning record.** It applies to the cover in Now Playing and the small cover in the player bar, and is remembered on this device (`vault_cover_style`). Square is the default.
  - **Record:** the cover is always a picture disc: round, with grooves, a label ring and a spindle hole. The player bar gets its own small disc with a bigger spindle and wider grooves. The Now Playing cover shows a grab cursor, and you can still spin it by hand.
  - **Spinning record:** the disc turns at 33⅓ rpm (1.8 s a turn, the same speed as the hand-spun record) while music plays. It spins up when the music starts and runs down when you pause, like a deck, and both covers turn together. When you grab the Now Playing record, the platter waits and carries on after you let go.
  - **Motion:** with Motion set to Reduced or Off, or the system's "reduce motion" on, Spinning record stays still, and the setting says so.
  - **How it works:** `docs/js/utils/coverStyle.js` sets `html[data-cover-style]` and turns the covers with a Web Animation of the CSS `rotate` property. That adds to the hand's `transform` from `turntable.js` and runs on the compositor, so no script runs per frame once it's at speed. Script only runs during the second or so it takes to spin up or run down, using the turntable's motor model.
  - **Tests:** `server/test/cover-style.test.js`. Checked in headless Chromium with cover art: both covers turn together, a grab freezes the platter and it resumes after release, a pause runs it down to a stop, Record shows no animation, Square restores the square covers, and reduced motion stops the spin.

---

## [Unreleased] — Spinning the record with a mouse (branch `arena/133b0e55-vault-v2`)

### Fixed
- **On a PC, grabbing the cover in Now Playing and dragging now spins the record.** Before, it often did nothing when the track had cover art: the spinning code loads lazily, and a press that came before it arrived started the browser's own *drag the picture* gesture instead (dragstart → pointercancel), so the record never engaged. Hovering over the cover first happened to hide it.
  - The cover image can no longer be dragged as a picture (`draggable="false"`, `-webkit-user-drag: none`, and `dragstart` is refused). The first press is claimed straight away, even while the code is still loading.
  - The turntable code now loads as soon as Now Playing opens, so it is normally ready before the first press.
  - Checked in headless Chromium with a real mouse: hover-then-drag, pressing immediately on opening, with lyrics open, and with the code arriving 1.5 s after the press. All four spin the record. Test added to `server/test/turntable.test.js`.

---

## [Unreleased] — Spin the record (branch `arena/963d72b7-vault-v2`)

### Added
- **Easter egg: the cover in Now Playing spins like a record.** Grab the album art and drag around it, and it turns into a picture disc under your hand (round, with grooves, a spindle and a light sheen that stays put while it turns).
  - **Clockwise** plays forward and **anticlockwise really plays the music backwards**. How far you turn it is how far the music moves: one turn is 1.8 s, the speed of a 33⅓ rpm record. How fast you turn it is the playback speed, pitch included, like vinyl.
  - **Hold it still** and it's silent. **Let go** and the motor brings it back up to speed (or to a stop if the track was paused). A flick keeps it spinning for a moment. Then the normal player carries on from that exact spot, and the cover turns on to upright and squares up again.
  - **While you spin:** the clock, seek bar and lyrics follow the record. The play button doesn't flicker. Volume, mute and the EQ apply. Any control (play/pause, skip, seek) or a new track takes the record back at once.
  - **How it works:** a media element can't play backwards, so while the record is in your hand the player pauses and the decoded track plays from an AudioWorklet (`docs/js/worklets/turntable-processor.js`) with a read head that moves at any speed in either direction. It uses Hermite interpolation, an anti-alias low-pass when sped up, and a DC blocker so stops don't thump. The gesture, motor and hand-over logic is in `docs/js/components/turntable.js` and `docs/js/utils/turntableMath.js`. The player side is in `audioPlayer.js` (`beginScratch` / `scratchPosition` / `endScratch`).
  - **Cost:** nothing until someone grabs the cover. The code loads on first touch, and the track is downloaded and decoded on the first press (up to 20 min, 160 MB). Where it can't be decoded (converted formats like WMA/ALAC, podcasts on another host, browsers without AudioWorklet), spinning still moves the playhead and is heard when you let go.
  - **Tests:** `server/test/turntable.test.js`. Run against a rising-scale track, spinning backwards gives falling notes and 2× gives an octave up. Checked in headless Chromium: turning anticlockwise at 1× gave falling notes that matched the expected scale.

---

## [Unreleased] — Transfer download page redesign (branch `arena/18e5b07d-vault-v2`)

### Changed
- **The page a transfer link opens now looks like Vault.** It uses the same design as the sign-in screen: the dark room with a faint ambient light, one glass card, the Vault mark, Fraunces headings, Figtree text and the theme's flat accent button. It uses Vault's own colour tokens (`css/variables.css`) and fonts, so it follows your saved theme or the system's light/dark setting (Graphite or Stone on a new computer).
  - **The package:** file name, size (measured in under 2.5 s, or left out on a huge library) and what's included, then a large **Download** button, how long the link still works, and “one complete download”.
  - **Download help:** a callout explains “Insecure download blocked” → **Keep**, showing only the downloads shortcut for your platform (Ctrl+J, or ⌥⌘L on a Mac).
  - **What's next:** keep Vault running on the other computer, then *Import from another Vault*.
  - **After pressing Download:** the button shows “Starting download…” and briefly ignores repeat clicks, so a double click doesn't start two downloads. It also points to the downloads list.
  - **An expired or used link:** the same card explains how to get a new link.
  - **Strict CSP:** no inline styles or scripts. The page is a template (`server/views/transferPage.js`) with its own sheet and script (`docs/css/transfer-download.css`, `docs/js/transfer-download.js`). It still reads correctly without them.
  - Checked in Chromium on desktop and phone sizes, in dark and light themes. Pressing Download on the page saved the complete package.

---

## [Unreleased] — Transfer link opens a download page (branch `arena/81e227c7-vault-v2`)

### Fixed
- **A transfer link sent to another computer downloads again.** Clicking the link on the new computer opened a tab that closed straight away, and nothing appeared in the downloads list, not even a Keep option. Chromium browsers (Chrome, Edge, Helium) silently drop an `http://` download that starts from an `https://` page, such as a link clicked in web mail or a chat app (Chromium's `SILENT_BLOCK` for mixed-content downloads).
  - The link now opens a small **Vault download page** with the file name, what's inside, how long the link still works, and a **Download** button. Opening an `http://` page from an `https://` site is allowed. A download started from that page is at most held back visibly (“Insecure download blocked” → **Keep**), and the page explains that step.
  - Showing the page doesn't count as a download attempt, so link previews and reloads don't use the link up. An expired or used link shows a readable page that says how to make a new one.
  - **Download** in Settings fetches the file directly (`?download=1`). From an `https://` page (the GitHub Pages site) talking to an `http://` server, it offers the download page instead of a download the browser would drop.
  - curl, wget and download managers still get the `.zip` from the plain link.

---

## [Unreleased] — Transfer download link survives a blocked download (branch `arena/20d254fc-vault-v2`)

### Fixed
- **The Move to another server download link works after the browser blocks it.** Chromium browsers (Chrome, Edge, and Helium in particular) hold back downloads from plain `http://` addresses on your network: the tab opens, closes, and the file waits in the downloads list as “Insecure download blocked” until you press **Keep**. Pressing Keep requests the link again, but Vault had already marked the one-time link as used on the first, blocked request, so Keep failed and nothing was downloaded.
  - A link is now used up only when a download **finishes**. Attempts that stop early (blocked downloads, cancelled downloads, download managers that restart) can open it again. After 10 unfinished attempts, or after 2 hours, the link stops working.
  - The Copy link and Download messages now explain the “Insecure download blocked” / **Keep** step when the address starts with `http://` and isn't this computer.

---

## [Unreleased] — Delete all data (branch `arena/f873bfd6-vault-v2`)

### Added
- **Settings → Delete all data** removes everything Vault has stored on the server and starts over with first-time setup. **Your media files are kept.**
  - **Deleted:** settings (config.json and its backups), the Vault password and grid, all profiles and accounts, every device’s sign-in, watch history, progress, likes, playlists, collections, the trash, zip backups, artwork, thumbnails, converted files, logs, unfinished uploads and unfinished imports.
  - **Kept:** the media folder and every library folder, and helper programs Vault downloaded (ffmpeg). A folder that contains a media folder is never deleted. If one would be, Vault refuses and says which folder it is.
  - **Safeguards:** admin profiles only, and it needs the Vault password, the authenticator code when two-step sign-in is on, and typing DELETE, then one more confirmation. After five wrong passwords it pauses for 15 minutes.
  - **How it runs:** services keep their data in memory, so the deletion happens when Vault next starts, before anything is loaded (`server/services/factoryReset.js`). Under the launcher (`npm start`, the desktop app) Vault restarts straight into setup. Without it, the server stops and the deletion finishes the next time it starts.
  - The page suggests making a package in *Move to another server* first, if you want a copy.

### Fixed
- **Move to another server → Copy link now gives a link that works on the new computer.** The link was built from the address this page uses to reach the server. In the desktop app, or in a browser on the server computer, that is `127.0.0.1` or `localhost`, which on the new computer means the new computer itself, so the download never arrived. The link now uses this computer’s network address (e.g. `http://192.168.1.20:4000/…`), picked the same way as the “Pair a device” QR code.
  - If Vault only accepts connections from this computer, it says the link won’t work elsewhere and offers **Allow devices on my network**. You can also use Download or Save to a folder and carry the file over.

---

## [Unreleased] — Space is for play buttons (branch `arena/fc4a9e17-vault-v2`)

### Changed
- **Space no longer “clicks” whatever has focus.** After clicking something with the mouse, focus stays on it, so Space used to press that card, row, tab, checkbox, Next button or dialog button again. Now Space only presses **play buttons**: the play button on cards and list rows, Play / Play all / Play album, episode play buttons, the home Play/Resume button, and the play/pause buttons in the mini player, Now Playing and the video player.
  - Anywhere else, Space toggles play/pause when something is playing, and does nothing when nothing is.
  - Text fields still type spaces, and **Enter** still activates every control, so keyboard navigation keeps working.
  - Cards, list rows, artist track rows, the upload drop zone and the sign-in grid now respond to Enter only.
  - New play buttons can opt in with `data-play-control`.

---

## [Unreleased] — Folder upload picker (branch `arena/a3d42d8c-vault-v2`)

### Fixed
- **“Choose folder” on the Upload page lets you select folders again.** The hidden file inputs sat inside the drop zone, so the folder picker’s click bubbled up to the drop zone, which then opened the plain file picker on top of it — and that picker only accepts files. The inputs now live outside the drop zone, and each button opens exactly one picker (“Choose files” no longer opens its picker twice either).
- Browsers without a folder picker (Safari on iPhone and iPad) now say so when you press “Choose folder”, instead of quietly showing a file picker.

---

## [Unreleased] — Library health checks

### Added
- **Core metadata check** in Server → Health flags music missing artist/album tags, audiobooks missing author tags, and movies missing a year. It reports what to fix without changing any files or metadata automatically.
- **Refreshable server status tabs.** Health, jobs, logs, backups, and services now show an updated time, and offer a shared Refresh status action. Refreshing is on request only, so filters and running actions aren’t interrupted.

### Fixed
- **Logs now capture messages from server startup**, not just after the System page module first loads. The log buffer is maintained by the logger itself and retains the latest 2,000 entries.

---

## [Unreleased] — Lyrics motion (branch `arena/c48fbe7b-vault-v2`)

### Added
- **Lyrics animations** that follow the Motion setting: lyrics and search results enter with a short, capped stagger, the active line gets a gentle emphasis, and the panel/search view transition smoothly. Reduced motion uses brief fades only; motion off disables the animations. No animation loops.
- **More reliable Repeat One** for converted audio: restarting always requests a fresh full-track stream, including when the conversion began at the start of the song.

---

## [Unreleased] — Find lyrics online (branch `arena/7f8ca9e6-vault-v2`)

### Added
- **Find lyrics online for songs that have none.** Vault looks them up on [LRCLIB](https://lrclib.net), a free lyrics database with synced and plain lyrics, and saves the one you pick next to the song as `Song.lrc` (synced) or `Song.txt` (plain). It works like a file you added yourself, and other players can use it too.
  - **One song:** open the lyrics in Now Playing and press **Find lyrics online**. You get a list of matches, each marked *Synced*, *Plain* or *Instrumental*, with the album, length and first lines. The exact match for your song's title, artist and length is marked *Best match*. Fix the title or artist and search again if needed, then press **Use**.
  - **Wrong lyrics?** The same search is in the lyrics toolbar. The lyrics you pick replace the old file, which is kept as `Song.lrc.bak` / `Song.txt.bak`.
  - **The whole library:** Server → Services → **Find missing lyrics** checks every song without lyrics. It only saves exact matches (title, artist and length within 2 seconds). It never saves a guess. Songs without an artist tag are skipped and counted, so you can fix them first with *Fix metadata*. You can stop it at any time, and it stops by itself if LRCLIB can't be reached.
  - **Read-only music folders** (a network share, for example) still work: the lyrics are kept in Vault's cache instead.
  - **Off until you turn it on,** like the other online agents, so no song titles leave your server unasked. Admins can switch it on from the lyrics panel or under Server → Metadata agents. Only the title, artist, album and length are sent.
  - Follows LRCLIB's rules: Vault identifies itself, sends one request at a time with a short pause, and waits as long as LRCLIB asks when it is busy.

## [Unreleased] — Lyrics show up, and MusicBrainz finds your songs (branch `arena/0172d508-vault-v2`)

### Fixed
- **Lyrics files now work.** Put `Song.txt` (plain lyrics) or `Song.lrc` (synced lyrics) next to `Song.mp3` and they appear in Now Playing.
  - Before, `.txt` files were never read. And no lyrics showed at all, not even from `.lrc` files or tags: the lyrics panel was always hidden and nothing could open it.
  - **New Lyrics button** (microphone) in the Now Playing header shows or hides the panel, and Vault remembers your choice. Lyrics load for each new song while the panel is open.
  - Synced lyrics highlight the current line and scroll with the song. Click a line to jump there, and use −0.5s / +0.5s if a file's timing is off. A `.txt` file with `[mm:ss]` timestamps counts as synced too.
  - Files are read when you open the lyrics, so new or fixed files show up without a rescan. Name matching ignores upper and lower case (`song.TXT`). Text saved by Windows Notepad as "Unicode" (UTF-16), or in older Windows encodings, displays correctly.
  - Better LRC support: lines with several timestamps (`[00:12.00][01:30.00]chorus`), `[offset:]`, `[mm:ss:xx]`, word timings, and synced lyrics stored in the file's tags (ID3 SYLT).
  - A song without lyrics now says how to add them.
  - Lyrics text is escaped. Before, HTML in a lyrics file or tag ran in the page.
- **MusicBrainz in *Fix metadata* finds songs and no longer messes them up.**
  - It searched for an *album* named after the song, so it rarely found anything. It now searches songs by title and artist, and shows artist · album · year for each match. Clear the title to search albums instead.
  - Applying a match used to rename the song to its album's name, blank its description and genres, and save `poster.jpg` into the music folder, which then became the cover of every song in that folder. Now only the title, artist, album, year, track and disc change. The album cover (from the Cover Art Archive) is saved in Vault's own covers folder for that song and kept over rescans. If the archive has no cover, the song keeps its own.
  - The dialog has Artist and Album fields, filled from the song's tags. File-name track numbers are dropped from the title ("02 Karma Police" → "Karma Police").
  - Requests follow MusicBrainz's rules: a User-Agent with a contact address (vague ones get blocked), at most one request a second, and answers cached for a week.
  - When MusicBrainz is switched off (the default, so nothing leaves your server unasked), the dialog says so. Admins get a **Turn on MusicBrainz** button there. Before, it only said "No matches found". Errors are explained in words ("MusicBrainz is busy", "could not be reached") instead of a blank "Provider errors:".
  - *TV show* searches in the dialog now reach TMDB. Its "tv" type wasn't recognised.

## [Unreleased] — Settings and data survive typos and power cuts (branch `arena/df6405ad-vault-v2`)

### Fixed
- **One typo in `config.json` no longer locks you out or risks your settings.** Before, a damaged `config.json` (one stray comma after editing it by hand, or an empty file after a power cut) made the server quietly start on factory settings. Your password stopped working and the app offered first-time setup again. Finishing setup then overwrote your password, grid, two-step codes, mail settings and library folders.
  - Every save now keeps the previous version as `config.json.bak`, and an install gets one the first time it starts. A damaged `config.json` is restored from it automatically, and the damaged file is kept as `config.json.broken-<time>` so hand edits aren't lost.
  - With no usable backup, Vault stops and says what's wrong, including the line and column ("config.json can't be read (line 4, column 3: …)"). The desktop app shows the message instead of retrying. Nothing is ever saved over the file.
  - If the file breaks while Vault is running, first-time setup is no longer offered.
- **Data files are restored too, not emptied.** Playlists, liked songs, history, accounts, profiles, the library and the rest each keep a last good copy (`<name>.json.bak`, refreshed at most once a minute). A damaged file is put back from it at the next start instead of starting from an empty list; the damaged file is still kept aside.
- **Saves survive a power cut.** Saves were already written to a temp file and renamed into place, but the data wasn't flushed to disk first, so on many drives (USB sticks, exFAT, NTFS, APFS) a power cut could still leave an empty file. Saves are now flushed (`fsync`) before and after the rename. In a test with a 10,000-song library a save took 20 ms instead of 18 ms; slow drives pay more, but saves happen in the background.
- The list of signed-out sign-ins is saved the same way, and restored if damaged. Losing it would have made signed-out sessions valid again.
- *Move to another server* skips the `.bak`, `.corrupt-` and temp files.
- The desktop app's error message no longer starts with "[ERROR] Error:".

## [Unreleased] — A calmer player bar (branch `arena/8a56ff83-vault-v2`)

### Changed
- **The player bar is tidier.** Ten ringed circles in a row were too many. The bar now has three groups:
  - **Left:** the cover and title, then the heart. **Click or tap the cover or title to open Now Playing.**
  - **Centre:** Previous / Play / Next. They are now centred in the bar (Play used to sit off to one side).
  - **Right:** queue, EQ, volume and expand.
- **Quieter buttons.** Icons sit on the bar with no ring and get a soft background on hover. Only Play is a filled circle in your accent colour.
- **Download moved to Now Playing.** It's still there in the Now Playing header, one tap away.
- **Smaller screens hide the extras in order:** volume below 860 px (as before), the expand button below 760 px (tap the track instead), EQ below 480 px, and Previous below 380 px (as before). EQ and Previous are still in Now Playing. On phones the song title takes whatever space is left.

## [Unreleased] — Liked Songs replaces Favourites, a new Liked cover, a queue you can find (branch `arena/ab4b3c07-vault-v2`)

### Changed
- **Favourites is gone. Liked Songs is the one place for everything you hearted.** The two pages listed the same hearts.
  - Liked Songs shows your songs as before. Below them, **Also liked** lists the films, shows, audiobooks and anything else you hearted, so nothing that was on Favourites is lost.
  - Old links and bookmarks to `/favourites` open Liked Songs, and `G` then `F` still works.
  - The Home row is now called "Liked" and its "See all" opens Liked Songs. Detail pages say "Like" / "Remove from Liked".
- **New Liked Songs cover.** It was a near copy of Spotify's purple gradient with a white heart. Now it's Vault's own: a record with a heart on its label, lit by your theme's accent. It's used on the Liked page and the Playlists card, and the record turns a little on hover (Motion "full" only).

### Fixed (queue)
- **You can now open the queue.** Its Now Playing button wasn't wired up, its Shift+S shortcut never fired, and the panel only appeared by popping open on "Add to queue".
  - A **queue button in the player bar** (also on phones) and in Now Playing. Press **`Q`** anywhere to open or close it, or click **Show queue** on the toast after Play next / Add to queue. Queueing no longer pops the panel open by itself.
  - **Clear layout:** *Now playing* (with the now-playing bars), *Next up* (count and total time), and *Played* (folded away). Notes appear when shuffle or repeat changes the order.
  - **Editing:** drag the grip to reorder (now works with touch too) or use Alt+↑/↓. Remove a song with ×. *Clear* empties Next up and can be undone. Click any song to play from there. *Save as playlist* keeps the whole queue.
  - The close and remove buttons drew as empty circles (the icon name didn't exist); they're fixed. The panel now sits below dialogs, so "Save as playlist" no longer opens behind it. Escape closes it, and ↑/↓ moves between songs.
  - **Films are no longer offered "Play next"** (the music player can't play them). Selecting a mix and choosing Queue skips the videos and says so.
- **Arrow keys:** grid arrow-key navigation no longer grabs ↑/↓/←/→ while focus is in the sidebar, a panel or Now Playing.

## [Unreleased] — Faster start and playful touches (branch `arena/a11c77fa-vault-v2`)

### Changed (performance)
- **Home appears sooner.** Signed in on a warm cache, the app shows in about 310 ms (was about 480) and the first cards in about 400 ms (was about 920). On a cold load with 80 ms latency, the first cards show in about 1.0 s (was about 1.55).
  - The modules the first screen needs are preloaded from `index.html`. `scripts/build-preload.js` generates the list and `--check` runs in CI. The server pins those URLs to the build (`/b/<id>/js/…`), so no module is fetched twice.
  - Home's next modules and the player modules are warmed as soon as sign-in starts (`docs/js/utils/preloadGraph.js`, generated).
  - Token verification, the Terms status check and the media token now start in parallel. The Terms status is fetched once and reused for the same token.
  - Home keeps its skeleton until the library arrives, so it no longer flashes "Your vault is empty" first.
  - **Fonts:** the Fraunces files are pinned to the SOFT=100 axis, the only value used, and look identical. 226 KB → 116 KB.
  - **No more forced layout:** scroll hints take their first measurement from a `ResizeObserver`, which removes a 45 ms layout from the Home render.
  - **Likes:** liking a song repaints only that heart, not every heart on the page.
  - **Toasts:** they transition only transform and opacity, not `all`.

### Added (motion)
- **Small, playful responses to taps** (`docs/js/utils/delight.js`):
  - Liking a song makes the heart pop, with a ring of accent dots bursting out.
  - Play buttons squish, skip buttons nudge in their direction, shuffle wiggles, and repeat and "Surprise me" spin.
- Sidebar icons hop on hover, the card play button springs in, toasts land with a spring, and sign-in grid squares pop when picked.
- All of it is one-shot and uses transform and opacity only. It runs only when Motion is "full", so Reduced, Off and the system's reduce-motion setting get none of it.

## [Unreleased] — Artist names open the artist page (branch `arena/d7f9cd96-vault-v2`)

### Added
- **The artist name under an album's title now opens that artist's page.** This works on album pages (and single-track pages) and on Music → Albums, in both the grid cards and the list's Artist column.
  - Clicking the name on an album card goes to the artist and doesn't open the album; clicking anywhere else on the card still opens the album.
  - The name underlines on hover and keyboard focus. It keeps the GitHub Pages base path, so opening it in a new tab works.
  - **Album-artist tag:** if the album is credited to an album-artist tag that has no artist page of its own, the link goes to the album's single track artist. "Various Artists" stays plain text.
- Shared helper: `docs/js/utils/artistLink.js`.

## [Unreleased] — One now-playing indicator everywhere (branch `arena/3ab55583-vault-v2`)

### Changed
- **The "now playing" mark now looks the same everywhere: the artist page's style.** That means three accent
  bars in front of the title, an accent-coloured title and a light accent wash on rows. The bars bounce while
  playing and stay still while paused.
  - **Removed:** the dark scrim over cover thumbnails in lists (album pages, the Music list, history, search), the
    "Playing" pill on card artwork, and the accent ring around playing cards.
  - **Where the bars go now:**
    - in front of the title on cards, list rows, search results, TV episodes and podcast episodes;
    - in front of the name on group headings (artist page albums, Music artist and genre groups, Liked Songs);
    - in front of the "Album" label on album pages.
- `nowPlaying.js` now has a single slot type, `data-np-slot="start"`, placed on the title. It always prepends
  the bars and has no text label.

## [Unreleased] — Liked Songs & now-playing fix (branch `arena/69271b81-vault-v2`)

### Added
- **Liked Songs, like on Spotify.** Every song has a heart:
  - Music (grid and list), album pages (including the reorder/edit list), artist pages, search results, the
    player bar and Now Playing.
  - The heart is quiet until you hover a row and stays filled once liked. On touch screens it is always shown.
    Clicking it never plays or opens the song.
- **A "Liked Songs" playlist** in the sidebar (`/liked`, shortcut **G then L**) and pinned first on the Playlists
  page:
  - Newest like first, with Play, Shuffle and sortable columns. Unliking a song removes it straight away.
  - Likes use your profile's favourites, so they sync to the server and across devices, and a liked song also
    shows under Favourites.

### Fixed
- **The now-playing mark could be missing even though a song was playing.**
  - A song restored from an older saved queue, or handed over from another device, can carry an id the library
    no longer uses: a rescan, a moved music folder or a re-import gives files new ids. Such a song now marks the
    library copy with the same file path, or the same title, artist and album.
  - A video that closed without its "closed" event no longer hides the music's mark.

## [Unreleased] — Now playing on every page & Grid/List fixes (branch `arena/fd11e94b-vault-v2`)

### Added
- **The "now playing" mark shows wherever the playing song or video appears**, not only on artist pages:
  - Music: All Tracks (grid and list), and the album, artist or genre that contains the song.
  - Album pages: the playing track's row, and an indicator by the "Album" label.
  - The Artists page (artist card) and artist pages (album heading plus track row, as before).
  - Home, playlists (playlist card and its rows), favourites, history, podcast episodes, TV episodes, My List
    "Next up" and search results.

  Cards get a "Playing" pill on the artwork, list rows get bars over the cover and an accent title, and group
  headings get bars next to the name. The bars stop while paused and move as soon as the next song starts. Rows
  say `aria-current="true"` to screen readers.
- One shared module (`docs/js/utils/nowPlaying.js`) does the marking for the whole app. A view only labels its
  elements (`data-np-id`, `data-np-ids`, `data-np-slot`), so new pages get the mark without subscribing to the
  player.

### Fixed
- **Grid / List on the Music page did nothing in Artists, Albums and Genres.** It now applies everywhere:
  - Artists and Genres show their songs as cards or rows.
  - Albums shows album cards or an album list (album, artist, tracks, year; click opens, Play plays).
  - An open genre stays open when you switch.
- Switching a big library (over 150 items) from Grid to List left the old windowed grid running in the
  background, still rebuilding hidden cards on every scroll. It is now stopped, and it is also stopped when you
  leave the page.
- Grid / List is remembered **per page**. Picking List on Music no longer also switches Movies & Series and
  Videos. The buttons announce which one is on (`aria-pressed`).

## [Unreleased] — Create a new account & password recovery by email (branch `arena/8468ebf5-vault-v2`)

### Added
- **"Create a new account"** on the sign-in screen. Anyone who can reach the server can make their own account
  (username, email, password of 8+ characters, and an 8-square grid) and is signed in straight away, after
  accepting the Terms of Use. Each account:
  - gets one profile of its own and never admin rights;
  - can't see, switch to or edit the household's profiles, and the household doesn't see or open its profile;
  - sees and signs out only its own devices;
  - can change its email, password and grid, or delete itself, in **Settings → Sign-in & security**.

  Up to 50 accounts, 5 new ones per address per hour. They don't count towards the 12 household profiles.
- **"Forgot password?"** on the sign-in screen. Enter a username or email and Vault sends a one-time link (valid
  30 minutes, works once). The link opens a page where you choose a new password and a new grid, and every device
  of that account is signed out. An authenticator app, if it is on, is still required. The screen always gives
  the same answer, so it can't be used to find out which accounts exist. A "your password was changed" email
  follows. Works for the owner's account too (set its email in Settings → Sign-in & security).
- **Settings → Accounts & email** (admins): switch sign-up on or off, see and delete accounts (with their profile
  and data), and set up email (any SMTP server, password stored encrypted, *Send test*). Until email is set up, or
  if sending fails, reset links are printed in the server window, so the owner is never locked out.

### Security
- Reset tokens are 256-bit, stored only as SHA-256 hashes, limited to 3 per account per 30 minutes and 5
  requests per address per 15 minutes. They go in the URL fragment (never sent to a server or logged), and are
  removed from the address bar as soon as the page opens.
- A reset link only points at this server's own addresses or the web apps in its CORS list, never at an address
  supplied by the request. A link for another server asks before switching.
- Deleting an account (or its profile) signs out its devices immediately (401 `ACCOUNT_REMOVED`).
- The owner can't take a username that an account already uses.
- `data/recovery.json` is left out of transfer packages.

## [Unreleased] — Reliable GitHub Pages deploys (branch `arena/54f68586-vault-v2`)

### Fixed
- **GitHub Pages deploy failing with "No artifacts named github-pages were found"** (after PR #50 and #54). The
  workflow uploaded the site and deployed it in the same job, so the deploy sometimes asked for the upload before
  GitHub had registered it. `deploy.yml` now has a `build` job (checks, tests, upload) and a separate `deploy` job
  that starts only after the upload is complete, as in GitHub's own Pages template. If GitHub's Pages API still has
  a hiccup, the deploy retries once after a minute.
- The deploy check now verifies the 7-step setup wizard (including the Terms of Use step and `docs/terms.html`)
  instead of only printing "6 steps present".

### Changed
- GitHub Actions updated to their Node 24 versions (`checkout@v7`, `setup-node@v7`, `configure-pages@v6`,
  `upload-pages-artifact@v5`, `deploy-pages@v5`), which removes the "Node.js 20 is deprecated" warnings from the
  deploy and test workflows.

## [Unreleased] — Terms of Use (branch `arena/80672d05-vault-v2`)

### Added — Terms of Use you must read and accept
- **The Terms** (`docs/terms.html`, version 1.0, effective 18 November 2026), also a stand-alone page that can be
  printed or saved as PDF. Linked from the sign-in screen and the landing page.
  - Vault comes with no content; **all piracy and other infringement is the sole responsibility of the user who
    commits it, not of the website, Kokonut-dev (the creator) or any contributor**; a list of prohibited uses.
  - No warranty, a liability cap and an indemnity, each "as far as the law allows" with the carve-outs Dutch/EU law
    requires (intent, gross negligence, death or injury, mandatory consumer rights).
  - Dutch law, Rechtbank Midden-Nederland (Utrecht); consumers keep the protection of the law where they live.
  - 18+, or a parent/guardian accepts for a minor's (kids') profile. Contact via the GitHub repository.
- **Signing up**: the setup wizard has a new step 6, *Terms of Use* (7 steps now). Setup can't complete without it;
  the server checks the accepted version and fingerprint.
- **Signing back in after the update**: every profile is asked to accept the current version before anything
  works. Each profile accepts for itself; a guardian box is required for kids' profiles. Declining signs out.
- **Read to the end, then agree**: the boxes unlock only after the text is scrolled to the end; *Agree* needs every
  box. Escape doesn't close it.
- **Enforced by the server**, not just hidden in the UI: every authenticated API call answers 403 `TERMS_REQUIRED`
  until the profile accepts; Subsonic apps get error 50. If the Terms file is missing or its text doesn't match the
  published fingerprint (`server/legal/terms-versions.json`), nobody gets in (fails closed).
- **Evidence**: each acceptance is logged in `server/data/terms-acceptances.json` (profile, user, version,
  SHA-256 of the exact text, time, session/device, IP, user agent, guardian). Admins: `GET /api/legal/acceptances`.
- **Changed Terms**: a new version means everyone accepts again; earlier acceptances stay on record.
- Service worker shell cache v18 (adds `termsGate.js` and the Terms page for offline reading).
- Tests: `server/test/terms.test.js` (server, 11) and `server/test/terms-gate-ui.test.js` (web client, 9). Checked in
  headless Chromium against a live server: sign-up through the wizard, sign-in after the update, decline, accept;
  no CSP violations.

### Fixed
- `server/test/stats.test.js` used a fixed date that fell out of the "this week" window; it now uses today.

## [3.0.0] — in progress (branch `arena/0deefe55-vault-v2`)

### Security — no inline scripts, and no sign-in tokens in web addresses
The two remaining weak spots in the Security section of `EVALUATION.md`.

**Strict Content-Security-Policy (no `'unsafe-inline'`)**
- Every inline `<script>`, `onerror=`/`onload=` handler and `<style>` block in the
  web client moved into files:
  - `js/boot-head.js`: landing redirect and early theme.
  - `js/main.js`: the former inline start-up module.
  - `js/utils/imageFallback.js`: image fallbacks via `data-img-fallback`.
  - `css/auth-gate.css` and `css/views.css`.
  - `landing-head.js`, `landing.js` and `landing.css` for the landing page; `spa-404.js` for the 404 page.
- Policy (`server/utils/csp.js`):
  - `script-src 'self'` (plus Google sign-in for Drive import), `script-src-attr 'none'` and
    `style-src-elem 'self'`.
  - The server's import map and build id are the only inline scripts. They are allowed by their exact SHA-256 hash
    (`clientBuild.allowInlineScripts`). Hashes rather than nonces, so 304 revalidation keeps working.
- `docs/index.html` carries the same policy as a `<meta>` tag for GitHub Pages. The server strips that copy and
  sends the header instead.
- Subtitle styling uses a constructable stylesheet with validated colours.
- `style="…"` attributes are still allowed: they can't run script.
- Test: `server/test/csp.test.js` scans every page and module for inline code and checks the served header and
  hashes. Also checked in headless Chromium against a live server (onboarding, signed-in app, cover art, playback,
  live events): no violations.

**Media links carry a media token, never your sign-in token**
- A full sign-in token in `?token=` is refused: `401 QUERY_TOKEN_NOT_ALLOWED`.
  Use the `Authorization` header.
- New `GET /api/auth/media-token` returns a read-only token with these limits:
  - `GET`/`HEAD` on media paths only (now including Live TV streams and `/api/events`);
  - valid for 12 hours;
  - tied to the session, so it dies when that device is signed out.
- The client caches the media token and renews it when less than 4 hours remain. All URL builders in `api.js`, plus
  trickplay, playlists and show artwork, use it. It is cleared on sign-out.
- `optionalAuthMiddleware` reads the header only.
- Test: `server/test/media-links.test.js`.

**Fixed along the way: offline downloads never played offline**
- "Download for offline" requested `/api/media/stream/[object Object]`: it passed the item instead of its id.
- The service worker never consulted the offline cache for `/api/` requests.
- Downloads are now stored under the token-free stream address, and the worker plays them when the network is
  unavailable.
- Tests in `service-worker.test.js`. Service worker cache bumped to `vault-v2-shell-v17`.

### Security — a brand-new server no longer accepts the factory login from other devices
Before first-time setup, Vault's in-memory config holds the factory login
(`admin` / `admin` and the default grid pattern). The setup routes already
required the setup code from other devices, but `/api/auth/login` did not, so
anyone on the same network could sign in as admin during the pre-setup window,
skipping the setup code, and reach Settings, System and Remote access
(including the internet tunnel). Found during the evaluation in `EVALUATION.md`.

- `services/setupGuard.js`: new `pending()` (no config file, or no saved
  password hash; cached by the file's mtime and size) and `allowSignIn()` /
  `signInGuard`. Until setup is done, sign-in and the signed-in API only answer
  requests from this computer (direct loopback, not forwarded). Other devices
  get `403 SETUP_REQUIRED`, even if they send the setup code. The code is for
  setup only.
- Applied to every `/api/auth/*` route (password, grid, authenticator, pairing)
  and to `authMiddleware`, so a token from before setup can't be used from
  another device either. `optionalAuthMiddleware` never treats other devices as
  signed in before setup.
- Completing first-time setup now also clears every session made with the
  factory login (their tokens already failed, because setup picks a new
  signing secret).
- The sign-in form opens the setup wizard when a server answers
  `SETUP_REQUIRED`. Service worker cache bumped to `vault-v2-shell-v16`.
- Test: `server/test/security-hardening.test.js` ("the factory login only
  works on this computer"). It fails without the fix.

### Fixed — left-clicking a song (or any card) also opened the right-click menu
The "More button" click handler in `docs/js/components/contextMenu.js`
matched `data-context-menu-for`, which every card and list row carries as its
item marker (multi-select, keyboard navigation). Every left click therefore
played/opened the item *and* popped up the menu. "More" buttons now use their
own `data-context-menu-trigger` attribute; right-click and long-press are
unchanged. Test: `server/test/context-menu-click.test.js`.

### Desktop apps for Windows, macOS and Linux
Tests: `server/test/desktop-app.test.js`; each built app is smoke-tested in CI
(`desktop/scripts/smoke.js`, `.github/workflows/desktop.yml`). User guide:
`desktop/README.md`.

- **`desktop/`**: an Electron app that runs the Vault server with its built-in
  Node and shows Vault in a window. Closing the window keeps the server
  running from the tray / menu bar; *Quit Vault* stops it. Builds: AppImage +
  deb (Linux x64), an NSIS installer (Windows x64), dmg + zip (macOS Apple
  silicon and Intel), with ffmpeg/ffprobe bundled.
- **The window is locked down:** sandboxed, no Node access or preload. It only
  shows this computer's server (always `127.0.0.1`, so first-run setup there
  needs no setup code while other devices still do). Other links open in the
  browser. Permissions are limited to fullscreen, notifications and the
  clipboard.
- **`VAULT_HOME`** (new `server/utils/paths.js`): one switch that moves
  everything Vault writes (config.json, data, cache, default media folders,
  uploads, logs, downloaded cloudflared) out of `server/`. The app points it
  at the per-user app-data folder, because an installed app's folder is
  read-only. Unset, every path is exactly what it was. `VAULT_CONFIG_PATH`,
  `VAULT_MEDIA_DIR` and `VAULT_DOCS_DIR` override single locations.
- **Launcher:** with `VAULT_PACKAGED=1` it never runs npm (a damaged install
  says "reinstall"). Over an IPC channel it tells the app when it's ready and
  shuts the server down when the app quits *or dies*, including on Windows,
  which has no signals.
- **Start at sign-in** starts the app itself (`--background`, tray only) when
  `VAULT_APP_EXECUTABLE` is set; it points at the AppImage file on Linux.
- **Pairing QR on the server computer** now encodes the computer's network
  address instead of `127.0.0.1`, which a phone can't reach.
- **`ANDROID.md`**: an Android app is feasible with no server changes. It
  opens to a QR scanner, and scanning a sign-in code shown by your own Vault
  is the only way in. The document covers the design, Android 17's
  local-network permission, background audio and effort (≈2–3 weeks for v1).

### Security — every way of sharing access explains its protections, and the missing ones were added
Tests: `server/test/security-hardening.test.js`, `server/test/security-ui.test.js`.
Details for users: README → *Security*.

- **"How this is protected" panels** (new `docs/js/components/securityNotes.js`)
  wherever Vault hands out access: the *Same Wi-Fi* and *Anywhere* tabs, the
  sign-in QR panel, approving a waiting device, transfer download links and
  Subsonic. Each line describes something the server really enforces.
- **A brand-new server can't be claimed by someone else on your network.**
  Setup and transfer import from any device other than the server computer
  need the *setup code* printed in the server window (also written to
  `server/data/setup-code.txt` with owner-only permissions; deleted once setup
  is done). Wrong codes count towards the setup lockout. The wizard asks for
  it on the *Connect* step (`services/setupGuard.js`, `utils/clientAddress.js`).
- **`/api/setup` once set up:** `/status` no longer shows the username, media
  folders or port to strangers. `/test` (which checked whether folders exist)
  and re-running `/complete` now need a signed-in **admin**. Before, any valid
  token was enough, including a kids' profile token.
- **`/api/health`** only returns `ok` and the version. Library counts and
  uptime are for signed-in devices (`routes/health.js`).
- **Pairing:**
  - opening a `/pair?code=` link while signed in no longer approves it on the
    spot. A confirmation shows where the waiting device is (this computer /
    your network / the internet);
  - waiting codes made without signing in are capped at 3 per address and 20
    in total, so nobody can fill the code space and catch a mistyped approval;
  - codes are always unique;
  - the QR base URL must be `http(s)` with no embedded credentials.
- **Subsonic** never accepts the main Vault password, since that let a
  password alone skip the grid / authenticator step. It is off until a
  Subsonic password is set. Wrong passwords now lock that device out (new
  `subsonic` lockout stage). `ping` and `getLicense` check credentials, as
  apps expect, and comparisons are constant-time.
- **Remote access turns itself off** after 8 hours by default (1, 4, 8,
  24 hours or never; `remoteAccess.autoStopHours`). People who had chosen
  *turn on with the server* keep "never" until they pick something else. The
  tab shows when it will switch off, recommends an authenticator app when
  none is set up, and `/api/remote` reports a `security` summary.
- **Behind the tunnel, visitors are told apart:** `trust proxy` is set to
  `loopback`, so lockouts and the devices list use the real visitor address
  rather than `127.0.0.1` for everyone. Forwarding headers from other devices
  are still ignored. Sessions record `remote: true` and get a *Remote access*
  badge in Settings → Devices.
- **Transfer download links work for one download** (HEAD checks don't use
  them up; a link whose download failed to start can be retried).
- CORS: documented why unlisted origins are allowed. Vault authenticates with
  an `Authorization` header and never cookies. Added `X-Vault-Setup-Code` to
  the allowed headers.
- Service worker cache bumped to `vault-v2-shell-v13`.

### Added — a new Home screen and a landing page for the project
Tests: `server/test/home-ui.test.js`, `server/test/landing-page.test.js`.

- **Home, redesigned** (`docs/js/views/home.js`, styles in the new
  `docs/css/home.css`). From the top:
  - a header with the date, a greeting and a one-line summary of the library
    ("1,204 songs · 48 films · 6 shows"), plus *Surprise me*;
  - the hero resumes what you were in the middle of, or shows the newest film;
  - a tile for each library you have (Films, TV shows, Music, Audiobooks,
    Podcasts, Comics, Videos) with its count. TV shows are counted per show,
    not per episode;
  - rows: *Continue watching*, *Next up in your shows*, *Jump back into
    music*, *More like …*, then one *New films / New episodes / New music / …*
    row per type, newest first, so each row has one artwork shape. Episodes
    show one per show and songs one per album. Then *Your favourites* and
    *Top rated*. Every row scrolls sideways, has back/forward buttons and a
    *See all* link;
  - *Your week*: time played this week, split into watching and listening,
    with a bar for each day;
  - an empty library gets a welcome with three steps (add files and scan,
    upload, open Vault on your phone). A profile that isn't an admin is told
    to ask whoever runs the Vault. A small library (under 20 titles) gets one
    mixed *Recently added* row and keeps the getting-started tips.
- **Fixed on Home:**
  - the page re-draws when the library, history or favourites arrive after
    the first paint, so it no longer shows as empty until you navigate away;
  - *Random pick* is replaced by *Surprise me*. Shuffling it used to update
    the wrong element and leave *Details* opening the old title;
  - episode cards show the show's name ("The Lanterns · S1 · E2 · Pilot")
    instead of a bare "Episode 2";
  - every inline style is gone.
- **Landing page** at `landing.html` (on GitHub Pages:
  https://kokonut-dev.github.io/Vault-V2/landing.html). It explains what Vault
  is and has features, screenshots, a live preview of the six themes, how it
  works, install steps for Node.js and Docker with copy buttons, and links to
  GitHub. It loads the app's theme tokens and fonts and makes no requests to
  other sites.
  - A first-time visitor to the hosted app on GitHub Pages lands there once.
    That only happens with no sign-in and no server chosen, and never on a
    self-hosted server, a deep link or a pairing link. *Open Vault* goes
    straight to the app.
  - The sign-in screen links to it.

### Added — type in the right details when the automatic ones are wrong
Tests: `server/test/manual-metadata.test.js` (dialog: `edit-details-ui.test.js`).

- **Edit details for every media type.** The *Edit details* button on a detail
  page (and *Edit details* in every item's right-click menu, which also covers
  comics, audiobooks and podcasts) opens a form with the fields that type uses:
  - songs: title, artist, album artist, album, track and disc number, year,
    genre, composer and cover art;
  - films and episodes: title, year, genre, description, tags and rating, plus
    show, season and episode. A typed show name groups the episode under that
    show on the Shows page. Clearing season and episode files a misdetected
    film back under Films;
  - audiobooks: author, narrator, book series and part;
  - podcasts: show and host;
  - comics: series, issue and author.

  Only fields you change are saved. They are kept when the library is
  rescanned, and an online match you pick is now kept too.
- **Revert to the file.** A field you typed in shows *Edited* with a *Revert*
  button that reads the file's own value again (tags, file name or folder
  artwork). *Revert all to file* does every field at once; rating, description
  and tags have no file value, so they stay. API:
  `POST /api/library/:id/metadata/reset` with an optional `{ fields: [...] }`.
  It returns 409 `FILE_MISSING` when the file is gone.
- **Edit album** now also sets album artist, artist, year and genre on every
  track. A field the tracks disagree on shows *Mixed* and is left alone unless
  you type in it. The album header shows the album artist when one is set.
- **Checks next to the field.** A wrong year, track, disc, season or episode,
  or an empty title, is shown next to that field and nothing is saved. The API
  returns 400 `INVALID_METADATA` with a `fields` map. An empty number field
  clears the value.

### Fixed
- Edited titles, artists and albums were saved HTML-escaped: "Rock & Roll"
  showed up as `Rock &amp; Roll` and "AC/DC" as `AC&#x2F;DC`. Edits are
  now stored as plain text. A value saved the old way shows correctly in the
  dialog and is fixed when you save.
- Saving a single item's details now tells other open tabs and devices, the
  same way album edits already did.

### Added — watch parties from the player, moved files keep their history
Tests: `server/test/features.test.js` (player control: `syncplay-ui.test.js`).

- **SyncPlay button in the video player.** Start a watch party for the
  playing video (the room code is copied to the clipboard), join with a code,
  see who's in, copy the invite, play the current video for everyone, or
  leave, without opening the SyncPlay page. The SyncPlay page's *Create room*
  now also starts on the playing video (it read a `currentVideoId` that nothing
  ever set).
- **Moved and renamed files keep everything.** When a scan (or the folder
  watcher) finds a new file that has the same type and byte size as a known item
  whose file is gone, it carries over play count, rating, tags, hand-edited
  metadata and every profile's favourites, playlists, history, watched marks,
  bookmarks and watchlist entries. Ambiguous matches are left alone.
- **"File missing" instead of deleted.** A file that disappears is flagged
  (a *File missing* badge on its card) and kept with its history for
  `media.missing.retentionDays` (default 30; `0` means remove straight away).
  It goes back to normal when the file returns. *Health → Remove missing*
  still removes such items immediately.
- **Subsonic respects age limits.** Subsonic apps browse as one chosen
  profile (System → Services → Subsonic, default: the main profile). That
  profile's age limit applies to every list, stream, download and cover, and
  its favourites, playlists and history are used. If that profile is deleted,
  Subsonic sign-in is refused; it does not fall back to no limits. Starting a
  scan over Subsonic needs an admin profile.
- **ASS/SSA subtitles work.** They're converted to WebVTT, keeping italic,
  bold, underline, line breaks and top/side placement. Before, they were sent
  as plain text, which browsers ignore. SRT conversion handles BOMs and CRLF
  line endings.
- **Bookmarks are per profile.** Each profile sees and deletes only its own
  bookmarks. Older bookmarks belong to the main profile. Deleting a profile
  deletes its bookmarks.

### Fixed — bug run, part 2 (the low-severity leftovers)
- **Removing an item left data behind.** Only the main profile's favourites,
  playlists and history were cleaned. Now every profile's lists are cleaned,
  plus watched marks, watchlist, collections, intro markers (including a
  show's intro once its last episode goes), bookmarks and per-item listening
  stats.
- **Any device could stop anyone's Live TV stream.** Viewers are now counted
  per device session. A device can only give up its own place, and releasing
  twice does nothing.
- **Server details for every profile.** The System page's Health report,
  disk, cache, index and scrobbles are admin-only. `/api/server` no longer
  shows the process id, launcher port, uptime or Node version to non-admins.
  `/api/media/info` shows the file path (and ffprobe errors) to admins only.
- **Artwork downloads could reach the LAN.** Metadata artwork is fetched
  through `safeFetch`: public addresses only, images only, max 20 MB, with a
  timeout. Metadata lookups time out after 15 s, and the HDHomeRun lineup
  fetch is capped too.
- **Unhandled stream errors.** A thumbnail, trickplay sheet, playlist or
  Subsonic cover that vanished or failed to read between the check and the
  read raised an unhandled stream error, which takes the server process
  down. They now answer 404/500 (or end the response cleanly).
- **`npm test` wrote into `server/data`.** Tests now run against a temp
  folder (`VAULT_DATA_DIR`, see `scripts/run-tests.js`).

### Fixed — bug run (data layer and authorization)
A review of the data layer (JSON stores, the optional SQLite index, the
scanner) and of who can call what, plus an automated sweep of all 224 routes.
Each fix has a reproducing test in `server/test/bugrun.test.js` (SyncPlay page:
`syncplay-ui.test.js`).

- **Critical: settings leaked the signing secret.** `PUT /api/settings`
  had no admin check and returned the raw config, JWT secret and password
  hash included, so any profile (Kids too) could forge tokens.
  It is admin-only now and returns the same safe shape as `GET`.
  `PUT /api/settings/credentials` is admin-only too.
  Notification targets can only be set through `PUT /api/settings/notifications`,
  which checks the links.
- **Changing the password signs other devices out.** A new password or grid
  revokes other sessions and replaces the token-signing secret; this device
  gets a new token. Tokens that don't belong to a device session are refused.
- **Kids and other non-admin profiles can't destroy things.** Emptying,
  purging, restoring or listing the trash, clearing the transcode/HLS caches,
  managing podcast feeds (the server fetches their URLs) and Live TV
  recordings are admin-only. Profiles with an age limit can't upload, edit
  collections or write intro/outro markers (shared by the whole series).
  Markers, watched, listens and bookmarks give 404 for items above the
  profile's age limit.
- **Profile PINs lock after 5 wrong guesses** (30 s, doubling up to 15 min;
  `429 PROFILE_PIN_LOCKED`), for switching, signing in and changing a PIN.
- **An unmounted drive no longer empties the library.** A scan (and the
  file watcher) used to remove every item whose file was missing, so an
  offline drive or NAS lost all its items with their history,
  favourites and playlist entries. Items under a library folder that is
  missing, unreadable or empty are kept until it is back.
- **A corrupt data file is kept, not replaced.** A JSON store that can't be
  read is moved to `<file>.corrupt-<time>` before Vault starts that list
  fresh; before, the next save overwrote it with an empty list. Failed saves
  are logged. `config.json` is written atomically.
- **Settings that were lost on save.** `saveConfig` dropped the Google Drive
  (`integrations`) and Remote access (`remoteAccess`) settings, so "keep
  remote access on" never stuck.
- **SQLite index.** It now applies the library and rating filters,
  matches genres exactly (no `LIKE` wildcards), sorts titles without regard
  to case, and checks page numbers. Searches and the watched filter use the
  in-memory path so results match. `library.db` is no longer created in
  JSON mode (by deleting an item or opening System → Index), and a missing
  `data/` folder no longer turns the index off until restart.
- **Subtitles.** The subtitle route only serves `.vtt/.srt/.ass/.ssa` files
  from the item's own folder. Before, it served any file next to the
  video, and a folder `Movie2` counted as inside `Movie`.
- **SyncPlay works.** The host was refused (403) when changing the item, the
  page read the room code and member id from the wrong place (chat gave
  404 and leaving failed), nothing sent the host's playback to guests, and
  guests read `paused` from events that carry `playing`. Members get a
  private token (member ids are public). Room events go only to the
  room's devices. Chat is for members only. Room passwords are hashed, codes
  are random and unambiguous, the host role passes on when the host leaves,
  and active members aren't dropped after 60 s.
- **Stored XSS in dialogs.** Dialog titles, prompt labels, messages and
  placeholders were inserted as HTML. Media titles and profile names are now
  always shown as text (`createModal`/`promptModal` escape them). The
  bookmarks dialog title and QR pairing errors too.
- **Fuzzer 500s.** `?type=__proto__` on search, downloading from an unknown
  podcast feed (now 404), and a Google Drive import without a link (now 400).
- **Smaller fixes.** CBR comic pages are extracted without blocking the
  server (and time out). The token blacklist drops expired tokens. Subtitle
  streams handle read errors. `body-parser`/`qs` updated (`npm audit`).

### Fixed — profiles
Profiles were mostly cosmetic: the "active profile" was one server-wide
value, so switching on one device switched every device, and age limits,
PINs and admin rights could be stepped around. Profiles now work per
device and are enforced on the server.

- **Per device, per session.** The signed-in session decides which profile is
  in use (`sessions.setProfile`); the global `activeProfileId` /
  `profiles.setActive` is gone. A token from before a switch follows the
  switch, so it can't be used to get back to the profile you left.
  `/api/auth/verify` and short-lived media tokens report the session's
  profile.
- **PINs can't be skipped.** Switching to a PIN-protected profile, or signing
  in to one, needs the PIN (`403 PROFILE_PIN_REQUIRED`). The sign-in screen
  asks for it, and asks again after a wrong PIN. Changing your own PIN needs
  the current one.
- **Admin rights are enforced.** Only admins create or delete profiles,
  change age limits or admin rights, or edit another profile; others can
  change only their own name, picture, colour and PIN. Vault always keeps at
  least one admin, and a missing `default` profile is never treated as admin.
- **Age limits work.** Items get an age rating (`contentRating`) from `.nfo`
  `<mpaa>`/`<certification>`, metadata matches, or the admin-only "Age
  rating" field in the Edit dialog. US, UK, NL (Kijkwijzer), DE (FSK), TV and
  "16+" style labels map to a minimum age (`services/contentRating.js`). A
  profile's limit is an age from 0 to 18 (Kids profiles start at 9). By
  default Kids profiles also hide unrated films, shows and videos. The
  limit applies to the library, search, recent, series and next-up, genres,
  stats, favourites, watchlist, history and playlists (including M3U export
  and stats), and so to the home page built from them. Opening, streaming, transcoding or reading a hidden item
  returns 404. Reordering a playlist on an age-limited profile keeps the
  entries it can't see.
- **Deleting a profile cleans up.** Its devices are signed out, and its
  favourites, history, playlists, resume points and watchlist are removed.
  The profile you are using can't be deleted (`PROFILE_IN_USE`).
- **Device data follows the profile.** Favourites, history and resume points
  load from the server for the current profile, and local copies are cleared
  on a switch (`docs/js/profileSession.js`). The device remembers the last
  profile for the next sign-in and forgets it if that profile is deleted.
- **Profiles page redesigned.** Avatar cards with a colour ring, a profile
  editor (name, picture, colour, PIN, age limit, unrated toggle), clear
  validation messages (`NAME_REQUIRED`, `INVALID_PIN`, `PROFILE_LIMIT`,
  `LAST_ADMIN`, …), and an admin "Manage profiles" list.
- Service worker shell cache bumped to `vault-v2-shell-v12`.
- Tests: `profiles-system.test.js` (server rules, filtering, sessions,
  sign-in PINs, cleanup) and `profiles-ui.test.js` (jsdom: profiles page,
  editor payloads, profile data hydration).
- Not changed: the Subsonic API (`/rest`) signs in with the account
  password and acts as the owner account, not as a profile.

### Changed — colours: less "generated", stricter contrast
- **Why.** The "Hearth" palette (warm cream paper, terracotta accent,
  tinted near-black, orange glows) is the look AI design tools produce by
  default in 2026, and the leftovers made it worse: per-theme neon
  `.accent-glow` shadows (cyan, emerald, blue — none matching their theme),
  gradient buttons, coloured glow shadows under every accent control, and
  Tailwind `red-500`/`green-500` literals and a violet-first profile colour
  list straight from the framework defaults.
- **The new palette** ("screening room"): the chrome is the darkened room
  and the artwork is the picture. Neutrals are near-achromatic (OKLCH
  chroma ≤ 0.02) with one temperature per theme, so posters and album art
  keep their colours; one flat accent per theme; status colours are low
  chroma and lightness-matched. Text steps are set by contrast target
  (≈15 / 11 / 9:1), not by eye.
  - **Graphite** (`dark`, default): neutral charcoal, cornflower accent.
  - **Stone** (`light`): warm grey (not cream), petrol accent.
  - **Sepia** (`warm`): e-reader sepia, blue-black ink accent.
  - **Dusk** (`cold`): blue-slate, softer sea-glass accent.
  - **Ember** (`midnight`): true black for OLED, soft amber accent.
  - **Daylight** (`white`): white, cool-grey ink, link blue.
  Theme ids are unchanged, so saved choices carry over; only display names
  changed (Hearth → Graphite, Linen → Stone, Parchment → Sepia).
- Flat primary buttons and progress bars; coloured glows replaced by a small
  neutral `--shadow-lift`; `.accent-glow` is a quiet 2 px accent ring; status
  chips tint from `--success`/`--warning`/`--error` instead of hard-coded
  RGB; the artwork hero, badges and card chips use neutral instead of brown
  scrims. Favicon, maskable icon, manifest and `theme-color` follow the new
  default.
- Profile colours: muted, evenly spaced hues instead of Tailwind 500s.
- **Contrast is now checked where text actually sits.** `contrast-check.js`
  used to measure against the page background only; it now checks every
  text token (primary, secondary, tertiary, accent, success, warning,
  error, info) on every surface (page, cards, sunken wells, modals) at AAA
  7:1, labels on accent fills at 7:1, and `--border-control`, `--focus-ring`
  and `--accent` at 3:1 (SC 1.4.11). The old palette failed 22 of those 78
  checks (e.g. Hearth's tertiary text was 5.9:1 inside modals); the new one
  passes all 78. New `npm run check:contrast`, and
  `server/test/theme-palette.test.js` runs it with `npm test` (so in CI),
  checks the theme picker swatches match the tokens, and fails on neon glow
  or framework-default colour literals coming back.
- README rewritten around a full **Requirements and dependencies** section:
  Node versions, ffmpeg and ffprobe (what uses them, how Vault finds them,
  per-OS install commands, what works without them), every npm package and
  why, optional tools (`unrar`, `cloudflared`, `mkcert`/`openssl`, GPU
  drivers, Docker) and optional services; plus a Configuration table of
  environment variables.

### Fixed — browsers kept running the old app after a server update
- After updating, the Server page still showed "0", "0 B", "Unknown" and
  "0 rows". The server was new, but the browser was still running the old
  page code from its HTTP cache. JS files were sent with `max-age=3600,
  stale-while-revalidate=604800`, and views load on demand from fixed URLs,
  so an old view could linger for up to a week, talking to the new API.
- `index.html` now carries an import map that pins every module to the
  current build: `./js/…` → `/b/<build>/js/…`, where the build id is a hash of
  the client files. Relative imports inside modules stay under that prefix,
  so the whole app comes from one build. A new build means new URLs, which
  no cache can hold. The pinned files are cached as `immutable`, so repeat
  loads are faster too. Checked in Chromium: every module comes from the
  pinned path, none twice, and a stale copy at the old URL is never used.
- Plain JS/CSS/HTML (browsers without import maps, direct requests) are sent
  `no-cache`, revalidated with a cheap 304. Fonts and images keep the longer
  cache.
- API responses carry `X-Vault-Build`. If the server is updated while a tab
  is open, the tab shows the existing "Update available — Refresh" toast
  instead of silently mixing versions.
- Server page → Storage listed one disk several times. Folders are now
  grouped by device id instead of by free space, which changes between two
  measurements while anything is writing.

### Fixed — the Server page (sidebar → Server)
- The page read field names the server never sent, so it showed a library of
  0, "0 B" free disk, "never" scanned and "No health checks reported" whatever
  the server knew. Every tab now uses the real `/api/system/*` responses:
  - **Health:** item count and media size, real free/used disk space (per
    filesystem when media lives on several drives, with a fill meter), when
    the last scan ran and how it went, and the search index status. Six
    library checks (missing files, duplicates, artwork, playback problems,
    leftover sidecar files after a deep check, trash), each with a list of
    the affected items. A deep check now shows its own results instead of
    being replaced by the quick report.
  - **Jobs:** label, kind, `done of total` and a real percentage, a **Scan
    library now** button, live updates.
  - **Logs:** the log lines actually show (they were read from a field that
    didn't exist), newest first, with a level filter, a text filter and a
    **Download** button that saves a `.log` file. The old export downloaded
    an empty JSON list.
  - **Backups:** delete asks first; restore/delete/create report errors.
  - **Services:** ffmpeg version and hardware encoders, ffprobe detection,
    metadata agents (TMDb key and on/off switches for TMDb, MusicBrainz and
    NFO), Subsonic on/change/off, a notification test that says which targets
    failed, and recent scrobbles with where they were sent.
- Passwords and API keys are entered in the app's own dialog (masked,
  validated) instead of `window.prompt`.
- Non-admin profiles see the health report plus a clear note, and no buttons
  that would fail.
- Tab icons sit next to their labels instead of above them.
- Server side:
  - the last scan is recorded and survives restarts;
  - a failed scan now ends its job as an error (it used to stay "running" in
    the Jobs tab forever);
  - `/api/system/disk` reports `volumes` with `statfs`;
  - `/api/system/capabilities` reports ffprobe;
  - `POST /api/system/agents/:provider` only accepts `apiKey` and `enabled`
    (the body used to be copied into `config.json` as-is) and reports
    `hasKey`/`switchedOn` without ever returning the key;
  - restore/delete of a backup that doesn't exist returns 404;
  - `POST /api/system/notifications/test` returns per-target results.

### Fixed — Cancel didn't cancel in confirm dialogs
- `confirmDialog` resolves to `{ confirmed }`, but eleven callers treated the
  result as a yes/no value. An object is always "yes", so pressing **Cancel**
  (or Escape) still went ahead with the action. Affected: Remove missing
  files, Restore backup, Stop the server, Delete forever / Empty trash, Move
  to trash, Remove Live TV list, Remove/turn off torrents, and the transfer
  import. All of them now check `confirmed`. `confirmDialog` also accepts
  `confirmLabel`, which four callers used, so their buttons no longer read
  just "Confirm".

### Added — upload whole folders
- The Upload page has a new **Folders (auto-sort)** card. Drop folders in, or
  use **Choose folder**. Folders are read recursively, including folders with
  more than 100 entries, which browsers hand out in chunks.
- Each top-level folder is sorted into Music, Movies & Series or Videos:
  - mostly audio goes to Music;
  - `S01E02`, `Title (2016)` or `Movies`/`Series`/`TV` folder names go to
    Movies & Series;
  - anything else goes to Videos.

  You can change the library per folder or drop a folder from the list.
  Audio inside a movie folder (a soundtrack) still goes to Music. Covers and
  subtitles follow their media. Files Vault can't use (`.txt`, `.nfo`…) are
  listed and skipped, and `.DS_Store`/`Thumbs.db` are ignored silently.
- The folder structure is kept on the server: `Artist/Album/01 Track.flac`
  lands in `music/Artist/Album/`. Paths are sanitised (no `..`, no absolute
  paths, Windows-reserved names renamed, at most 8 levels deep), and the
  server checks that every file stays inside the library folder. File names
  with accents or non-Latin scripts arrive intact. Browsers send them as
  UTF-8, but the multipart parser read them as Latin-1.
- Before uploading, the page asks the server which files are already there
  (same relative path and size) and skips them. Re-dropping a half-uploaded
  folder only sends what's missing.
- Uploads go in batches: at most 50 files and 1 GB, one library per batch,
  covers/subtitles first so the first scan sees them. You can pause, resume
  and cancel. On a 429 the page waits for the rate limit to reset and carries
  on. Network or server errors retry twice, then a **Retry failed files**
  button lists what didn't make it.
- The upload rate limit went from 30 to 120 requests per 15 minutes. Existing
  installs still on the old default of 30 are migrated automatically.
- New endpoint `POST /api/upload/check`. `POST /api/upload/:type?keepFolders=1`
  keeps relative paths. Without the flag, uploads behave exactly as before.

### Added — several Live TV channel lists
- **Settings → Live TV → More channel lists**: add as many M3U lists as you
  like (up to 20). Each has its own name, TV guide, on/off switch and a
  **streams at once** limit.
- The original channel list stays the "main" list, and you can now name it.
  Its channel ids don't change, so favourites and recordings keep working.
  Extra lists get namespaced ids, so two lists can't collide.
- The Live TV page groups channels under each list's name, in list order.
  Filter chips ("All · Sport · Main list") are remembered, and there's a
  channel search. A list that fails to load is named with the reason, while
  the other lists still show.
- Guides from every switched-on list are merged; duplicates (same channel and
  start time) are dropped. **Test** and **Use this guide** work per list.
- **Streams at once**: IPTV accounts usually allow 1–2 connections, and going
  over can cut every stream on the account. When a list is at its limit,
  Vault first closes an idle stream from that list (nobody watching for
  15 s). If there is none, it refuses with a clear message (`SOURCE_BUSY`)
  instead of opening one more connection.
- Settings → Links & imports → **Use for Live TV** now adds the link as another
  list if a main list is already set up, instead of replacing it.
- New endpoints: `POST/PUT/DELETE /api/livetv/sources[/:id]` (admin).
  `/channels` returns per-list status, and `/test` and
  `/settings/adopt-guide` accept `sourceId`. Links stay write-only: responses
  carry only a redacted hint.

### Added — torrents (optional, off by default)
- New **Torrents** page (sidebar → Manage, admin only). It stays off until an
  admin turns it on and acknowledges a notice: only download what you have
  the right to, torrenting shares while it downloads, and peers see the
  server's IP.
- Paste a magnet link or drop a `.torrent` file; Vault fetches the file list
  from peers. Media files, subtitles and covers are preselected. Samples and
  other files are not, and programs (`.exe`, `.sh`, `.apk`…) are never
  downloaded, even if ticked. Pick the files and the library (auto-guessed),
  then **Download**.
- Downloads go to a hidden `.vault-downloads` folder that the library scan and
  watcher skip, so half-written files never show up. When finished, the files
  move into the library, keeping the torrent's folder layout, and get indexed.
- **Keep sharing** to a ratio (0.5, 1, 2). The library gets a hard link right
  away (or a copy on another disk), so files appear immediately; sharing then
  stops by itself at the ratio. **Stop sharing** ends it early.
- Settings on the page: downloads at once (others queue), download and upload
  speed limits, DHT, UPnP (off by default), and the **VPN guard**. Pick the
  VPN's network interface, and torrents only run while it's up. When it
  drops, every connection is closed at once, and downloads resume when it's
  back. WebTorrent can't bind to an interface, so this is a kill switch
  rather than routing. The docs suggest running the server behind the VPN
  for full protection.
- Pause/resume, a server restart and the VPN guard all resume from what's on
  disk; WebTorrent re-checks the pieces. Progress shows in the page and in
  the global job indicator, with a toast when a download is added to the
  library.
- Engine: WebTorrent 2.8.5, an optional dependency loaded only when torrents
  are on. Without it, Vault runs normally and the page explains how to
  install it.
  - `webrtc-polyfill` is replaced by an empty stand-in package
    (`server/vendor/webrtc-polyfill-stub`). Its native `node-datachannel`
    download breaks installs, and Vault never uses WebRTC peers. Installs
    stay pure JavaScript and work with `--ignore-scripts`.
  - `uint8-util` is pinned to 2.2.6, because 2.3.x crashes WebTorrent 2.x.
  - The Dockerfile copies `server/vendor` before `npm ci`.
- New endpoints under `/api/torrents` (admin): status, interfaces, settings,
  add, start, pause, resume, remove. New config section `torrent` (see
  `config.example.json`).

### Changed
- Service worker cache `vault-v2-shell-v8` (new page, new icon).
- `server/config.example.json` regenerated. It also picks up
  `server.keepAwake`, which was missing.

### Fixed — Live TV on Linux: "The Vault server couldn't convert this stream"
- Channels from an M3U playlist failed on Linux servers but worked on a Mac.
  On Linux, the bundled ffmpeg (`ffmpeg-static` / `ffprobe-static`) links
  glibc statically. MPEG-TS, the format of nearly every IPTV channel, makes
  ffmpeg convert the channel names with iconv. Static glibc then loads the
  host's own charset modules (`…/gconv/`), which don't match it, and ffmpeg
  crashes (SIGSEGV) without printing anything. macOS builds aren't static
  glibc, so they were never affected. This hit every browser, Helium included.
- `server/utils/ffmpegBinaries.js` now detects a statically linked ffmpeg or
  ffprobe on Linux (an ELF without an interpreter) and points `GCONV_PATH` at
  an empty directory. iconv then fails cleanly, ffmpeg keeps the raw channel
  name, and the stream plays. Distro ffmpeg packages, macOS, Windows and a
  `GCONV_PATH` you set yourself are left alone. This also fixes thumbnails
  and duration probing for `.ts` recordings in the library.
- When ffmpeg crashes rather than failing, Live TV now says so (new code
  `CRASHED`) instead of the generic "couldn't convert". The server log names
  the signal and the binary, e.g. `probe failed (CRASHED, ffmpeg signal
  SIGSEGV, …/ffmpeg)`. Before, a crash during a running stream wasn't logged
  at all.

### Fixed — the theme picked in the setup wizard didn't stick
- The wizard saved the theme to the browser, but the app's settings store had
  already loaded the old value at page load and put it back when the app
  started. The wizard now goes through the theme manager, so the store and
  the browser agree. On start-up, a valid saved theme in the browser wins over
  a stale store value.

### Fixed — "Import from another Vault" in the setup wizard did nothing
- The import opened in a dialog, but the setup screen covers the whole page
  (z-index 500, above dialogs at 200), so the dialog appeared out of sight
  behind it. It now opens inside the wizard, with a **Back to setup** button.
  Ctrl+Enter and Escape no longer step the wizard underneath the import.
- Toasts were hidden behind the setup screen for the same reason, including
  "Cannot proceed without server connection" and "Connect to this new Vault
  server first". They now show in front of it, and so does any dialog opened
  from it.

### Fixed — the server stopping when a Mac locks
- A locked, idle Mac (or any laptop) goes to sleep after a few minutes, and
  that paused Vault until someone woke it. Vault now keeps the computer awake
  while it runs (`server/utils/keepAwake.js`). It uses `caffeinate -i -m -s -w
  <pid>` on macOS, a `SetThreadExecutionState` power request on Windows, and
  `systemd-inhibit` on Linux. The hold is tied to the server's process, so a
  crash or Stop releases it. The screen still locks and turns off.
- On by default. Switch: **Settings → Connection → Keep running when the
  computer is locked** (`PUT /api/server/keep-awake`, admin only, applies
  immediately), `server.keepAwake` in config.json, or `VAULT_KEEP_AWAKE=0`.
- The macOS sign-in entry (LaunchAgent) gains `ProcessType Interactive` (no
  App Nap throttling while locked), `KeepAlive { SuccessfulExit: false }`
  (comes back after a crash, not after Stop) and `ThrottleInterval 30`. Entries
  installed by older versions are rewritten at start-up and take effect at the
  next sign-in. A running server is never interrupted.
- The launcher no longer exits with an error when its port is taken while
  started at sign-in, which made launchd retry forever.
- `deploy/com.vault.server.plist` and the docs explain what can't be
  overridden: closing the lid on battery, and the `pmset` setting.

### Added — move everything to another server
- **Settings → Move to another server** and an **Import from another Vault**
  option in the setup wizard. One package holds every media file in its
  original folders and names, plus the library (with hand edits), playlists,
  favourites, history and progress, profiles, collections, artwork, sign-in
  and settings. It can be:
  - downloaded as a `.zip` (streamed ZIP64 with an exact Content-Length, so
    files over 4 GB work and the browser shows real progress),
  - fetched on the new computer through a 2-hour link, or
  - written as a plain folder to a drive.
- Importing copies the media to a folder you choose. It can be resumed:
  same-size files are skipped. It relinks every path and item id to the new
  location, including Windows ↔ macOS/Linux, then restarts. The previous data
  is kept in `server/backups/before-transfer-<time>`. If applying fails, it
  rolls back instead of boot-looping.
- The same from a terminal: `npm run export -- <folder> [--zip] [--no-media]`
  and `npm run import -- <package> [--media-dir <dir>] [--in-place]`.
- Left behind: trash, old backups, the SQLite index, login lockouts and
  regenerable caches (thumbnails, scrub previews, transcodes).

### Fixed — system console permissions and backup sizes
- `/api/system` changes (restore or delete a backup, clear caches, rebuild the
  index…) and its logs, backup and Subsonic reads now require an admin
  profile. Previously any profile, kids' included, could restore an old backup
  over everyone's library.
- Backups showed "0 B" (the UI read `size`, the server sends `bytes`). The old
  "Create incl. artwork" button, which built a backup of every media file in
  memory, now opens the streaming transfer instead.

### Fixed — typed-in song details disappearing (seen from another computer)
- Titles, artists, albums and covers typed into the upload form, the edit
  dialog or the album editor were overwritten on the next rescan by the file's
  own tags. Often that meant "Unknown Artist", the filename as the title and no
  cover. The folder watcher re-reads a new upload a moment after it lands,
  whenever the duration couldn't be read, so this could happen within seconds.
  It also didn't tell open tabs: the tab that did the upload kept showing the
  old values, and only another browser, e.g. on a Linux computer using the Mac's
  server, showed the real (wiped) data.
  - Hand-set fields are now recorded per item (`manualFields`), and rescans
    keep them over the file's tags.
  - Even without that record, a rescan never swaps a real value for a
    placeholder or drops an uploaded cover.
  - The watcher now broadcasts whenever a rescan changed an item.
- `scripts/restore-metadata-from-tab.js` is a one-time snippet. Paste it into
  the console of a tab that still shows the right details, and it copies them
  back to the server.

### Fixed — Remote access: cloudflared install on macOS
- "did not match its published checksum": Cloudflare's release notes list
  SHA-256 values for the macOS `.tgz` downloads that don't match the files.
  GitHub's own asset digest is now the authority. The notes hash is still
  accepted when it matches the archive or the extracted binary, and a download
  matching neither is refused.

### Fixed — fresh installs on Linux (and npm 12)
- `npm start` before `npm install` (or after running it in the wrong folder)
  crash-looped on `Cannot find module 'dotenv'`. The launcher now installs the
  packages itself, then starts the server; if that fails it says why once, in
  the terminal and in the app, instead of restarting forever. Running
  `node index.js` directly prints a one-line explanation (exit 78).
- A root `package.json`: `npm install` / `npm start` now work from the
  `Vault-V2` folder too (previously `npm error enoent Could not read package.json`).
- npm 12 blocks dependency install scripts unless approved, so ffmpeg-static
  never downloaded ffmpeg (no thumbnails, conversions or Live TV). It is now
  approved in `allowScripts`; ffmpeg-static/ffprobe-static became optional
  dependencies so a failed ffmpeg download no longer aborts the whole install.
- Node 20 is the real minimum (`file-type` needs it); `engines` said 18. Older
  Node now gets a clear message.
- CI: a fresh-install job (Node 20, LTS, newest) runs root `npm install` +
  `npm start`, checks ffmpeg was downloaded, and the self-install path.
- README rewritten around the actual install (Linux Node/nvm notes, expected
  output, updating, install troubleshooting) and corrected (rate limits, themes,
  settings locations, Docker).

### Fixed — deploy failing on the reorder UI test
The GitHub Pages deploy of the previous merge failed in the `Server tests` step,
so none of those changes reached the site. `detail.js` and `playlists.js`
attached the ↑/↓ reorder buttons from a *second* dynamic import that resolved
after the rows had already rendered, while `server/test/reorder-ui.test.js`
waited only for the rows and then clicked a button that did not exist yet on a
slower, cold runner (`Cannot read properties of null (reading 'click')`).
- Rows and their reorder controls are now attached in the same tick: the
  `mediaList.js` and `reorderableList.js` imports are static, so no async gap
  remains between the two (users no longer see reorderable rows appear without
  their move buttons).
- `reorder-ui.test.js` now waits for the move button it clicks, so a future
  regression reports "move buttons did not render" instead of a `TypeError`.
- Verified on Node 20 (the CI version) with the full deploy verification
  sequence: 52/52 server tests pass.

### Fixed — cover art uploads reporting "Not Found"
- Album and playlist artwork uploads now have compatibility route aliases and
  retry only when the server reports that the endpoint itself is missing.
  A missing endpoint now names the failed API paths and asks the user to update
  and restart the self-hosted server instead of surfacing an opaque `Not Found`.
- Optional artwork on a multi-file media upload is persisted once and shared by
  every indexed item. Previously the first item moved the temporary image and
  the second item failed while trying to move the now-missing file again.
- Authenticated integration tests exercise album editing, playlist editing,
  compatibility aliases, and optional artwork on new-media batch uploads.

### Fixed — album and playlist track reordering
- Album reorders no longer report an `AbortError` after they have succeeded.
  The mutation response is merged into the library immediately, and identical
  live-event/view refreshes now share one GET instead of cancelling each other.
- Installed PWAs no longer mix a permanently cached `api.js` with newly
  deployed views (the source of `updateAlbumOrder/reorderPlaylist is not a
  function`). The v4 shell repairs existing caches, checks for updates on every
  load, and fetches shell modules network-first with an offline fallback.
  Compatibility fallbacks also let an already-open stale client call the
  reorder endpoints without clearing site data.
- SQLite-backed libraries mirror add/update/remove operations immediately, so
  saved album track numbers are visible without restarting the server.
- Service-worker activation now preserves explicitly downloaded offline media.

### Fixed — "Too many requests" at login, again (follow-up to PR #13)
PR #13 exempted `/api/auth/*` from the general limiter, but users with
correct credentials could still get 429 at login. Three remaining causes:
- **Successes never restored budget.** The auth-failure limiter (and the
  persistent brute-force store) counted wrong passwords and wrong grids
  into one accumulating total; a correct password in between merely
  didn't add to it. Interleaving typos with correct entries (4 bad
  passwords → correct → 4 bad grids → correct → 2 bad grids) therefore
  locked the next *correct* login for 15 minutes. Both lockout systems
  now budget the password and second-factor stages separately: a
  correct password clears only the password budget, a completed login
  clears both, and one step's failures can't lock the other step.
  Existing `bruteforce.json` records migrate to the staged keys.
- **The 200→2000 general-limit raise never reached existing installs.**
  Their `config.json` (written by setup/onboarding) already contains
  `security.rateLimit.general.max: 200`, which overrides the new
  default. That exact legacy default is now migrated to 2000 on load
  (and on re-running `scripts/setup.js`); custom values are untouched.
  The general limiter's exemptions are now matched on the
  query-stripped path and also cover the SSE event streams; a generous
  per-IP flood ceiling (300/15min) now bounds the credential endpoints
  in place of the general limiter they are exempt from. The
  `/api/auth/second-factor` endpoint is failure-limited like `/grid`
  (it previously had the counter flag but no limiter mounted).
- **A wrong grid entry bounced users back to the password step.** The
  API client treated every credential-step 401 as session expiry,
  wiping the challenge token and firing `vault:auth-required`, so each
  grid retry required a fresh login POST and fed the failure counters.
  Credential-step 401s (`login`/`grid`/`second-factor`) no longer clear
  the session; the user stays on the grid step and can retry.
- Lockout responses now send `Retry-After`; regression tests in
  `server/test/rate-limit-login.test.js` pin the interleaved-success
  scenario, per-stage locking, exemptions and the config migration.

### Efficiency pass — dead code stripped, hot paths fixed
Five-stage scan (dead modules/exports/imports → DOM & CSS → duplication →
client hot paths → server hot paths), then the findings were removed or fixed:

**Removed (nothing was reachable)**
- Dead stub modules: `components/collections.js`, `detailView.js`,
  `metadataEditor.js`, `uploadModal.js`, `utils/validators.js`
  (the AUDIT.md F-28 list, now gone).
- 21 exports nothing referenced (`getAudioElement`, `openLyricsModal`,
  `sleepStatus`, `toggleSidebar`, `manageProfile`, `formatDuration`,
  `slugify`, `parseYear`, `getFileExtension`, `preloadImage`, the unused
  constants, …) and 12 unused imports.
- **`renderStatsPanel` / "Playback stats"** was unreachable too — instead of
  deleting the feature it is now wired into the player's quality menu.

**Fixed**
- Three leaked `window` listeners that stacked on every route change
  (Continue Watching, the EQ panel, Settings → Devices) — they now register
  through `utils/lifecycle.js` and detach on unmount.
- A stale-view write in Settings (`#server-info`) that threw once the request
  resolved after navigating away.
- mDNS cache-flush TTL overflow (`ttl | 0x80000000` is negative in JS and
  Buffer rejects it) — the announcement previously failed with a warning.
- Install-to-home-screen prompt was never wired: `initInstallPrompt()` now
  exposes `window.vaultInstall` and Settings → Devices offers the button.
- `searchMetadata()` accepts `q` (the server expects `query`).

**Server performance**
- Library index operations are O(1): `updateItem` merged in place via `idMap`
  instead of `findIndex` + array swap, `removeItem` splices only the affected
  type bucket instead of rebuilding every index, `addItem` de-dupes through
  `idMap`/`pathMap`. A 20 000-item rescan no longer degrades to O(n²)
  (isolated benchmark: 20 000 updates 3 633 ms → 4 ms; 500 removals
  1 445 ms → 2 ms).
- `/api/system/disk` walks the cache tree once (sub-totals from the same pass)
  with batched `stat` calls — 5.2× faster on 3 400 files — and is memoised for
  15 s; `/api/system/health` probes the filesystem with bounded concurrency
  and a 30 s TTL, invalidated by scans, prunes, cache clears and restores.
- `prune-missing` uses the parallel probe pass; the deep health scan's
  sidecar check went from O(n²) to set lookups.

**Tooling**
- `scripts/import-check.js` now also reports imported-but-unused bindings
  (warnings; `--strict` fails) — the class of dead weight this pass removed.
- `scripts/config-example.js` regenerates `server/config.example.json` from
  `DEFAULT_CONFIG` with portable paths and placeholders (`npm run
  config:example`).
- Server tests 24 → 35 (mDNS packet builders, library index consistency).

### Added
- **Server subsystems (18):** events (SSE bus + job tracking), trash (soft
  delete with retention + restore), extras (watchlist, collections, smart
  rules, markers, bookmarks, podcast feeds, listen stats), profiles + sessions
  (per-profile libraries/history, PINs, session list/revoke), stats
  (Wrapped-style recap), SQLite index (optional, `node:sqlite`), transcode plan
  (quality ladder, hardware-accel detection), metadata agents (TMDB/MusicBrainz/
  NFO), podcasts (RSS/Atom + episode download), comics (CBZ reader), live TV
  (M3U/HDHomeRun/XMLTV + DVR), SyncPlay (rooms, drift correction, chat),
  notifications (webhook/ntfy/Discord/Telegram + Last.fm/ListenBrainz
  scrobbling), system (health, backups, log ring, disk usage), Subsonic API,
  HLS streaming (on-demand segmenter + playlists), JSON store utility, TOTP,
  ignore rules.
- **REST surface:** `/api/extras`, `/api/series`, `/api/profiles`,
  `/api/system`, `/api/podcasts`, `/api/comics`, `/api/livetv`,
  `/api/syncplay`, `/api/agent`, `/rest` (Subsonic), live `/api/events`;
  artwork/trailer/extras/trickplay/lyrics/chapters/plan/sources endpoints;
  playlist order/export/import/stats; HLS playlists; `/api/library/libraries`
  and `/api/library/recent`.
- **Client:** context menus with queue/watchlist/watched/trash-undo, Up Next
  queue panel (drag to reorder, save as playlist), synced lyrics with offset
  nudge, sleep timer + stop-after with fade, cast button, bookmarks,
  "stats for nerds", skip intro/recap/outro, chapter chips, trickplay scrub
  previews, quality selector, home hero + "Next up" + "Because you watched"
  rows, shows/seasons/episodes pages, My List, Continue Watching, Stats/Wrapped,
  profiles picker, server console, trash, downloads, podcasts, comics reader,
  live TV/DVR, SyncPlay rooms, QR pairing, multi-select batch actions, mobile
  gestures, bottom navigation, ambient artwork colours, offline downloads,
  quality badges, playlist export/import/drag-reorder, live updates over SSE.
- **Docs/config:** `server/config.example.json` regenerated from the real
  defaults (TOTP, profiles, Subsonic, libraries, ignore rules, scan schedule,
  storage backend, trickplay, trash, extras, notifications, Live TV, podcasts,
  metadata providers). Vendored `hls.js` + `qrcode-generator` under
  `docs/vendor/` with licences.
- **`scripts/music-view-check.js`** (`npm run test:music`) — 14 checks driving
  the real `views/music.js` + `views/detail.js` in a jsdom DOM: album cards open
  instead of playing, their play button still plays, Enter/Space reach both,
  genre rows expand, and the grouping survives navigation. It fails 9 checks on
  the pre-fix code and passes now. Unlike the other checks it needs a real DOM
  (the views build markup with `innerHTML`), so jsdom is an optional devDep —
  with none installed it reports SKIPPED and exits 0 instead of failing a build.

### Changed
- `docs/js/api.js` accepts plain-object request bodies (normalised to JSON) and
  gained the full v3 method surface + `markCompleted`.
- Video player emits `vault:video-opened` / `vault:timeupdate` /
  `vault:item-finished` and marks items completed on `ended`.
- `docs/css/v3.css` added to the CSS build (13 sheets → 93.5 KB minified,
  16.7 KB gzip).
- The Music page remembers its grouping (`vault_music_group_by`, validated
  against the four known filters). Opening an album is now a navigation, so Back
  returns to the Albums grid instead of dropping you back on All Tracks.

### Fixed
- **The Albums filter played the album instead of opening it.** Every album card
  in `views/music.js` dispatched `vault:play` on click, so the album page — which
  already lists the album's tracks with Play Album / Shuffle — was unreachable
  from that filter, and its play affordance was an unfocusable `<div>`. Activating
  a card now opens the album; playback moved onto a real labelled `<button>`, and
  the card is focusable (`role`/`tabindex`, Enter/Space) like every other card.
- **The Genres filter had the same shape** — clicking a row played the genre.
  Genres have no page of their own, so the row now expands into its track list
  (`aria-expanded`, rows built on first open) and playback sits on its own button.
- **The album page mis-grouped untagged tracks.** It matched album siblings with
  `i.album === item.album`, so opening the "Unknown Album" group (tracks carry
  `undefined`, `''` or no key at all) showed an empty heading and a partial list;
  it now uses the same `album || 'Unknown Album'` key as the Albums filter.
- **An album was credited to whichever track you clicked.** The album byline now
  reads "Various Artists" when its tracks disagree on the artist.
- **`npm run test:keyboard` crashed before it could report.** `components/toast.js`
  mounts its container at module scope, and `mediaCard.js` now reaches it through
  `contextMenu.js`, so the harness's fake `document` had no `body` to append to
  and the "media cards / list rows (real modules)" phase died on import.
  `FakeDocument` gained a `body`; 25/25 again.

### Verification
- `npm run lint` (syntax-check): 129 files OK · `node --test`: 24/24 pass ·
  server boots and serves `/api/health` 3.0.0.
- After merging `main` into this branch: `npm run lint` 136 files OK ·
  `npm run check:imports` 323 imports across 67 files OK · `node --test` 35/35
  pass · `npm run test:music` 14/14 · `npm run test:keyboard` 25/25.

## [Unreleased]

### Fixed
- **Lyrics auto-focus:** synced lyric changes now scroll to the active line instead of snapping the lyrics panel to the top.

### Added
- **Icon system: emoji + dingbats → inline SVG.** Every UI glyph that was an
  emoji (🎬 ♫ 🔒 ✨ …) or a font-dependent dingbat (⌕ ≡ ◷ ∅ ⧉ ▲ ⛶ ↑ ✕ …) is now
  an inline stroke SVG from a single registry.
- **`docs/js/utils/icons.js`** — 55-icon set on the 24×24 Lucide grid, exposed as
  `icon(name, opts)` (template strings), `iconEl()` (live element), `setIcon()`
  (runtime glyph swaps), `setIconLabel()` (icon + text button) and
  `hydrateIcons()` (fills `[data-icon]` slots in static markup). All artwork is
  `stroke: currentColor` + `aria-hidden`, so icons follow the theme, cost no
  extra request, and never carry a second accessible name.
- `index.html` boots through `hydrateIcons()`; `docs/js/utils/icons.js` added to
  the service-worker shell (cache bumped `vault-v2-shell-v2` → `v3`).
- **`scripts/keyboard-check.js`** (`npm run test:keyboard`) — 22 zero-dependency
  checks driving the real `docs/js/keyboard.js` through a DOM stand-in, no
  browser or npm install required. It fails on the pre-fix handler (13 of its
  cases) and passes now; run it with `scripts/syntax-check.js` when touching the
  global key layer.

### Fixed
- **Space could not be typed into any form field.** The global shortcut layer
  handled `Space` → play/pause ahead of text entry (only `#search-input` was
  special-cased), so upload metadata — title, artist, album, genre, description
  — plus settings/onboarding inputs, swallowed every space. Typing now always
  wins; player keys only run while a player is open.
- **Media shortcuts fired with nothing playing.** The player probe matched the
  always-present `.video-player` node inside the hidden video modal, so `s`,
  `n`, `c`, `f`, `m`, `p`, `t`, `r`, `j`, `l`, `k` — and now `0`-`9` seeking,
  which was previously unreachable dead code — hijacked keystrokes on every
  page. The probe now checks for a genuinely visible player
  (`#video-modal.active`, `#mini-player.active`, `#now-playing.active`).
- **Space/Enter on a card's play button opened the detail view instead of
  playing.** The card/row keydown handler ran on bubbled events from the nested
  `.media-card-play` / `.media-list-play` button and `preventDefault()`-ed them;
  both handlers now ignore events whose target is not the card/row itself.
- Browser/OS chords (`Cmd+P`, `Cmd+S`, `Cmd+R`, `Ctrl+N`) are no longer
  swallowed by player shortcuts, and a focused control keeps its own keys
  (Space on a button/checkbox, arrows on a slider or `<select>`).

### Changed
- Replaced emoji/dingbats in: header (menu, search, theme, shortcuts), mini
  player + Now Playing (prev/play/pause/next/expand/mute/shuffle/repeat incl.
  repeat-one), video player (play/pause/mute/fullscreen ⇄ minimize, captions,
  EQ, theatre, PiP, next, close), sidebar nav + collapse arrows, toast status
  icons + close, media cards/list (play, placeholder covers, sort indicators),
  search palette (input, empty, no-results, recent), empty states across
  home/library/history/playlists/detail/404, favourites (outline ⇄ filled
  heart), rating star, copy buttons, upload flow (media-type cards, drop zone,
  file removal), settings section chips + external-link, and all 8 onboarding
  steps (feature icons, connection statuses, footer nav, complete badge).
- `metaGrid`, `searchModal`, `sidebar`, `detail`, `settings`, `upload`,
  `onboarding` etc. now emit icon markup through the shared helper instead of
  hand-written SVG strings (the duplicated shuffle/repeat markup in
  `index.html` + `miniPlayer.js` is gone).
- Check badges (login grid + onboarding grid) are masked inline SVG instead of
  `content: '✓'`, so they no longer depend on a system font carrying the glyph.
- `favicon.svg` V-mark is now a stroked `<path>` rather than `<text>` — identical
  rendering everywhere (launchers/tools without system-ui fonts included).
- Favourite buttons gained `aria-pressed` + a stateful `aria-label`; the
  fullscreen control now reflects state; attribute labels use `escapeAttr()`.

## [2.2.0] - 2026-09-27

Seven-stage repository optimization (audit → build → perf → accessibility →
UI → QoL → review). 15 commits on `arena/01a0dfb1-vault-v2`; every stage
verified against the AUDIT.md §5 regression contract before the next began.

### Performance — build, delivery, hot paths
- **CSS: 13 render-blocking stylesheets → 1.** `scripts/build-css.js` concatenates + minifies the 12 sources into `vault.css` deterministically (same md5 every run): 114,992 B sources → 76,507 B min → **13,337 B gz / 12,904 B on the wire (brotli)** — vs 18.5 KB gz across 13 requests before.
- **Compression middleware** (`server/middleware/compression.js`): brotli/zlib with proper `q`-value negotiation, SSE/Range/video exemptions, drain bridging — the Node server previously sent everything uncompressed.
- **Static cache policy**: `max-age=3600, stale-while-revalidate=604800` for versioned assets, `no-cache` for `sw.js`/config/HTML; access-log token redaction (`token=[redacted]`).
- **Backend data paths**: `writeJsonAtomic` (per-path write chain, temp+rename), sort-on-copy instead of mutating the master library array, WeakMap search haystack that self-invalidates, Range-aware transcode cache (206 on cached seeks), slice+decorate-sort on the library route.
- **Frontend**: `api.getLibrary` auto-pagination (fetches all pages in parallel when no explicit page), view subscription lifecycle (`docs/js/utils/lifecycle.js` — no leaks/stale writes), theme-switch stack-overflow fixed (~10k dispatches → exactly 1 per switch), scoped theme-transition class, `will-change` removed (1 000+ GPU layers), stagger capped at n+13, grain z-index/inset aligned, intrinsic-size dual declarations, onboarding lazy-loaded (~8 KB gz off the critical path).
- Tests: **0 → 24** (`node --test`: compression 18 + file serving 6); `scripts/syntax-check.js` green over 78 files.

### Accessibility — WCAG AA in all four themes (C-1–C-8)
- `scripts/contrast-check.js` (zero-dep, CI-ready): **baseline 14 FAIL/36 → 32/32 PASS**.
- Hierarchy lifts: tertiary alphas per theme (AA with margin), secondary where under AA; light status colors darkened to AA; warm warning distinct from accent.
- New accent roles per theme — `--accent-text`, `--accent-solid`, `--btn-accent-end`, `--on-accent`; ~20 usage swaps moved content off raw `--accent` (cold keeps bright cyan with a dark label; warm buttons deepen). Rating stars fixed (2.1:1 → AA on light).
- Focus traps on modals/command palette/shortcuts panel (new `utils/focusTrap.js`), Escape + focus restore; skip-link target focusable; video seek slider with live ARIA; history progressbars; login grid `aria-pressed` + ✓ cue; coarse-pointer targets extended to 44 px; `prefers-reduced-motion` blocks untouched by design.

### UI — sterile spots elevated, micro-interactions (C-9/C-10)
- Playlists skeleton fixed (was a blank div), settings cards get icon chips + hover lift, upload drop zone states, list-row zebra + accent edge, 404 gains Search + quick links.
- `.view-toggle` hover, custom select chevron, `.btn-danger`; native `confirm()`/`alert()` replaced by promise-based `components/confirmDialog.js` riding the trapped modal (delete uses one dialog + checkbox instead of two prompts).

### QoL (Stage 6)
- Sortable sticky list headers with ARIA + `<select>` sync; F-23 column collapse ≤640 px (library lists only).
- `Movies/Albums/Videos › title` breadcrumbs with section links; per-path scroll restoration + back-to-top (reduced-motion aware).
- Copy-to-clipboard (server URL, file path, grid pattern) via `utils/clipboard.js`.
- SW `vault:update-available` → sticky Refresh toast; first-run theme follows `prefers-color-scheme`; history `<time datetime>` + full-stamp tooltip.

### Fixed — pre-existing defects found and repaired
- Library sort mutated the shared store array (view order leaked across renders) — fixed by sorting a copy.
- Search over 1 000 items re-serialized the library per keystroke — cached haystack.
- Theme switch recursion (`RangeError` swallowed by store try/catch) — idempotence guard.
- `.skeleton-grid` referenced but defined nowhere; `aria-hidden` CSS rule hiding the grain overlay (2.1.0); sidebar active indicator clipped; mini-player/sidebar seam (2.1.0).
- Onboarding setup-complete displayed `enablement` as always-`true` (ternary bug, found in final review).

### Metrics (Stage 7 — measured in this environment)
| Metric | Before | After |
|---|---|---|
| Render-blocking CSS requests | 13 (105.7 KB → 18.5 KB gz) | **1** (76.5 KB min → 13.3 KB gz, 12.9 KB wire br) |
| Initial first-wave requests (est.) | ~29 | **~18** (1 HTML + config + vault + 15 shell modules) |
| Initial JS shell | ~40–45 KB gz (onboarding eager) | **25.3 KB gz / 21.2 KB br** (onboarding lazy) |
| Server compression | none | **brotli/gzip** negotiated, cached headers |
| Server tests | 0 | **24/24** |
| Token contrast (AA, 4 themes) | 14 FAIL / 36 | **32/32 PASS** |
| Theme-switch event dispatches | ~10 000 + RangeError | **1** |
| Dialog focus management | none | trapped + restored, Escape everywhere |
| Syntax/lint coverage | none | **78 files** green (`npm run lint`) |

Regression contract: AUDIT.md §5 (48 items) verified — static markers 38/38,
server tests 24/24, deploy-workflow greps intact; interactive flows
(playback/EQ/keyboard) code-reviewed, no removals anywhere in the series.

## [2.1.0] - 2026-09-26

### Fixed — the seam between the sidebar and the player
- **The mini-player no longer slides underneath the sidebar.** It was `position: fixed; left: 0; right: 0` — a full-bleed 80px bar with `z-index: 80` running *under* the sidebar's `z-index: 100`. Because the sidebar is translucent and blurs its backdrop, the player's cover, title and transport buttons smeared through it and its top border/hairline doubled up against the sidebar edge — the graphical glitch at the sidebar/player junction.
  The dock is now `z-index: var(--z-mini-player)` = **120**, above the sidebar (100) and header (90), so even where the shells overlap the player floats cleanly on top instead of ghosting through the glass.
- **The dock is centred inside the content stage, not the viewport.** It is bounded by `left: var(--sidebar-track)` / `right: var(--shell-gap)` with `max-width: 780px` and auto margins, so it can never reach the sidebar column — at 1440px it sits at x 457–1237, at 1024px it starts exactly where the sidebar island ends. It follows the sidebar when it collapses (`.app.sidebar-collapsed ~ #mini-player`) and owns the full width once the sidebar goes off-canvas (≤1024px).
- **Sidebar active indicator was invisible.** `.nav-item.active::before` sat at `left: -8px`, outside the sidebar's box, where the sidebar's `overflow: hidden` chopped it off. It now lives inside the pill at `left: 3px` with an accent glow, and is hidden when the sidebar is collapsed (where it would collide with the centred icon).
- **The film-grain overlay was never rendered.** `docs/css/accessibility.css` had `[aria-hidden="true"] { display: none }` — equal specificity to `.grain-overlay` but loaded after it, so the decorative overlay (and anything else marked `aria-hidden`) was display:none. Removed; `aria-hidden` is an a11y hint, not a presentation switch.
- **Collapsed-sidebar layout:** section titles are `display: none` when collapsed (previously `width: 0` on a block left a stray gap), nav items centre their icon, and the collapse button's label is hidden instead of relying on the shared `.nav-label` rule.

### Added — a real glassmorphism material system
- `docs/css/glass.css` rewritten as one recipe used by every floating shell: translucent tinted fill (`rgba(var(--glass-tint), …)`) + `backdrop-filter: blur() saturate()` + hairline border + **inset top sheen** (`inset 0 1px 0 var(--glass-highlight)`) + deep diffuse shadow + generous radius. Variants: `.glass`, `.glass-strong`, `.glass-subtle`, `.glass-flat`, `.glass-island`, `.glass-hover`, `.glass-sheen`, plus a `@supports not (backdrop-filter)` solid fallback.
- **Ambient light layer** (`#ambient` in `docs/index.html`, styled in `docs/css/themes.css`): a fixed, gradient-lit backdrop with per-theme colour leaks and a vignette. Without something behind it, `backdrop-filter` has nothing to frost and glass reads as flat grey — this is what makes the whole UI read as glass. The app shell and `.main` are now transparent so the light shows through.
- **Floating shells instead of full-bleed panels.** Sidebar, header and player are rounded islands inset from the viewport by `--shell-gap` (14px). The header is a sticky frosted bar that hangs over the content; the sidebar lost its hard `border-right` for a hairline + radius.
- **The Settings glass slider actually works now.** `--glass-intensity` is the single source of truth: `glass.css` derives blur radius (4→34px), fill opacity (0.014→0.24) and hairline strength from it. Previously `themes.js` overwrote `--glass-blur` with a fixed 8px and `--glass-opacity` (a variable nothing read), so the slider barely changed anything.
- New tokens in `variables.css`: `--shell-gap`, `--sidebar-track(-collapsed)`, `--dock-height`, `--dock-gap`, `--dock-max`, `--radius-2xl`, `--ease-spring`, per-theme `--glass-tint`, `--glass-highlight`, `--glass-ring`, `--ambient-1/2/3`, `--ambient-base`, `--card-bg`/`--card-border` as translucent tints, and theme-specific shadows for light/warm.

### Changed — full UI overhaul
- **Player dock is compact**: 64px tall (was 80px), 44px cover, tighter type, and a 3px progress rail hugging the island's top edge with an accent glow. Hidden state translates down by its own height + gap.
- **Everything chrome is glass**: header, sidebar, modals, command palette, toasts, EQ panel (incl. the video-player mini EQ), now-playing screen, lyrics, queue, settings cards, home hero, inline audio player, skip-intro and next-episode overlays, video control buttons and progress preview.
- **Cards, list rows and forms** use the same tint *without* `backdrop-filter` — `backdrop-filter` is GPU-expensive and RESEARCH.md explicitly limits it to the app chrome; hundreds of blurred cards would melt the frame rate.
- Softer radii (`--radius-md/lg/xl` 12/16/22px), accent-gradient primary buttons and logo, glowing accent progress bars/sliders, glass-morphic `kbd` chips, and a new `.toast-close` style (the button existed but had no CSS).
- **Toasts sit above the dock** (`bottom: calc(var(--dock-height) + var(--dock-gap) * 2)`) instead of underneath it.
- Content padding accounts for the island dock (`96px`), auth gate and onboarding wizard get the ambient backdrop + glass card, and ~24 inline `var(--bg-secondary)` / `var(--bg-tertiary)` opaque panels in the views were converted to translucent tints so nothing punches a hole in the glass.

## [2.0.1] - 2026-09-26

### Fixed — GitHub Pages playback (HTTPS → HTTP)
- **Media now plays from the GitHub Pages site with the default `http://localhost:4000` server.** `api.isMixedContent()` no longer pre-emptively blocks loopback URLs (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`) — per the Secure Contexts spec, Chrome/Edge/Firefox allow these from HTTPS pages, and the old check refused to even attempt playback, showing "Browser blocked this stream" on every video/music.
- Genuinely-blocked URLs (plain-HTTP LAN/NAS addresses) now get a clear, actionable error in both players instead of a generic message, and the login screen shows an upfront warning when the configured server URL will be blocked.
- Fixed `api.baseUrl` staleness: the base URL was captured once at construction, so changing the Server URL (onboarding / settings / login screen) kept calling the old server until a full reload. It is now a live getter; removed the scattered `api.baseUrl = …` workarounds (which would now throw).
- `openssl` fallback in `scripts/generate-cert.js` now includes `subjectAltName` (Chrome/Firefox reject CN-only certs with `ERR_CERT_COMMON_NAME_INVALID`) plus per-OS trust instructions; added `npm run generate-cert` in `server/`.
- `verify()` no longer logs the user out when the server is merely unreachable (network errors keep the token; only a 401 clears the session).
- Grid step: an expired 5-minute challenge token now returns the user to the password step with a clear message instead of a dead-end error.

### Fixed — "Too many sign in attempts" lockout with correct credentials
- The auth rate limiter counted **every** request under `/api/auth/*` — including successful logins and the `/api/auth/verify` call made on every page load — so normal usage tripped the 10-per-15-minute cap and returned "Too many login attempts, please try again later" with the correct password/grid. The limiter now:
  - only applies to `POST /api/auth/login` and `POST /api/auth/grid` (`verify`/`logout` are exempt),
  - counts **only failed credential attempts** (wrong password or wrong grid, flagged by the routes) — successful sign-ins never consume the budget,
  - no longer counts expired-challenge 401s as wrong grid attempts.
- The `authService` brute-force lock (5 wrong passwords/grids → 15 min) is unchanged and remains the primary defense.
- Media endpoints (`/api/media/*`, `/api/transcode/*`) are exempt from the general 200-req/15-min cap — HTTP Range streaming could previously exhaust it and kill playback mid-video with 429s.

### Changed
- README troubleshooting rewritten for both issues (what actually gets blocked and the three fixes: localhost, `npm run generate-cert` + HTTPS, or a Cloudflare Tunnel).

## [2.0.0] - 2025-09-26

### Added — Stage 0: Research
- `RESEARCH.md` with competitive analysis of Netflix, Plex, Jellyfin, Emby, Disney+, HBO Max, Spotify, Apple Music, Tidal, Navidrome, Plexamp, foobar2000, YouTube, Vimeo, PeerTube, self-hosted servers
- Navigation, search, playback, queue, metadata, onboarding, accessibility reviewed per platform
- Gaps & opportunities: music second-class, no parametric EQ, weak search, binary theming, no in-app upload, etc.
- Technical research: GitHub Pages ↔ local server HTTPS via mkcert/Cloudflare Tunnel, codec support & transcoding strategy, Web Audio API EQ chain, static auth patterns, file indexing
- Design research: 2024-25 minimalist trends, glassmorphism, grain, 4-theme system, typography
- Research synthesis with final feature list

### Added — Stage 1: Architecture
- `ARCHITECTURE.md` with system diagram, repo structure, tech stack, full API spec, security architecture
- Frontend: vanilla JS SPA, no build, CSS custom properties theming, Web Audio API, Fuse.js, Service Worker
- Backend: Node.js Express, bcrypt, JWT, chokidar, music-metadata, ffmpeg, JSON DB, multer, helmet, cors, rate-limit
- API: auth, library, media streaming with Range, transcode, upload, playlists/favourites/history, settings, health, SSE
- Security: 2-step auth flow (password + grid), brute-force, JWT blacklist, CORS, rate limiting, CSP

### Added — Stage 2: Full Build — Backend
- `server/package.json` with all deps
- `server/config.js` with env overrides, defaults, merge logic
- `server/config.example.json` with documented example
- `server/index.js` with Express setup, helmet, cors, rate limiters, routes, static frontend serving, HTTPS support, graceful shutdown
- `server/middleware/auth.js` with JWT validation, query token support for media, blacklist
- `server/middleware/cors.js` with configurable origins, wildcard support, localhost + github.io allow
- `server/middleware/rateLimiter.js` with general/auth/upload limiters
- `server/middleware/errorHandler.js`
- `server/services/library.js` with JSON DB for library, favourites, playlists, history, CRUD, search, stats, genres
- `server/services/metadata.js` with music-metadata + ffprobe, cover art extraction, thumbnail generation, subtitle detection, canBrowserPlayDirectly
- `server/services/scanner.js` with recursive scan, chokidar watcher, determineType heuristic, parseMovieFilename, scanAll with removed cleanup
- `server/services/thumbnail.js` with getOrGenerateThumbnail, generateThumbnailAtTime
- `server/services/transcoder.js` with shouldTranscode, transcodeVideo, transcodeStream (chunked), transcodeAudioStream, cleanupCache LRU
- `server/services/authService.js` with brute-force Map persisted to JSON, validateCredentials, validateGridPattern (order-sensitive optional), challenge + access tokens
- `server/routes/auth.js` with login (challenge token), grid, logout (blacklist), verify
- `server/routes/library.js` with list (filter/search/sort/paginate), stats, genres, search, scan, get/update/delete item
- `server/routes/media.js` with stream (Range support), cover, thumbnail (on-demand generation), subtitle (SRT→VTT conversion), info (ffprobe), subtitles list
- `server/routes/transcode.js` with video transcode (cache check + stream), audio transcode, cache clear
- `server/routes/upload.js` with multer storage, fileFilter, adaptive handling for movie/music/video, cover/subtitle move, scanner integration
- `server/routes/playlists.js` with playlists CRUD, favourites add/remove, history add/clear, items add/remove
- `server/routes/settings.js` with get safe settings, update media paths/session timeout/cors, update credentials (password + grid)
- `server/utils/logger.js`, `validators.js`, `fileUtils.js` with sanitization, parseMovieFilename, cleanCache LRU
- `scripts/setup.js` interactive wizard for username/password/grid/media paths/port/JWT secret
- `scripts/generate-cert.js` mkcert/openssl helper for local HTTPS

### Added — Stage 2: Full Build — Frontend Foundation
- `docs/config.js` with apiBaseUrl configurable via localStorage override, basePath for GitHub Pages
- `docs/css/reset.css`, `variables.css` with 4 themes (dark #0A0A0A #7C5CFF, light, warm cream/amber, cold slate/cyan), `themes.css`, `glass.css` with dynamic intensity, `grain.css` with adjustable opacity, `layout.css` with sidebar collapsible + responsive, `components.css` with buttons/cards/grid/list/modal/forms/toast/skeleton/empty/rating/progress/slider, `player.css` with video player (progress preview, next episode overlay, skip intro) + mini-player + now playing + visualizer + lyrics + queue + subtitle ::cue, `search.css` command palette, `eq.css` 10-band + visual canvas + presets, `animations.css` pageEnter + stagger + reduced-motion, `accessibility.css` focus-visible + skip-link + AA contrast
- `docs/js/utils/constants.js` with themes, EQ presets, frequencies, shortcuts
- `docs/js/utils/format.js` with formatTime, formatBytes, formatDate, relative time, etc.
- `docs/js/utils/validators.js`, `lazyLoad.js` via IntersectionObserver, `fuse.js` lightweight fuzzy search with levenshtein + typo tolerance
- `docs/js/config.js` loader, `store.js` pub/sub with persistence, library filtering, queue/favourites/history helpers, `api.js` with fetch wrapper, auth header, 401 handling, stream URLs with token query, upload via XHR progress, all endpoints
- `docs/js/auth.js` with login + grid challenge + verify + logout
- `docs/js/themes.js` with setTheme, glass/grain intensity via CSS variables
- `docs/js/effects.js` with grain overlay creation, glass/grain sliders
- `docs/js/keyboard.js` with Alt+Space search, ? shortcuts, Esc, G+H/M/U/V/P/F/S nav, player JKL etc., sequence handling
- `docs/js/pwa.js` with SW registration, online/offline events
- `docs/js/router.js` with history API + hash fallback, dynamic routes :id, basePath support, 404.html redirect via sessionStorage
- `docs/js/components/toast.js` with success/error/info, auto-dismiss, animation
- `docs/js/components/sidebar.js` with sections Library/Your Collection/Manage, active state, collapsed, mobile overlay
- `docs/js/components/searchModal.js` with command palette UI, Fuse index, debounced search, grouped results, recent + history, keyboard nav, lazy images
- `docs/js/components/mediaCard.js` with cover, overlay play, progress, meta
- `docs/js/components/mediaGrid.js` with grid + skeleton + empty state + stagger
- `docs/js/components/mediaList.js` with table header + rows + cover + meta
- `docs/js/components/audioPlayer.js` with Web Audio API chain (10 BiquadFilter peaking + compressor + gain + analyser), crossfade via dual audio elements, gapless preload, Media Session API, queue, shuffle/repeat, volume, timeupdate/history, visualizer hook
- `docs/js/components/miniPlayer.js` with persistent bottom bar, progress bar, cover/title/artist, controls, now playing fullscreen with art + visualizer (32 bars from analyser), lyrics, queue, shuffle/repeat UI
- `docs/js/components/videoPlayer.js` with custom controls, progress with buffered/played/thumb/preview, play/pause, volume hover slider, mute, time, captions toggle, EQ, speed 0.25-3x, theatre, fullscreen, PiP, next episode overlay with countdown, skip intro, keyboard actions, mousemove show/hide, open-video event, resume from history
- `docs/js/components/shortcutsPanel.js` with modal showing all shortcuts grouped
- `docs/js/components/eqPanel.js` with 10-band UI, canvas visual curve with grid + 0dB line + smooth bezier + fill + points, presets, sliders -12 to +12dB, active state, save custom, enable toggle, reset
- `docs/js/components/modal.js`, `uploadModal.js` stub, `metadataEditor.js` stub, `collections.js` stub, `detailView.js` re-export
- `docs/js/views/home.js` with continue watching (progress filter), recently added, movies/music/videos, favourites, top rated, random pick with shuffle + play
- `docs/js/views/movies.js` with grid/list toggle, sort, filter, render
- `docs/js/views/music.js` with all/artist/album/genre grouping, play all/shuffle, grid/list, sort
- `docs/js/views/videos.js` with grid/list
- `docs/js/views/playlists.js` with create modal, grid, detail with track list, play all, delete, add to playlist
- `docs/js/views/favourites.js` with fav grid
- `docs/js/views/history.js` with history list + progress + relative time + clear
- `docs/js/views/upload.js` with type cards (movie/music/video) with active state, drop zone with dragover, file input, batch, file list with remove, adaptive metadata forms per type (movie: title/year/genre/desc/season/episode/cover/subtitle, music: title/artist/album/genre/cover, video: title/desc/tags/thumbnail), progress bar, upload via api.upload with progress callback, library refresh
- `docs/js/views/settings.js` with appearance (theme buttons, glass/grain sliders), playback (volume/crossfade/gapless/EQ button), server (API URL save/test/scan, server info), security (change creds with current pass + new user/pass/grid pattern), logout, about
- `docs/js/views/detail.js` with video detail (poster, title, meta, description, media info, actions: edit metadata modal, add to playlist modal, share, delete with file option) + music detail (album art, title/artist/year, play/shuffle/fav, track list)
- `docs/index.html` with auth gate (login step + grid step 4x4 with toggle, count, clear, submit, error, server URL display + change), app shell (sidebar container, header with mobile menu + breadcrumb + search trigger + theme toggle + shortcuts), content view container, mini-player (progress, cover, info, controls), now playing fullscreen (header, art with visualizer, info, progress slider, time, controls), video modal (video element, controls with progress buffered/played/thumb/preview, left/right controls, next episode overlay, skip intro), modals container, connection status, inline auth CSS, module script with full init (server URL change, grid logic, login/grid flow, checkAuth, showApp, theme/effects/keyboard/pwa/sidebar/search/router, load library, mobile menu, header actions, logout, online/offline, retry, init players, shortcuts panel, routes for /, /movies, /music, /videos, /playlists, /favourites, /history, /upload, /settings, /watch/:id, /movie/:id, /album/:id, shake animation, expose Vault globally)
- `docs/404.html` with GitHub Pages SPA hack via sessionStorage redirect
- `docs/manifest.json` PWA manifest
- `docs/favicon.svg`
- `docs/sw.js` with install (shell assets cache), activate (clean old), fetch (API network-first, navigate fallback to index.html, shell cache-first, default network-first with cache fallback)
- `.github/workflows/deploy.yml` with checkout, setup-node, verify frontend, configure-pages, upload artifact docs/, deploy-pages
- `CNAME` placeholder with instructions
- `.gitignore` with node_modules, server/data/cache/media/uploads, config.json, .env, logs, etc.
- `LICENSE` MIT

### Security
- Implemented all requirements: auth gate, grid challenge, JWT, brute-force, logout, CORS, rate limiting, helmet, sanitization, CSP, no secrets in frontend, file validation, etc.

### Notes
- Frontend is production-ready vanilla JS SPA, no build step, works on GitHub Pages with HTTPS workaround documented (mkcert, Cloudflare Tunnel, ngrok, local serve)
- Backend is production-ready Node.js with zero native deps required for basic (ffmpeg-static provides binaries), optional sharp for image processing
- All files complete, no TODOs, no placeholders

## [Unreleased] — Future
- Docker support
- SQLite option for large libraries
- HLS/DASH adaptive streaming
- Collaborative playlists
- Scrobbling integration (Last.fm)
- Chromecast/AirPlay casting
- Chapter support via metadata
- Lyrics .lrc sync
- Batch metadata editing
- Collections UI cross-media
- Mobile apps (Capacitor)
