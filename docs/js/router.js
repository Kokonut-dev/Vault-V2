/**
 * Simple SPA router — history API with correct basePath detection.
 * Fixes: GitHub Pages vs local server basePath, async handler races,
 * unhandled promise rejections, missing /home alias.
 */
import { getBasePath } from './config.js';
import { icon } from './utils/icons.js';
import { recoverFromStaleModule, installStaleModuleGuard, isStaleModuleError } from './utils/staleModule.js';

export class Router {
  constructor() {
    this.routes = new Map();
    // Old paths that now live elsewhere (addRedirect), e.g. /favourites → /liked.
    this.redirects = new Map();
    this.currentRoute = null;
    this.basePath = getBasePath();
    this.useHash = false;
    this.navId = 0;
    this._inited = false;
    this._scrollMem = new Map(); // path → scrollY, capped (QoL4)
    // Remember which navigation the user scrolled during (wheel/touch/keys).
    this._userScrollNav = 0;
    const markUserScroll = () => { this._userScrollNav = this.navId; };
    for (const ev of ['wheel', 'touchmove', 'keydown']) {
      window.addEventListener(ev, markUserScroll, { passive: true });
    }
    this._onClick = this._onClick.bind(this);
    // How the next handleRoute was triggered: 'push' | 'replace' | 'pop'.
    // Page transitions use it (with path depth) to pick a direction.
    this._navType = 'push';
    this._onPopState = () => {
      // A fragment-only change (Settings sections, #hash deep links) on the
      // same route is not a navigation.
      if (!this.useHash && this.currentRoute === this.getCurrentPath()) {
        this._fragmentChanged();
        return;
      }
      this._navType = 'pop';
      this.handleRoute();
    };
    this._onHashChange = () => {
      // Adopt hash routing on the fly: a "#/…" link clicked on a page that
      // was opened without a hash must still navigate, not just change the URL.
      if (!this.useHash && window.location.hash.startsWith('#/')) this.useHash = true;
      if (!this.useHash) return;
      if (this.currentRoute === this.getCurrentPath()) {
        this._fragmentChanged();
        return;
      }
      this.handleRoute();
    };
    this._onNavigate = (e) => {
      const page = e.detail?.page || '';
      if (page === 'home' || page === '') this.navigate('/');
      else this.navigate(`/${String(page).replace(/^\//, '')}`);
    };
  }

  addRoute(path, handler) {
    const normalized = this.normalizePath(path);
    this.routes.set(normalized, handler);
  }

  /**
   * Send an old path to its new home: the URL is rewritten in place (no extra
   * history entry, ?query and #fragment kept) and the new page renders, so
   * bookmarks and links to a removed page keep working.
   */
  addRedirect(from, to) {
    this.redirects.set(this.normalizePath(from), this.normalizePath(to));
  }

  normalizePath(path) {
    let p = path || '/';
    if (this.basePath && p.startsWith(this.basePath)) {
      p = p.substring(this.basePath.length);
    }
    if (!p.startsWith('/')) p = '/' + p;
    // Strip index.html leftovers
    if (p.endsWith('/index.html')) p = p.slice(0, -'/index.html'.length) || '/';
    if (p !== '/' && p.endsWith('/')) p = p.slice(0, -1);
    return p || '/';
  }

  _fragmentChanged() {
    window.dispatchEvent(new CustomEvent('vault:fragment-changed', { detail: { path: this.currentRoute, fragment: this.getFragment() } }));
  }

