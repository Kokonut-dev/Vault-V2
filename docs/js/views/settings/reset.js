/**
 * Settings → Delete all data (factory reset of the server).
 *
 * Deletes everything Vault stored on the server — settings, profiles,
 * accounts, watch history, playlists, likes, the trash, backups, caches and
 * logs — and starts over at first-time setup. Media files are kept.
 *
 * Admin profiles only, and it needs the Vault password (plus the
 * authenticator code when two-step sign-in is on) and typing DELETE. The
 * server does the deletion on its next start (services/factoryReset.js), so
 * this page restarts it and then sends this browser to setup.
 */
import { api } from '../../api.js';
import { confirmDialog } from '../../components/confirmDialog.js';
import { escapeHtml } from '../../utils/format.js';
import { icon } from '../../utils/icons.js';
import { waitForServer, waitForServerDown, serverIsOnThisDevice, START_COMMAND } from '../../utils/serverLauncher.js';
import { section, group, row, fieldError, clearFieldError, applyFieldErrors, setReadOnly, busy } from './ui.js';
import { readOnlyNotice } from './server.js';

const uniqueLabels = (list = []) => [...new Set(list.map(item => item.label))];

export function resetSection(ctx = {}) {
  const s = section({
    id: 'reset',
    title: 'Delete all data',
    iconName: 'trash',
    scope: 'server',
    intro: 'Remove everything Vault has stored on this server and start over with first-time setup. Your media files stay where they are.',
  });

  const what = group('What happens', {
    description: 'This can’t be undone. Everyone is signed out, on every device.',
  });
  what.dataset.keywords = 'delete erase wipe remove factory reset start over clear all data history playlists profiles accounts settings';
  what.insertAdjacentHTML('beforeend', `
    <div class="reset-lists">
      <div>
        <p class="setting-label">Deleted</p>
        <ul class="reset-list" data-deletes>
          <li>Settings, the Vault password and sign-in grid</li>
          <li>All profiles and accounts, and every device’s sign-in</li>
          <li>Watch history, progress, likes, playlists and collections</li>
          <li>The trash (files you deleted in Vault)</li>
          <li>Backups, artwork, thumbnails, converted files and logs</li>
        </ul>
      </div>
      <div>
        <p class="setting-label">Kept</p>
        <ul class="reset-list" data-kept>
          <li>Your media files and folders</li>
        </ul>
      </div>
    </div>
    <p class="settings-callout is-info">${icon('info', { size: 15 })}<span>Want a copy first? Make a package in <a href="#transfer" data-goto-transfer>Move to another server</a>. It has your media, playlists, history, profiles and settings.</span></p>
  `);

  const form = group('Delete everything', {
    description: 'Vault restarts and opens first-time setup. Your library is found again when you add your media folders back.',
  });
  form.dataset.keywords = 'delete all data factory reset password confirm';
  const formNode = document.createElement('form');
  formNode.className = 'reset-form';
  formNode.noValidate = true;
  formNode.append(
    row({
      id: 'reset-password',
      label: 'Vault password',
      help: 'The password you sign in to Vault with.',
      control: '<input type="password" class="form-input" id="reset-password" autocomplete="current-password" required>',
    }),
    row({
      id: 'reset-totp',
      label: 'Authenticator code',
      help: 'Two-step sign-in is on, so enter the current 6-digit code from your authenticator app.',
      control: '<input type="text" class="form-input" id="reset-totp" inputmode="numeric" autocomplete="one-time-code" maxlength="10" spellcheck="false">',
    }),
    row({
      id: 'reset-confirm',
      label: 'Type DELETE to confirm',
      control: '<input type="text" class="form-input" id="reset-confirm" autocomplete="off" autocapitalize="characters" spellcheck="false">',
    }),
  );
  formNode.insertAdjacentHTML('beforeend', `
    <div class="reset-actions">
      <button type="submit" class="btn btn-danger" id="reset-start" disabled>${icon('trash', { size: 15 })}<span>Delete all data</span></button>
    </div>
    <div class="reset-report" role="status" aria-live="polite"></div>
  `);
  form.append(formNode);
  s.body.append(what, form);

  const password = formNode.querySelector('#reset-password');
  const totp = formNode.querySelector('#reset-totp');
  const totpRow = totp.closest('.setting-row');
  const confirmInput = formNode.querySelector('#reset-confirm');
  const startBtn = formNode.querySelector('#reset-start');
  const report = formNode.querySelector('.reset-report');
  totpRow.hidden = true;

  let plan = null;
  let confirmWord = 'DELETE';

  what.querySelector('[data-goto-transfer]').addEventListener('click', (event) => {
    event.preventDefault();
    ctx.select?.('transfer');
  });

  const ready = () => Boolean(plan && !plan.blocked?.length && password.value && confirmInput.value.trim() === confirmWord && (!plan.totpRequired || totp.value.trim()));
  const refreshButton = () => { startBtn.disabled = !ready(); };
  for (const input of [password, totp, confirmInput]) {
    input.addEventListener('input', () => { clearFieldError(input); refreshButton(); });
  }

  function paintPlan() {
    confirmWord = plan.confirmWord || 'DELETE';
    totpRow.hidden = !plan.totpRequired;
    const kept = what.querySelector('[data-kept]');
    const folders = (plan.kept || []).filter(k => k.label !== 'Helper programs (ffmpeg)');
    kept.innerHTML = `
      <li>Your media files and folders${folders.length ? `:<ul>${folders.map(k => `<li><code>${escapeHtml(k.path)}</code></li>`).join('')}</ul>` : ''}</li>
      <li>Helper programs Vault downloaded (ffmpeg)</li>`;
    const details = what.querySelector('[data-deletes]');
    details.insertAdjacentHTML('afterend', `<details class="reset-details"><summary>Exact folders and files</summary><ul>${
      (plan.deletes || []).map(d => `<li><code>${escapeHtml(d.path)}</code> <span class="row-meta">${escapeHtml(d.label)}</span></li>`).join('')
    }</ul></details>`);
    if (plan.blocked?.length) {
      const b = plan.blocked[0];
      report.innerHTML = `<p class="settings-callout is-error">${icon('alert-circle', { size: 15 })}<span>Vault can’t delete everything safely: <code>${escapeHtml(b.path)}</code> contains your ${escapeHtml(b.because.toLowerCase())} (<code>${escapeHtml(b.keptPath)}</code>). Move your media out of it first.</span></p>`;
    }
    refreshButton();
  }

  (async () => {
    try {
      plan = await api.factoryResetPlan();
      paintPlan();
    } catch (err) {
      if (err.code === 'ADMIN_REQUIRED' || err.status === 403 || err.status === 404) {
        setReadOnly(form, await readOnlyNotice(err));
        formNode.querySelectorAll('input, button').forEach((node) => { node.disabled = true; });
      } else {
        report.innerHTML = `<p class="settings-callout is-error">${icon('alert-circle', { size: 15 })}<span>Couldn’t check what would be deleted: ${escapeHtml(err.message)}</span></p>`;
      }
    }
  })();

  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (confirmInput.value.trim() !== confirmWord) {
      fieldError(confirmInput, `Type ${confirmWord} to confirm`);
      confirmInput.focus();
      return;
    }
    if (!ready()) return;

    const { confirmed } = await confirmDialog({
      title: 'Delete all Vault data?',
      message: 'Settings, profiles, accounts, watch history, playlists, the trash and backups are deleted for good, and everyone is signed out. Your media files are kept. This can’t be undone.',
      confirmText: 'Delete everything',
      danger: true,
    });
    if (!confirmed) return;

    busy(startBtn, true, 'Deleting…');
    report.innerHTML = '';
    let result;
    try {
      result = await api.factoryReset({
        password: password.value,
        totpCode: plan.totpRequired ? totp.value.trim() : undefined,
        confirm: confirmInput.value.trim(),
      });
    } catch (err) {
      busy(startBtn, false);
      refreshButton();
      if (!applyFieldErrors({ password, totpCode: totp, confirm: confirmInput }, err.fields || err.data?.fields)) {
        report.innerHTML = `<p class="settings-callout is-error">${icon('alert-circle', { size: 15 })}<span>${escapeHtml(err.message)}</span></p>`;
      }
      return;
    }

    // From here on the old sign-in is gone for good.
    password.value = '';
    totp.value = '';
    formNode.querySelectorAll('input').forEach((node) => { node.disabled = true; });
    try { localStorage.removeItem('vault_token'); localStorage.removeItem('vault_media_token'); } catch { /* private mode */ }
    api.clearTokenCache?.();

    if (!result?.restarting) {
      busy(startBtn, false);
      startBtn.disabled = true;
      const where = serverIsOnThisDevice() ? 'on this computer' : 'on the server computer';
      report.innerHTML = `<div class="settings-callout is-warn">${icon('alert-triangle', { size: 15 })}<div>
          <p><strong>Vault stopped.</strong> Start it again ${where} to finish deleting (for example <code>${escapeHtml(START_COMMAND)}</code>). It then opens first-time setup.</p>
        </div></div>`;
      return;
    }

    report.innerHTML = `<p class="settings-callout is-info">${icon('loader', { size: 15, className: 'icon spin' })}<span>Deleting Vault’s data and restarting…</span></p>`;
    await waitForServerDown({ timeoutMs: 20000 });
    const back = await waitForServer({ timeoutMs: 180000 });
    busy(startBtn, false);
    startBtn.disabled = true;
    report.innerHTML = back
      ? `<div class="settings-callout is-ok">${icon('check-circle', { size: 15 })}<div>
          <p><strong>All Vault data was deleted.</strong> Vault is ready for first-time setup.</p>
          <p><button type="button" class="btn btn-primary btn-sm" data-reload>${icon('arrow-right', { size: 14 })}<span>Go to setup</span></button></p>
        </div></div>`
      : `<p class="settings-callout is-error">${icon('alert-circle', { size: 15 })}<span>Vault didn’t come back after restarting. Start it again (<code>${escapeHtml(START_COMMAND)}</code>). The deletion finishes when it starts.</span></p>`;
    report.querySelector('[data-reload]')?.addEventListener('click', () => {
      window.location.reload();
    });
  });

  return s;
}

export default { resetSection };