  /** Strip "?query" and "#fragment" — routes only match on the path. */
  stripFragment(path) {
    return String(path || '/').split(/[?#]/)[0] || '/';
  }

  getCurrentPath() {
    if (this.useHash) {
      const hash = window.location.hash.substring(1) || '/';
      return this.normalizePath(this.stripFragment(hash));
    }
    let path = window.location.pathname || '/';
    if (this.basePath && path.startsWith(this.basePath)) {
      path = path.substring(this.basePath.length);
    }
    if (!path) path = '/';
    return this.normalizePath(path);
  }

  hrefFor(path) {
    const normalized = this.normalizePath(path);
    if (this.useHash) return `#${normalized}`;
    return `${this.basePath}${normalized}` || '/';
  }

  /**
   * The in-page fragment of the current route ("live-tv" for
   * /settings#live-tv, or #/settings#live-tv in hash-routing mode).
   */
  getFragment() {
    const raw = this.useHash
      ? window.location.hash.substring(1).split('#').slice(1).join('#')
      : window.location.hash.substring(1);
    try { return decodeURIComponent(raw || ''); } catch { return raw || ''; }
  }

  /** Update the fragment without adding history entries or re-rendering. */
  setFragment(fragment) {
    const frag = fragment ? `#${encodeURIComponent(fragment)}` : '';
    if (this.useHash) {
      const route = this.getCurrentPath();
      window.history.replaceState(window.history.state, '', `#${route}${frag}`);
    } else {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', `${pathname}${search}${frag}`);
    }
  }

  navigate(path, replace = false) {
    // Keep any #fragment / ?query in the URL but route on the path alone.
    const raw = String(path || '/');
    const cut = raw.search(/[?#]/);
    const suffix = cut >= 0 ? raw.slice(cut) : '';
    const normalized = this.normalizePath(cut >= 0 ? raw.slice(0, cut) : raw) + suffix;
    const fullPath = this.basePath + normalized;
    this._navType = replace ? 'replace' : 'push';

    if (this.useHash) {
      if (replace) window.location.replace(`#${normalized}`);
      else window.location.hash = normalized;
      return;
    }

    const url = fullPath || '/';
    const routeOnly = this.normalizePath(cut >= 0 ? raw.slice(0, cut) : raw);
    if (suffix.startsWith('#') && routeOnly === this.currentRoute) {
      // Same page, different section: no re-render.
      window.history.replaceState(window.history.state, '', url);
      this._fragmentChanged();
      return;
    }
    if (replace) window.history.replaceState({ path: normalized }, '', url);
    else window.history.pushState({ path: normalized }, '', url);
    this.handleRoute();
  }

  _saveScroll(path) {
    if (!path || this._scrollMem.get(path) === window.scrollY) return;
    this._scrollMem.set(path, window.scrollY);
    if (this._scrollMem.size > 40) {
      this._scrollMem.delete(this._scrollMem.keys().next().value);
    }
  }

  // Back/forward returns to where you were; any other navigation starts at the
  // top, like a normal website. If the user scrolled while the view was
  // loading, leave them be. (Comparing positions doesn't work: swapping the
  // view shrinks the page and the browser clamps scrollY on its own.)
  _restoreScroll(path, type, navId) {
    const y = type === 'pop' ? (this._scrollMem.get(path) || 0) : 0;
    if (type === 'replace') return; // same page, new URL (filters, tabs)
    requestAnimationFrame(() => {
      if (this._userScrollNav !== navId) {
        // `instant`: html has scroll-behavior: smooth, which would animate
        // the jump on every page change.
        window.scrollTo({ top: y, behavior: 'instant' });
      }
    });
  }

  async handleRoute() {
    const gen = ++this.navId;
    let path = this.getCurrentPath();
    const redirect = this.redirects?.get(path);
    if (redirect) {
      if (this.useHash) {
        const rest = window.location.hash.substring(1).slice(this.stripFragment(window.location.hash.substring(1)).length);
        window.history.replaceState({ path: redirect }, '', `#${redirect}${rest}`);
      } else {
        const { search, hash } = window.location;
        window.history.replaceState({ path: redirect }, '', `${this.basePath}${redirect}${search}${hash}`);
      }
      path = redirect;
    }
    const from = this.currentRoute ?? null;
    const type = this._navType || 'push';
    this._navType = 'push';
    // Capture the outgoing page's position before views swap (QoL4)
    if (this.currentRoute && this.currentRoute !== path) this._saveScroll(this.currentRoute);
    const nav = {
      gen,
      path,
      from,
      type,
      isCurrent: () => this.navId === gen,
    };

    let handler = this.routes.get(path);
    let params = {};

    if (!handler) {
      for (const [routePath, routeHandler] of this.routes.entries()) {
        const match = this.matchDynamicRoute(routePath, path);
        if (match) {
          handler = routeHandler;
          params = match;
          break;
        }
      }
    }

    // Alias /home → /
    if (!handler && (path === '/home' || path === '/index.html')) {
      handler = this.routes.get('/');
    }

    if (!handler) {
      this.currentRoute = path;
      this.render404(path);
      window.dispatchEvent(new CustomEvent('vault:route-changed', { detail: { path, params } }));
      this._restoreScroll(path, type, gen);
      return;
    }

    this.currentRoute = path;
    try {
      await handler(params, nav);
    } catch (err) {
      if (!nav.isCurrent()) return;
      // A deploy happened while this tab was open: old modules are still in
      // memory and the new view can't link against them. Reload once.
      if (recoverFromStaleModule(err)) return;
      console.error('[Router] Handler error for', path, err);
      const stale = isStaleModuleError(err);
      const viewContainer = document.getElementById('view-container');
      if (viewContainer) {
        viewContainer.innerHTML = `
          <div class="empty-state" style="padding:40px;">
            <div class="empty-state-title">${stale ? 'Vault was updated' : 'Error loading page'}</div>
            <div class="empty-state-message">${stale
              ? 'A newer version is available. Reload to continue.'
              : this.escapeHtml(err.message || String(err))}</div>
            <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
              <button class="btn btn-primary" type="button" data-reload>Reload</button>
              <button class="btn btn-secondary" type="button" data-route="/">Go Home</button>
            </div>
          </div>
        `;
        viewContainer.querySelector('[data-reload]')?.addEventListener('click', () => window.location.reload());
      }
    }

    if (!nav.isCurrent()) return;
    window.dispatchEvent(new CustomEvent('vault:route-changed', { detail: { path, params } }));
    this._restoreScroll(path, type, gen);
  }

  render404(path) {
    const viewContainer = document.getElementById('view-container');
    if (!viewContainer) return;
    viewContainer.innerHTML = `
      <div class="empty-state" style="padding:60px 20px; text-align:center;">
        <div class="empty-state-icon">${icon('file-question', { size: 32 })}</div>
        <div class="empty-state-title" style="font-size:20px; font-weight:700; margin:12px 0;">Page not found</div>
        <div class="empty-state-message" style="color:var(--text-secondary); margin-bottom:20px;">The page <code>${this.escapeHtml(path)}</code> doesn't exist.</div>
        <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap; margin-bottom:16px;">
          <button class="btn btn-primary" type="button" data-route="/">Go Home</button>
          <button class="btn btn-secondary" type="button" id="not-found-search">${icon('search', { size: 16 })}<span>Search library</span></button>
        </div>
        <div style="font-size:13px; color:var(--text-tertiary);">
          Quick links:
          <a href="/movies" data-route="/movies" style="color:var(--accent-text);">Movies</a> •
          <a href="/music" data-route="/music" style="color:var(--accent-text);">Music</a> •
          <a href="/videos" data-route="/videos" style="color:var(--accent-text);">Videos</a> •
          <a href="/playlists" data-route="/playlists" style="color:var(--accent-text);">Playlists</a>
        </div>
      </div>
    `;
    viewContainer.querySelector('#not-found-search')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('vault:open-search'));
    });
  }

  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  matchDynamicRoute(routePattern, actualPath) {
    const patternParts = routePattern.split('/').filter(Boolean);
    const pathParts = actualPath.split('/').filter(Boolean);
    if (patternParts.length !== pathParts.length) return null;

    const params = {};
    for (let i = 0; i < patternParts.length; i++) {
      const patternPart = patternParts[i];
      const pathPart = pathParts[i];
      if (patternPart.startsWith(':')) {
        params[patternPart.substring(1)] = decodeURIComponent(pathPart);
      } else if (patternPart !== pathPart) {
        return null;
      }
    }
    return params;
  }

  _onClick(e) {
    if (e.defaultPrevented) return;
    if (e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest('[data-route]');
    if (!link) return;
    const path = link.getAttribute('data-route') || link.getAttribute('href');
    if (!path) return;
    e.preventDefault();
    this.navigate(path);
  }

  init() {
    this.basePath = getBasePath();
    // Hash routing only if the page was opened with a hash route
    this.useHash = window.location.hash.startsWith('#/');

    if (this._inited) {
      this.handleRoute();
      return;
    }
    this._inited = true;
    installStaleModuleGuard();

    window.addEventListener('popstate', this._onPopState);
    window.addEventListener('hashchange', this._onHashChange);
    document.addEventListener('click', this._onClick);
    window.addEventListener('vault:navigate', this._onNavigate);

    const redirect = sessionStorage.getItem('vault_redirect');
    if (redirect) {
      sessionStorage.removeItem('vault_redirect');
      this.navigate(redirect, true);
    } else {
      this.handleRoute();
    }
  }
}

export const router = new Router();
export default router;
