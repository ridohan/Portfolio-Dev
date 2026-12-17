// État global — initialisé depuis localStorage au chargement
let STATE = { portfolios: [], sub_portfolios: [], envelopes: [], positions: [], prices: [], crypto_prices: [], charges: [], history: [], fire_profile: [], vpw: null, expense_categories: [], expense_items: [], expense_entries: [], expense_aids: [], biens_immo: [], depenses_immo: [], residences: [], ui_prefs: {} };

// ─── STORAGE (localStorage) ───────────────────────────────────────────────────
const STORAGE_KEY = 'portfolio_state';
const Storage = {
  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  save(data) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch {}
  },
};

// ─── INIT STATE ───────────────────────────────────────────────────────────────
function _initState() {
  const stored = Storage.load();
  if (stored) STATE = { ...STATE, ...stored };
  // Migration : ui_prefs était un tableau dans l'ancien format
  if (Array.isArray(STATE.ui_prefs)) STATE.ui_prefs = {};
}

// ─── ID GENERATION ────────────────────────────────────────────────────────────
function newId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ─── SAVE & RENDER ────────────────────────────────────────────────────────────
function saveAndRender() {
  autoSaveToFile();
  render();
}

// État du tri des positions (persisté pendant la session)
let _posSort = { col: 'type', dir: 'asc' };

// Période active pour les pages historique
let _histPeriod = 'all';

// Année active pour la page Dépenses
let _expYear = new Date().getFullYear();

// ─── ROUTER ──────────────────────────────────────────────────────────────────

function navigate(hash) { location.hash = hash; }

window.addEventListener('hashchange', render);
window.addEventListener('load', () => { _initState(); render(); restoreAutoSaveHandle(); _startBackgroundTasks(); });

async function _startBackgroundTasks() {
  // Attendre que STATE soit chargé (cache ou AppScript)
  await new Promise(r => setTimeout(r, 500));

  // Snapshot journalier silencieux
  if (SnapshotService.shouldSnapshot()) {
    SnapshotService.take();
    autoSaveToFile();
    _updateSyncIndicators();
  }

  // Refresh des prix si cache expiré
  if (PriceService.shouldRefresh()) {
    _updateSyncIndicators('loading');
    await PriceService.refresh();
    // Snapshot post-prix : met à jour les valeurs du jour avec les prix frais
    SnapshotService.take();
    // Re-render silencieux pour afficher les nouveaux prix
    const app = document.getElementById('app');
    render();
    autoSaveToFile();
    _updateSyncIndicators();
  }
}

function _updateSyncIndicators(state) {
  _updatePriceIndicator(state);
  _updateSnapshotIndicator();
  // Refresh save label (file auto-save only)
  if (_fsHandle && localStorage.getItem(LAST_FILE_SAVE_TS_KEY)) _updateAutoSaveIndicator('ok');
}

function _updatePriceIndicator(state) {
  const el = document.getElementById('price-indicator');
  if (!el) return;
  if (state === 'loading') {
    el.innerHTML = `<span class="text-slate-500 text-xs flex items-center gap-1">
      <span class="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse inline-block"></span>
      <span class="hidden sm:inline">Prix…</span>
    </span>`;
    return;
  }
  const age = PriceService.ageSeconds();
  if (age === Infinity) { el.innerHTML = ''; return; }
  const label = age < 120 ? 'à l\'instant' : age < 3600 ? `${Math.floor(age / 60)}min` : `${Math.floor(age / 3600)}h`;
  el.innerHTML = `<button onclick="openCacheSettings()" class="text-slate-500 hover:text-slate-300 text-xs flex items-center gap-1 transition" title="Dernière synchro des prix">
    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>
    <span class="hidden sm:inline">Prix : ${label}</span>
  </button>`;
}

function _updateSnapshotIndicator() {
  const el = document.getElementById('snapshot-indicator');
  if (!el) return;
  const age = SnapshotService.ageSeconds();
  if (age === Infinity) { el.innerHTML = ''; return; }
  const label = age < 120 ? 'à l\'instant' : age < 3600 ? `${Math.floor(age / 60)}min` : age < 86400 ? `${Math.floor(age / 3600)}h` : `${Math.floor(age / 86400)}j`;
  el.innerHTML = `<span class="text-slate-500 text-xs flex items-center gap-1" title="Dernier snapshot historique">
    <span class="w-1.5 h-1.5 rounded-full bg-violet-500 inline-block"></span>
    <span class="hidden sm:inline">Snap : ${label}</span>
  </span>`;
}

function _diagSnapshot() {
  const el = document.getElementById('diag-snapshot-result');
  if (!el) return;

  const lastSnap = {};
  STATE.history.forEach(h => {
    const d = String(h.date).slice(0, 10);
    if (!lastSnap[h.envelope_id] || d > lastSnap[h.envelope_id].date) lastSnap[h.envelope_id] = h;
  });

  // Reconstruit le priceIndex exactement comme SnapshotService
  const priceIndex = {};
  STATE.prices.forEach(p => { priceIndex[p.isin] = Number(p.prix_actuel) || 0; });
  STATE.crypto_prices.forEach(p => {
    if (p.id) priceIndex[p.id] = Number(p.prix_actuel) || 0;
    if (p.symbole) priceIndex[p.symbole.toUpperCase()] = Number(p.prix_actuel) || 0;
  });

  const n = v => Math.round(v).toLocaleString('fr-FR') + ' €';
  const d = v => (v >= 0 ? '+' : '') + Math.round(v).toLocaleString('fr-FR') + ' €';
  const dcls = v => v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : 'text-slate-500';

  let totalLive = 0, totalSnap = 0;
  let html = '';

  STATE.envelopes.forEach(env => {
    const positions = STATE.positions.filter(p => p.envelope_id === env.id);
    if (!positions.length) return;

    const isEpargne = env.type === 'épargne';
    const snapH = lastSnap[env.id];
    const snapVal = snapH ? Number(snapH.valeur_actuelle) : null;

    // Calcul live position par position (miroir envelopeStats)
    let liveTotal = 0;
    const posRows = positions.map(pos => {
      const qty = Number(pos.quantite) || 0;
      const pa  = Number(pos.prix_achat) || 0;
      const id  = pos.identifiant || '';

      // Live (currentPrice)
      let prixLive;
      if (id === 'LIQUIDITES') prixLive = 1;
      else if (env.type === 'bourse') prixLive = Number(STATE.prices.find(p => p.isin === id)?.prix_actuel) || 0;
      else if (env.type === 'crypto') prixLive = Number(STATE.crypto_prices.find(p => p.id === id || (p.symbole||'').toUpperCase() === id.toUpperCase())?.prix_actuel) || 0;
      else prixLive = Number(id) || 0;
      const valLive = isEpargne ? pa : prixLive * qty;

      // Snap (SnapshotService)
      let pxSnap;
      if (id === 'LIQUIDITES') pxSnap = qty;
      else pxSnap = isEpargne ? pa : (priceIndex[id] || Number(id) || 0);
      const valSnap = isEpargne ? pa : pxSnap * qty;

      liveTotal += valLive;
      const diff = valLive - valSnap;
      return { id, qty, pa, prixLive, pxSnap, valLive, valSnap, diff };
    });

    totalLive += liveTotal;
    if (snapVal !== null) totalSnap += snapVal;
    const envDiff = snapVal !== null ? liveTotal - snapVal : null;

    if (envDiff === null || Math.abs(envDiff) <= 1) return;

    const posHtml = posRows.filter(p => Math.abs(p.diff) > 0.5).map(p => `
      <tr class="border-t border-slate-800 bg-slate-900/50">
        <td class="py-0.5 pl-4 pr-2 text-slate-500 font-mono text-xs">${p.id}</td>
        <td class="py-0.5 pr-2 text-slate-600 text-right">×${p.qty}</td>
        <td class="py-0.5 pr-2 text-slate-400 text-right">${p.prixLive.toLocaleString('fr-FR', {maximumFractionDigits:4})} € <span class="text-slate-600">live</span></td>
        <td class="py-0.5 pr-2 text-slate-400 text-right">${p.pxSnap.toLocaleString('fr-FR', {maximumFractionDigits:4})} € <span class="text-slate-600">snap</span></td>
        <td class="py-0.5 pr-2 text-right">${n(p.valLive)}</td>
        <td class="py-0.5 pr-2 text-right">${n(p.valSnap)}</td>
        <td class="py-0.5 text-right font-bold ${dcls(p.diff)}">${d(p.diff)}</td>
      </tr>`).join('');

    html += `
      <tr class="border-t border-slate-700">
        <td class="py-1 pr-2 text-slate-200 font-medium" colspan="2">${env.nom} <span class="text-slate-500 font-normal">(${env.type})</span></td>
        <td class="py-1 pr-2 text-slate-500 text-right">${snapH?.date ?? '—'}</td>
        <td class="py-1 pr-2 text-right text-slate-300">${n(liveTotal)}</td>
        <td class="py-1 pr-2 text-right text-slate-300">${snapVal != null ? n(snapVal) : '—'}</td>
        <td class="py-1 text-right font-bold ${dcls(envDiff)}">${d(envDiff)}</td>
      </tr>
      ${posHtml}`;
  });

  const totalDiff = totalLive - totalSnap;
  el.className = 'text-xs mt-3 overflow-x-auto';
  el.innerHTML = `
    <p class="text-slate-300 font-medium mb-2">
      Écart total : <span class="${dcls(totalDiff)} font-bold">${d(totalDiff)}</span>
      <span class="text-slate-500 ml-2">live ${n(totalLive)} · snap ${n(totalSnap)}</span>
    </p>
    ${!html ? '<p class="text-emerald-400">✓ Aucun écart significatif par position</p>' : `
    <table class="w-full min-w-[700px]">
      <thead><tr class="text-slate-500 text-left">
        <th class="py-1 pr-2" colspan="2">Enveloppe / Position</th>
        <th class="py-1 pr-2 text-right">Date snap</th>
        <th class="py-1 pr-2 text-right">Live</th>
        <th class="py-1 pr-2 text-right">Snapshot</th>
        <th class="py-1 text-right">Écart</th>
      </tr></thead>
      <tbody>${html}</tbody>
    </table>`}`;
}

// ─── AUTO-SAVE FILE SYSTEM ACCESS API ────────────────────────────────────────

let _fsHandle = null;

const _fsDB = (() => {
  const DB_NAME = 'portfolio_fs', STORE = 'handles', KEY = 'autosave';
  function open() {
    return new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = e => e.target.result.createObjectStore(STORE);
      req.onsuccess = e => res(e.target.result);
      req.onerror   = e => rej(e.target.error);
    });
  }
  return {
    async save(handle) {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(handle, KEY);
        tx.oncomplete = res; tx.onerror = rej;
      });
    },
    async load() {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(KEY);
        req.onsuccess = e => res(e.target.result || null);
        req.onerror   = e => rej(e.target.error);
      });
    },
    async clear() {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(KEY);
        tx.oncomplete = res; tx.onerror = rej;
      });
    },
  };
})();

const LAST_SAVE_TS_KEY      = 'portfolio_last_save_ts';
const LAST_FILE_SAVE_TS_KEY = 'portfolio_last_file_save_ts';

async function forceSaveNow(btn) {
  if (btn) { btn.textContent = '…'; btn.disabled = true; }
  await autoSaveToFile();
  if (btn) {
    btn.textContent = '✓ Sauvegardé';
    btn.classList.add('text-emerald-400');
    setTimeout(() => { btn.textContent = '↓ Sauvegarder'; btn.classList.remove('text-emerald-400'); btn.disabled = false; }, 2000);
  }
}

async function autoSaveToFile() {
  // Toujours persister dans localStorage
  Storage.save(STATE);
  localStorage.setItem(LAST_SAVE_TS_KEY, String(Date.now()));
  if (!_fsHandle) { _updateAutoSaveIndicator('off'); return; }
  try {
    const perm = await _fsHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return;
    const payload = { _exported_at: new Date().toISOString(), _version: 1, ...STATE };
    const writable = await _fsHandle.createWritable();
    await writable.write(JSON.stringify(payload, null, 2));
    await writable.close();
    localStorage.setItem(LAST_FILE_SAVE_TS_KEY, String(Date.now()));
    _updateAutoSaveIndicator('ok');
    _refreshAutoSaveSettings();
  } catch (e) {
    console.warn('Auto-save échoué :', e);
    _updateAutoSaveIndicator('error');
  }
}

function _lastSaveLabel() {
  const ts = localStorage.getItem(LAST_FILE_SAVE_TS_KEY);
  if (!ts) return '';
  return new Date(Number(ts)).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

async function pickAutoSaveFile() {
  if (!window.showSaveFilePicker) {
    alert('Votre navigateur ne supporte pas cette fonctionnalité.\nUtilisez Chrome ou Edge.');
    return;
  }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: 'portfolio_autosave.json',
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    });
    _fsHandle = handle;
    await _fsDB.save(handle);
    await autoSaveToFile();
    _updateAutoSaveIndicator('ok');
    _refreshAutoSaveSettings();
  } catch (e) {
    if (e.name !== 'AbortError') console.error(e);
  }
}

async function disableAutoSave() {
  _fsHandle = null;
  await _fsDB.clear();
  _updateAutoSaveIndicator('off');
  _refreshAutoSaveSettings();
}

async function restoreAutoSaveHandle() {
  try {
    const handle = await _fsDB.load();
    if (!handle) return;
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      _fsHandle = handle;
      _updateAutoSaveIndicator('ok');
    } else {
      _fsHandle = handle;
      _updateAutoSaveIndicator('pending');
    }
  } catch (e) {
    console.warn('Impossible de restaurer le handle auto-save :', e);
  }
}

async function reauthorizeAutoSave() {
  if (!_fsHandle) return;
  try {
    const perm = await _fsHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      await autoSaveToFile();
      _updateAutoSaveIndicator('ok');
      _refreshAutoSaveSettings();
    }
  } catch (e) { console.error(e); }
}

function _updateAutoSaveIndicator(status) {
  const el = document.getElementById('autosave-indicator');
  if (!el) return;
  const label = _lastSaveLabel();
  const cfg = {
    ok:          { dot: 'bg-emerald-400',             text: label ? `Sauvegardé ${label}` : 'Sauvegardé',   title: 'Sauvegarde automatique active' },
    pending:     { dot: 'bg-amber-400 animate-pulse', text: 'Cliquer pour ré-autoriser',                    title: 'Permission expirée — cliquer pour réactiver' },
    error:       { dot: 'bg-red-400',                 text: 'Erreur auto-save',                             title: 'Échec de la sauvegarde automatique' },
    off:         { dot: 'bg-orange-400',              text: 'Pas de sauvegarde fichier',                    title: 'Aucun fichier auto-save configuré — cliquer pour activer' },
  }[status] || { dot: 'bg-orange-400', text: 'Pas de sauvegarde fichier', title: 'Aucun fichier auto-save configuré' };
  el.innerHTML = `
    <button onclick="${status === 'pending' ? 'reauthorizeAutoSave()' : 'openCacheSettings()'}"
      class="flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors"
      title="${cfg.title}">
      <span class="w-1.5 h-1.5 rounded-full ${cfg.dot}"></span>
      <span class="hidden sm:inline">${cfg.text}</span>
    </button>`;
}

function _refreshAutoSaveSettings() {
  const el = document.getElementById('autosave-settings-block');
  if (el) el.innerHTML = _renderAutoSaveBlock();
}

function _renderAutoSaveBlock() {
  const supported = !!window.showSaveFilePicker;
  if (!supported) return `<p class="text-slate-500 text-xs">⚠️ Non supporté sur ce navigateur — utilisez Chrome ou Edge.</p>`;
  if (_fsHandle) {
    const fileSaveTs = localStorage.getItem(LAST_FILE_SAVE_TS_KEY);
    const fileSaveLabel = fileSaveTs
      ? new Date(Number(fileSaveTs)).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : 'jamais';
    return `
      <div class="flex items-center gap-2 p-2 bg-emerald-900/20 border border-emerald-800/40 rounded-lg">
        <span class="w-2 h-2 rounded-full bg-emerald-400 shrink-0"></span>
        <div class="flex-1 min-w-0">
          <p class="text-emerald-300 text-xs font-medium">Auto-save actif — ${_fsHandle.name}</p>
          <p class="text-slate-500 text-xs">Dernière écriture fichier : ${fileSaveLabel}</p>
        </div>
        <div class="flex flex-col gap-1 shrink-0">
          <button onclick="forceSaveNow(this)" class="text-xs text-slate-400 hover:text-emerald-400 transition-colors">↓ Sauvegarder</button>
          <button onclick="disableAutoSave()" class="text-xs text-slate-500 hover:text-red-400 transition-colors">Désactiver</button>
        </div>
      </div>`;
  }
  return `
    <button class="btn-secondary text-sm w-full" onclick="pickAutoSaveFile()">
      📁 Choisir un fichier de sauvegarde automatique
    </button>
    <p class="text-slate-500 text-xs">Choisissez un fichier .json (ex: dans Google Drive) — l'app y écrira automatiquement à chaque modification.</p>`;
}

// ─── PRÉFÉRENCES UI ───────────────────────────────────────────────────────────

function getUiPref(key, defaultVal = null) {
  // Lire depuis STATE.ui_prefs en priorité
  if (STATE.ui_prefs && key in STATE.ui_prefs) return STATE.ui_prefs[key];
  // Fallback : migration depuis les anciennes clés localStorage standalone
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const val = JSON.parse(raw);
      // Migrer dans STATE.ui_prefs et supprimer l'ancienne clé
      if (!STATE.ui_prefs) STATE.ui_prefs = {};
      STATE.ui_prefs[key] = val;
      localStorage.removeItem(key);
      autoSaveToFile();
      return val;
    }
  } catch {}
  return defaultVal;
}

function persistUiPref(key, value) {
  if (!STATE.ui_prefs) STATE.ui_prefs = {};
  STATE.ui_prefs[key] = value;
  autoSaveToFile();
}

function _isStateEmpty() {
  return !STATE.portfolios?.length && !STATE.biens_immo?.length &&
         !STATE.expense_categories?.length && !STATE.residences?.length;
}

function renderWelcome(app) {
  app.innerHTML = `
    <div class="min-h-screen flex items-center justify-center p-6">
      <div class="max-w-md w-full space-y-6 text-center">
        <div>
          <p class="text-5xl mb-4">📊</p>
          <h1 class="text-2xl font-bold text-white mb-2">Portfolio Manager</h1>
          <p class="text-slate-400 text-sm">Bienvenue ! Chargez votre fichier de sauvegarde pour retrouver vos données, ou commencez à zéro.</p>
        </div>
        <div class="bg-slate-800/60 rounded-xl p-6 border border-slate-700/50 space-y-4 text-left">
          <div>
            <p class="text-white text-sm font-medium mb-1">📂 Charger une sauvegarde</p>
            <p class="text-slate-500 text-xs mb-3">Fichier JSON exporté depuis Portfolio Manager.</p>
            <input id="welcome-import-input" type="file" accept=".json" onchange="importDataJSON(this)" class="hidden">
            <button onclick="document.getElementById('welcome-import-input').click()"
              class="btn-primary w-full text-sm">Charger mon fichier JSON</button>
            <p id="welcome-import-status" class="text-xs mt-2 hidden"></p>
          </div>
          <div class="border-t border-slate-700 pt-4">
            <p class="text-white text-sm font-medium mb-1">✨ Commencer à zéro</p>
            <p class="text-slate-500 text-xs mb-3">Créez votre premier portfolio depuis l'interface.</p>
            <button onclick="startFresh()"
              class="btn-secondary w-full text-sm">Démarrer sans données</button>
          </div>
        </div>
        <p class="text-slate-600 text-xs">Vos données restent sur votre appareil — aucun serveur.</p>
      </div>
    </div>`;
}

function startFresh() {
  persistUiPref('app_started', true);
  autoSaveToFile();
  location.hash = '#dashboard';
  render();
}

function render() {
  const app = document.getElementById('app');

  if (_isStateEmpty() && !getUiPref('app_started')) { renderWelcome(app); return; }

  const hash = location.hash || '#dashboard';
  const [route, id] = hash.slice(1).split('/');

  if (route === 'dashboard')  renderDashboard(app);
  else if (route === 'portfolio')  renderPortfolio(app, id);
  else if (route === 'envelope')   renderEnvelope(app, id);
  else if (route === 'hist-env')    renderHistoryEnv(app, id);
  else if (route === 'hist-pf')     renderHistoryPf(app, id);
  else if (route === 'hist-global') renderHistoryGlobal(app);
  else if (route === 'fire')        renderFire(app);
  else if (route === 'expenses')    renderExpenses(app);
  else if (route === 'immo' && !id) renderImmo(app);
  else if (route === 'immo' &&  id) renderImmoDetail(app, id);
  else if (route === 'investissements')   renderInvestissements(app);
  else if (route === 'residences' && !id) renderResidences(app);
  else if (route === 'residences' &&  id) renderResidenceDetail(app, id);
  else renderDashboard(app);

  autoSaveToFile();
  _updateSyncIndicators();

  // Réouvre le menu mobile si l'état était ouvert avant le re-render
  if (_navOpen) {
    requestAnimationFrame(() => {
      const menu = document.getElementById('nav-mobile-menu');
      if (menu) {
        menu.classList.remove('hidden');
        requestAnimationFrame(() => menu.classList.remove('opacity-0', '-translate-y-2'));
      }
    });
  }
}

// ─── MODE CONFIDENTIALITÉ ────────────────────────────────────────────────────

function isPrivacyMode() {
  return localStorage.getItem('privacy_mode') === '1';
}

function togglePrivacyMode() {
  const next = !isPrivacyMode();
  localStorage.setItem('privacy_mode', next ? '1' : '0');
  applyPrivacyMode();
  // Mettre à jour l'icône du bouton sans re-render
  const btn = document.getElementById('privacy-btn');
  if (btn) btn.innerHTML = next
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
}

function applyPrivacyMode() {
  document.body.classList.toggle('privacy-mode', isPrivacyMode());
}

// Injection CSS une seule fois
(function injectPrivacyCSS() {
  const style = document.createElement('style');
  style.textContent = `
    .privacy-mode .num {
      filter: blur(7px);
      user-select: none;
      transition: filter 0.15s ease;
      border-radius: 3px;
    }
    .privacy-mode .num:hover {
      filter: blur(0);
    }
    /* Empêche les valeurs monétaires de faire déborder les cartes sur mobile */
    @media (max-width: 639px) {
      .num {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        display: inline-block;
        vertical-align: bottom;
      }
    }
  `;
  document.head.appendChild(style);
  applyPrivacyMode();
})();

// ─── PARAMÈTRES CACHE ────────────────────────────────────────────────────────

function openCacheSettings() {
  {
    const div = document.createElement('div');
    div.id        = 'modal-cache-settings';
    div.className = 'fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4';
    div.innerHTML = `
      <div class="modal-box w-full max-w-2xl space-y-5 overflow-y-auto scrollbar-dark" style="max-height:90vh" onclick="event.stopPropagation()">
        <h3 class="text-base font-bold text-white">⚙ Paramètres & Sauvegarde</h3>

        <!-- Statut synchro -->
        <div class="bg-slate-700/40 rounded-lg p-4 space-y-3">
          <p class="text-slate-300 text-sm font-medium">📡 Synchronisation</p>
          <div class="grid grid-cols-2 gap-2 text-xs">
            <div class="bg-slate-800 rounded-lg p-2.5 space-y-1">
              <p class="text-slate-400">Prix ETF / Crypto</p>
              <p class="text-white font-medium">${(() => { const a = PriceService.ageSeconds(); return a === Infinity ? '—' : a < 120 ? 'À l\'instant' : a < 3600 ? `Il y a ${Math.floor(a/60)} min` : `Il y a ${Math.floor(a/3600)}h`; })()}</p>
              <p class="text-slate-500">TTL : ${API.getCacheTTLMinutes()} min</p>
            </div>
            <div class="bg-slate-800 rounded-lg p-2.5 space-y-1">
              <p class="text-slate-400">Snapshot historique</p>
              <p class="text-white font-medium">${(() => { const a = SnapshotService.ageSeconds(); return a === Infinity ? '—' : a < 120 ? 'À l\'instant' : a < 3600 ? `Il y a ${Math.floor(a/60)} min` : a < 86400 ? `Il y a ${Math.floor(a/3600)}h` : `Il y a ${Math.floor(a/86400)}j`; })()}</p>
              <p class="text-slate-500">Fréquence : 1/jour</p>
            </div>
          </div>
          <div class="flex gap-2 items-center">
            <label class="text-slate-400 text-xs whitespace-nowrap">Refresh toutes les</label>
            <input id="cache-ttl-input" type="number" min="1" max="480" step="1" value="${API.getCacheTTLMinutes()}"
              onkeydown="if(event.key==='Enter')saveCacheSettings()"
              class="w-20 bg-slate-700 text-white rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            <span class="text-slate-400 text-xs">min</span>
            <button onclick="saveCacheSettings()" class="btn-primary text-xs px-3 py-1.5 ml-auto">OK</button>
          </div>
          <!-- Proxy JustETF -->
          <div class="space-y-1">
            <label class="text-slate-400 text-xs">Proxy JustETF <span class="text-slate-600">(Cloudflare Worker — requis hors localhost)</span></label>
            <div class="flex gap-2">
              <input id="justetf-proxy-input" type="text" placeholder="https://mon-proxy.workers.dev"
                value="${STATE.ui_prefs?.justetf_proxy_url || ''}"
                class="flex-1 bg-slate-700 text-white rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono">
              <button onclick="saveJustETFProxy()" class="btn-primary text-xs px-3 py-1.5">OK</button>
            </div>
            <p class="text-slate-600 text-xs">${STATE.ui_prefs?.justetf_proxy_url ? '✓ Proxy actif' : '⚠ Sans proxy : CORS error hors localhost'}</p>
          </div>
          <div class="flex gap-2">
            <button id="btn-force-prix" onclick="
              const btn = document.getElementById('btn-force-prix');
              btn.disabled = true; btn.textContent = '⏳ Chargement…';
              PriceService.refresh().then(r => {
                SnapshotService.take(); render(); _updateSyncIndicators(); autoSaveToFile();
                btn.textContent = '✓ ' + r.etfOk + ' ETF · ' + r.cryptoOk + ' crypto';
                btn.classList.add('text-emerald-400');
                setTimeout(() => { btn.disabled = false; btn.textContent = '↻ Forcer prix'; btn.classList.remove('text-emerald-400'); }, 3000);
              }).catch(() => {
                btn.disabled = false; btn.textContent = '✗ Erreur';
                btn.classList.add('text-red-400');
                setTimeout(() => { btn.textContent = '↻ Forcer prix'; btn.classList.remove('text-red-400'); }, 2000);
              });" class="btn-secondary text-xs flex-1">↻ Forcer prix</button>
            <button onclick="SnapshotService.take();_updateSyncIndicators();autoSaveToFile();this.textContent='✓ Snapshot pris';this.classList.add('text-emerald-400');setTimeout(()=>{this.textContent='↻ Forcer snapshot';this.classList.remove('text-emerald-400');},2000);" class="btn-secondary text-xs flex-1">↻ Forcer snapshot</button>
            <button onclick="_diagSnapshot()" class="btn-secondary text-xs flex-1">🔍 Diagnostic</button>
          </div>
          <div id="diag-snapshot-result" class="text-xs text-slate-400 mt-2 hidden"></div>
        </div>

        <!-- Auto-save fichier -->
        <div class="bg-slate-700/40 rounded-lg p-4 space-y-2">
          <p class="text-slate-300 text-sm font-medium">📁 Sauvegarde automatique</p>
          <div id="autosave-settings-block">${_renderAutoSaveBlock()}</div>
        </div>

        <!-- Export JSON -->
        <div class="bg-slate-700/40 rounded-lg p-4 space-y-2">
          <p class="text-slate-300 text-sm font-medium">💾 Sauvegarde JSON</p>
          <p class="text-slate-500 text-xs">Exporte toutes vos données (biens, dépenses, portefeuille…) dans un fichier JSON horodaté.</p>
          <button onclick="exportDataJSON()" class="btn-secondary text-sm w-full">⬇ Télécharger la sauvegarde</button>
        </div>

        <!-- Import JSON -->
        <div class="bg-slate-700/40 rounded-lg p-4 space-y-2">
          <p class="text-slate-300 text-sm font-medium">📂 Restaurer depuis JSON</p>
          <p class="text-slate-500 text-xs text-amber-400/80">⚠ Remplace les données affichées (session en cours). Ne modifie pas Google Sheets.</p>
          <input id="import-json-input" type="file" accept=".json" onchange="importDataJSON(this)" class="hidden">
          <button onclick="document.getElementById('import-json-input').click()" class="btn-secondary text-sm w-full">⬆ Charger un fichier JSON</button>
          <p id="import-json-status" class="text-xs hidden"></p>
        </div>

        <!-- Paramètres rendement -->
        <div class="bg-slate-700/40 rounded-lg p-4 space-y-3">
          <p class="text-slate-300 text-sm font-medium">📈 Calcul du rendement</p>
          <p class="text-slate-500 text-xs">Utilisé dans les simulations, FIRE et projection fin d'année.</p>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Historique minimum</label>
              <div class="relative">
                <input id="return-min-history" type="number" min="1" max="60" step="1" value="${getMinHistoryMonths()}"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 pr-12">
                <span class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs pointer-events-none">mois</span>
              </div>
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Taux par défaut</label>
              <div class="relative">
                <input id="return-default-rate" type="number" min="0" max="30" step="0.5" value="${getDefaultReturnRate()}"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 pr-8">
                <span class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs pointer-events-none">%</span>
              </div>
            </div>
          </div>
          <p class="text-slate-600 text-xs">Si historique &lt; seuil → taux par défaut utilisé pour les simulations</p>
          <button onclick="saveReturnSettings()" class="btn-primary text-xs px-3 py-1.5 ml-auto block">Sauvegarder</button>
        </div>

        <button onclick="closeCacheSettings()" class="btn-secondary w-full text-sm">Fermer</button>
      </div>`;
    div.addEventListener('click', e => { if (e.target === div) closeCacheSettings(); });
    document.body.appendChild(div);
  }
}

function saveReturnSettings() {
  const months = parseInt(document.getElementById('return-min-history')?.value) || 6;
  const rate   = parseFloat(document.getElementById('return-default-rate')?.value) || 7;
  persistUiPref('return_min_history_months', Math.max(1, Math.min(60, months)));
  persistUiPref('return_default_rate',       Math.max(0, Math.min(30, rate)));
  const btn = document.querySelector('button[onclick="saveReturnSettings()"]');
  if (btn) { btn.textContent = '✓ Sauvegardé'; setTimeout(() => { btn.textContent = 'Sauvegarder'; }, 1500); }
}

function closeCacheSettings() {
  const el = document.getElementById('modal-cache-settings');
  if (el) el.remove();
}


function saveJustETFProxy() {
  const url = document.getElementById('justetf-proxy-input')?.value?.trim() || '';
  persistUiPref('justetf_proxy_url', url);
  const btn = document.getElementById('justetf-proxy-input')?.nextElementSibling;
  if (btn) { btn.textContent = '✓'; setTimeout(() => { btn.textContent = 'OK'; }, 1500); }
}

function saveCacheSettings() {
  const val = parseInt(document.getElementById('cache-ttl-input').value, 10);
  if (val >= 1) API.setCacheTTL(val);
  const btn = document.querySelector('button[onclick="saveCacheSettings()"]');
  if (btn) { btn.textContent = '✓'; setTimeout(() => { btn.textContent = 'OK'; }, 1500); }
}

function exportDataJSON() {
  const now      = new Date();
  const pad      = n => String(n).padStart(2, '0');
  const ts       = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}h${pad(now.getMinutes())}`;
  const filename = `portfolio-backup_${ts}.json`;
  const payload  = JSON.stringify(STATE, null, 2);
  const blob     = new Blob([payload], { type: 'application/json' });
  const url      = URL.createObjectURL(blob);
  const a        = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function importDataJSON(input) {
  const file = input.files?.[0];
  if (!file) return;
  const status = document.getElementById('import-json-status') || document.getElementById('welcome-import-status');
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      // Validation minimale : vérifier que c'est bien un objet avec au moins une clé attendue
      const expected = ['portfolios', 'envelopes', 'biens_immo', 'expense_categories'];
      const valid    = expected.some(k => Array.isArray(data[k]));
      if (!valid) throw new Error('Format non reconnu — fichier invalide.');
      // Fusionner avec le STATE existant (les clés manquantes gardent les valeurs actuelles)
      STATE = { ...STATE, ...data };
      // Déduplication : garder le premier ISIN/id rencontré (le plus récent si trié)
      const _dedup = (arr, key) => arr ? arr.filter((item, i, a) => a.findIndex(x => x[key] === item[key]) === i) : arr;
      STATE.prices       = _dedup(STATE.prices, 'isin');
      STATE.crypto_prices = _dedup(STATE.crypto_prices, 'id');
      autoSaveToFile();
      if (status) {
        status.textContent = `✅ Fichier chargé — ${file.name}`;
        status.className   = 'text-xs text-emerald-400';
        status.classList.remove('hidden');
      }
      // Réinitialiser l'input pour permettre de recharger le même fichier
      input.value = '';
      // Re-render la page courante
      render();
    } catch (err) {
      if (status) {
        status.textContent = `❌ Erreur : ${err.message}`;
        status.className   = 'text-xs text-red-400';
        status.classList.remove('hidden');
      }
      input.value = '';
    }
  };
  reader.readAsText(file);
}

// ─── MODAL RAPPORTS PDF ───────────────────────────────────────────────────────

function openPdfModal() {
  const existing = document.getElementById('pdf-modal');
  if (existing) { existing.remove(); return; }
  const div = document.createElement('div');
  div.id = 'pdf-modal';
  div.className = 'modal-backdrop';
  div.innerHTML = `
    <div class="modal-box max-w-sm">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-white font-semibold">📄 Rapports PDF</h2>
        <button onclick="document.getElementById('pdf-modal').remove()" class="text-slate-400 hover:text-white transition text-lg leading-none">✕</button>
      </div>
      <p class="text-slate-500 text-xs mb-4">Génère un rapport mis en page dans un nouvel onglet — utilisez "Enregistrer en PDF" dans la boîte d'impression.</p>
      <div class="space-y-2">
        <button onclick="generatePdfPortfolio()" class="btn-secondary text-sm w-full text-left">📊 Rapport Portfolio complet</button>
        <button onclick="generatePdfFinancier()" class="btn-secondary text-sm w-full text-left">📐 Rapport Financier — Allocation</button>
        <button onclick="generatePdfHistory()" class="btn-secondary text-sm w-full text-left">📈 Historique des valeurs</button>
        <button onclick="generatePdfImmo()" class="btn-secondary text-sm w-full text-left">🏠 Rapport Immobilier locatif</button>
        <button onclick="generatePdfResidences()" class="btn-secondary text-sm w-full text-left">🏡 Rapport Résidences</button>
        <button onclick="generatePdfExpenses()" class="btn-secondary text-sm w-full text-left">💸 Rapport Dépenses mensuelles</button>
      </div>
    </div>`;
  div.addEventListener('click', e => { if (e.target === div) div.remove(); });
  document.body.appendChild(div);
}

// ─── RAPPORTS PDF ────────────────────────────────────────────────────────────

function _pdfOpen(htmlContent) {
  const win = window.open('', '_blank', 'width=960,height=750');
  if (!win) { alert('Autorisez les popups pour générer le PDF.'); return; }
  win.document.write(htmlContent);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 700);
}

function _pdfStyle() {
  return `<style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:10.5pt;color:#1a202c;line-height:1.45;padding:18mm 16mm}
    h1{font-size:18pt;color:#1a365d;margin-bottom:3pt}
    h2{font-size:12pt;color:#1a365d;border-bottom:2px solid #1a365d;margin:14pt 0 7pt;padding-bottom:3pt;text-transform:uppercase;letter-spacing:.04em}
    h3{font-size:10.5pt;color:#2b4c7e;margin:9pt 0 4pt;font-weight:600}
    table{width:100%;border-collapse:collapse;margin-bottom:9pt;font-size:9.5pt}
    th{background:#edf2f7;color:#2d3748;padding:5pt 7pt;text-align:left;font-weight:600;border-bottom:1.5px solid #a0aec0}
    td{padding:4.5pt 7pt;border-bottom:1px solid #e2e8f0}
    .r{text-align:right}.c{text-align:center}.muted{color:#718096;font-size:9pt}
    .green{color:#276749;font-weight:600}.red{color:#c53030;font-weight:600}.amber{color:#975a16;font-weight:600}
    .grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:8pt;margin-bottom:12pt}
    .grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:8pt;margin-bottom:12pt}
    .grid2{display:grid;grid-template-columns:repeat(2,1fr);gap:8pt;margin-bottom:12pt}
    .card{background:#f7fafc;border:1px solid #e2e8f0;border-radius:4pt;padding:8pt 10pt}
    .card .lbl{font-size:8.5pt;color:#718096;margin-bottom:2pt}
    .card .val{font-size:13pt;font-weight:700}
    .card .sub{font-size:8.5pt;color:#718096;margin-top:1pt}
    .section{margin-bottom:16pt}
    .pb{page-break-after:always;margin-top:12pt}
    .hdr{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:14pt;border-bottom:3px solid #1a365d;padding-bottom:8pt}
    .hdr-right{text-align:right;color:#718096;font-size:9pt}
    .bar-bg{background:#e2e8f0;border-radius:2pt;height:6pt;margin-top:3pt}
    .bar-fg{background:#38a169;height:6pt;border-radius:2pt}
    .tag{display:inline-block;padding:1pt 5pt;border-radius:3pt;font-size:8.5pt;background:#edf2f7;color:#2d3748}
    .tag-green{background:#c6f6d5;color:#276749}
    .tag-red{background:#fed7d7;color:#c53030}
    .tag-amber{background:#feebc8;color:#975a16}
    .footer{margin-top:18pt;padding-top:8pt;border-top:1px solid #e2e8f0;color:#a0aec0;font-size:8pt;display:flex;justify-content:space-between}
    .no-print{margin-bottom:10pt}
    @media print{.no-print{display:none}}
  </style>`;
}

function _pdfHeader(title, subtitle, date) {
  return `<div class="hdr">
    <div><h1>${title}</h1>${subtitle ? `<p class="muted">${subtitle}</p>` : ''}</div>
    <div class="hdr-right">Portfolio Manager<br>${date}</div>
  </div>`;
}

function _pdfFooter(date) {
  return `<div class="footer"><span>Généré par Portfolio Manager</span><span>${date}</span></div>`;
}

function _n(v) { return new Intl.NumberFormat('fr-FR',{minimumFractionDigits:0,maximumFractionDigits:0}).format(Math.round(v||0))+' €'; }
function _pct(v,sign=true) { const p=Number(v||0); return (sign&&p>=0?'+':'')+p.toFixed(2)+'%'; }
function _sgn(v) { return v>=0?'green':'red'; }

// ── Helpers sections PDF Portfolio ───────────────────────────────────────────

function _pdfPortfolioExpenses(now) {
  const year = now.getFullYear();
  if (!STATE.expense_categories.length) return '';

  const trackedMonths = expTrackedMonthsCount(year);
  if (!trackedMonths) return '';

  const allCatTypes = [...new Set(STATE.expense_categories.map(c => c.type).filter(Boolean))];
  const TYPES = ['vital', 'superflu', ...allCatTypes.filter(t => t !== 'vital' && t !== 'superflu')];
  const TYPE_LABELS = { vital: 'Vital', superflu: 'Superflux', confort: 'Confort', loisir: 'Loisirs', 'épargne': 'Épargne', immo: 'Immo', autre: 'Autre' };

  const { entryMap } = expLookup();
  const sortedCats = [...STATE.expense_categories].sort((a, b) => {
    const oa = a.ordre !== undefined && a.ordre !== '' ? Number(a.ordre) : Infinity;
    const ob = b.ordre !== undefined && b.ordre !== '' ? Number(b.ordre) : Infinity;
    return oa - ob;
  });

  const totalByType = {};
  TYPES.forEach(t => {
    const ids = STATE.expense_categories.filter(c => c.type === t).map(c => c.id);
    const itemIds = STATE.expense_items.filter(i => ids.includes(i.category_id)).map(i => i.id);
    totalByType[t] = STATE.expense_entries.filter(e => Number(e.annee) === year && itemIds.includes(e.item_id)).reduce((s, e) => s + Number(e.montant || 0), 0);
  });
  const grandTotal  = TYPES.reduce((s, t) => s + (totalByType[t] || 0), 0);
  const grandAvg    = trackedMonths > 0 ? grandTotal / trackedMonths : 0;
  const vitalTotal  = totalByType['vital'] || 0;
  const vitalAvg    = trackedMonths > 0 ? vitalTotal / trackedMonths : 0;
  const aidsTotal   = STATE.expense_aids.reduce((s, a) => s + aidMontant(a), 0);
  const resteGlobal = grandAvg - aidsTotal;
  const resteVital  = vitalAvg - aidsTotal;

  let typeRows = '';
  TYPES.forEach(type => {
    const cats = sortedCats.filter(c => c.type === type);
    if (!cats.length) return;
    let catRows = '';
    cats.forEach(cat => {
      const items = STATE.expense_items.filter(i => i.category_id === cat.id);
      let catTotal = 0;
      items.forEach(item => { for (let m = 1; m <= 12; m++) catTotal += Number(entryMap[`${item.id}_${year}_${m}`] || 0); });
      if (!catTotal) return;
      const avg = trackedMonths > 0 ? catTotal / trackedMonths : 0;
      catRows += `<tr><td style="padding-left:14pt">${cat.nom}</td><td class="r muted">${_n(catTotal)}</td><td class="r">${_n(avg)}/mois</td></tr>`;
    });
    if (!catRows) return;
    const typeTotal2 = totalByType[type] || 0;
    const typeAvg    = trackedMonths > 0 ? typeTotal2 / trackedMonths : 0;
    typeRows += `
      <tr style="font-weight:700;background:#f7fafc">
        <td>${TYPE_LABELS[type] || type}</td>
        <td class="r">${_n(typeTotal2)}</td>
        <td class="r">${_n(typeAvg)}/mois</td>
      </tr>
      ${catRows}`;
  });

  if (!typeRows) return '';

  return `<div class="section pb">
    <h2>Depenses mensuelles ${year}</h2>
    <div class="grid3" style="margin-bottom:10pt">
      <div class="card"><div class="lbl">Total brut ${year}</div><div class="val red">${_n(grandTotal)}</div><div class="sub">${_n(grandAvg)}/mois · ${trackedMonths} mois</div></div>
      <div class="card"><div class="lbl">Sous-total Vital</div><div class="val red">${_n(vitalTotal)}</div><div class="sub">${_n(vitalAvg)}/mois</div></div>
      <div class="card"><div class="lbl">Aides mensuelles</div><div class="val green">${_n(aidsTotal)}/mois</div></div>
      <div class="card"><div class="lbl">Reste a financer (global)</div><div class="val ${resteGlobal > 0 ? 'red' : 'green'}">${_n(resteGlobal)}/mois</div></div>
      <div class="card"><div class="lbl">Reste a financer (vital)</div><div class="val ${resteVital > 0 ? 'red' : 'green'}">${_n(resteVital)}/mois</div></div>
    </div>
    <table>
      <thead><tr><th>Type / Categorie</th><th class="r">Total ${year}</th><th class="r">Moy./mois</th></tr></thead>
      <tbody>${typeRows}</tbody>
      <tfoot><tr style="font-weight:700;border-top:2px solid #a0aec0">
        <td>Total</td><td class="r">${_n(grandTotal)}</td><td class="r">${_n(grandAvg)}/mois</td>
      </tr></tfoot>
    </table>
    ${STATE.expense_aids.length ? `
    <h3 style="margin-top:12pt">Aides &amp; revenus mensuels</h3>
    <table>
      <thead><tr><th>Aide</th><th>Type</th><th class="r">Montant</th></tr></thead>
      <tbody>
        ${STATE.expense_aids.map(a => {
          const montant = aidMontant(a);
          const typeLabel = a.type === 'immo' ? 'CF immo (dynamique)' : 'Fixe';
          return `<tr>
            <td>${a.nom || '—'}</td>
            <td class="muted" style="font-size:8.5pt">${typeLabel}</td>
            <td class="r green">${montant >= 0 ? '+' : ''}${_n(montant)}/mois</td>
          </tr>`;
        }).join('')}
        <tr style="font-weight:700;border-top:1.5px solid #a0aec0">
          <td>Total aides</td><td></td><td class="r green">${_n(aidsTotal)}/mois</td>
        </tr>
      </tbody>
    </table>` : ''}
  </div>`;
}

function _pdfPortfolioFire(now) {
  _fpInit();
  _vpwInit();
  const curYear = now.getFullYear();

  // ── Simulations FIRE ────────────────────────────────────────────────────────
  const savedDwz = _fp.dwzMode;
  _fp.dwzMode = false;
  const { data: cData, fireYear: cFireYear } = runFireSimulation();
  _fp.dwzMode = true;
  const { data: dData, fireYear: dFireYear } = runFireSimulation();
  _fp.dwzMode = savedDwz;

  const cFireData = cFireYear ? cData.find(d => d.year === cFireYear) : null;
  const dFireData = dFireYear ? dData.find(d => d.year === dFireYear) : null;
  const cLast = cData[cData.length - 1];
  const dLast = dData[dData.length - 1];

  const cRetAnnuel  = cFireData ? Math.round(cFireData.yearStart * _fp.swr / 100) : 0;
  const cRetMensuel = Math.round(cRetAnnuel / 12);
  const dRetMensuel = dFireData ? Math.round(dFireData.withdrawal / 12) : 0;

  const fireRows = cData.map(d => {
    const bg = d.isFireYear ? 'background:#fef3c7' : d.inFire ? 'background:#f8fafc' : '';
    return `<tr style="${bg}">
      <td>${d.age} ans${d.isFireYear ? ' 🔥' : ''}</td>
      <td class="r">${_n(d.yearStart)}</td>
      <td class="r green">+${_n(d.gain)}</td>
      <td class="r">${d.contribution > 0 ? '+' + _n(d.contribution) : '—'}</td>
      <td class="r">${d.withdrawal > 0 ? '−' + _n(d.withdrawal) : '—'}</td>
      <td class="r">${_n(d.retMensuel)}/m</td>
      <td class="r"><strong>${d.ruined ? '⚠ 0' : _n(d.portfolio)}</strong></td>
    </tr>`;
  }).join('');

  const dwzRows = dData.map(d => {
    const bg = d.isFireYear ? 'background:#ffedd5' : d.inFire ? 'background:#f8fafc' : '';
    const retM = d.withdrawal > 0 ? Math.round(d.withdrawal / 12) : 0;
    return `<tr style="${bg}">
      <td>${d.age} ans${d.isFireYear ? ' 💀' : ''}</td>
      <td class="r">${_n(d.yearStart)}</td>
      <td class="r green">+${_n(d.gain)}</td>
      <td class="r">${d.contribution > 0 ? '+' + _n(d.contribution) : '—'}</td>
      <td class="r">${d.withdrawal > 0 ? '−' + _n(d.withdrawal) : '—'}</td>
      <td class="r">${retM > 0 ? _n(retM) + '/m' : '—'}</td>
      <td class="r"><strong>${d.ruined ? '⚠ 0' : _n(d.portfolio)}</strong></td>
    </tr>`;
  }).join('');

  // ── VPW ─────────────────────────────────────────────────────────────────────
  const vpwResult = vpwCurrentResult();
  const vpwRows   = projectVPW();
  const vpwSection = vpwResult && vpwResult.monthlyWithdrawal > 0 ? `
    <div class="section pb">
      <h2>Simulation VPW (Variable Percentage Withdrawal)</h2>
      <div class="grid3" style="margin-bottom:10pt">
        <div class="card">
          <div class="lbl">Age actuel → cible</div>
          <div class="val">${_fp.age} → ${_vpwParams.targetAge} ans</div>
        </div>
        <div class="card">
          <div class="lbl">Retrait mensuel actuel</div>
          <div class="val">${_n(Math.round(vpwResult.monthlyWithdrawal))}/mois</div>
          <div class="sub">${_n(Math.round(vpwResult.annualWithdrawal))}/an · facteur ${(vpwResult.vpwFactor * 100).toFixed(2)}%</div>
        </div>
        <div class="card">
          <div class="lbl">Rendement attendu</div>
          <div class="val">${_vpwParams.rendement}%</div>
        </div>
      </div>
      <table>
        <thead><tr>
          <th>Age / Annee</th>
          <th class="r">Portfolio</th>
          <th class="r">Retrait VPW</th>
          <th class="r">Facteur</th>
        </tr></thead>
        <tbody>${vpwRows.map(r => `<tr>
          <td>${r.age} ans (${r.year})</td>
          <td class="r">${_n(r.portfolio)}</td>
          <td class="r">${_n(Math.round(r.monthlyWithdrawal))}/mois</td>
          <td class="r">${r.vpwPct.toFixed(2)}%</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>` : '';

  // ── Simulations de projection ────────────────────────────────────────────────
  const sims = loadProjections();
  const { total, totalCharges } = globalStats();
  const pv = Math.max(0, total - totalCharges);
  const projSection = sims.length ? `
    <div class="section pb">
      <h2>Simulations de projection</h2>
      <div class="card" style="margin-bottom:10pt;display:inline-block;padding:6pt 12pt">
        <div class="lbl">Capital de depart</div>
        <div class="val">${_n(Math.round(pv))}</div>
      </div>
      <table>
        <thead><tr>
          <th>Simulation</th>
          <th class="r">Horizon</th>
          <th class="r">Rendement</th>
          <th class="r">Versements</th>
          <th class="r">Valeur projetee</th>
          <th class="r">Gain vs. aujourd'hui</th>
        </tr></thead>
        <tbody>${sims.map(sim => {
          const { fv, gain } = projCalc(sim);
          const gainPct  = pv > 0 ? ((gain / pv) * 100).toFixed(1) : '0.0';
          const pmtLine  = sim.pmt > 0 ? `+${_n(sim.pmt)}/mois` : '—';
          const yearsLeft = Number(sim.annee) - curYear;
          const yLabel    = yearsLeft > 0 ? `dans ${yearsLeft} an${yearsLeft > 1 ? 's' : ''}` : 'cette annee';
          return `<tr>
            <td><strong>${esc(sim.nom)}</strong></td>
            <td class="r">${sim.annee} (${yLabel})</td>
            <td class="r">${sim.rate}%/an</td>
            <td class="r">${pmtLine}</td>
            <td class="r"><strong>${_n(fv)}</strong></td>
            <td class="r ${gain >= 0 ? 'green' : 'red'}">${gain >= 0 ? '+' : ''}${_n(gain)} (${gain >= 0 ? '+' : ''}${gainPct}%)</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>` : '';

  if (!cData.length && !sims.length) return '';

  return `
    <div class="section pb">
      <h2>Simulation FIRE Classique</h2>
      <div class="grid3" style="margin-bottom:10pt">
        <div class="card">
          <div class="lbl">Age FIRE</div>
          <div class="val ${cFireData ? 'amber' : ''}">${cFireData ? cFireData.age + ' ans (' + (curYear + cFireYear) + ')' : 'Non atteint'}</div>
          <div class="sub">SWR ${_fp.swr}% · age actuel ${_fp.age} ans</div>
        </div>
        <div class="card">
          <div class="lbl">Retrait FIRE</div>
          <div class="val">${_n(cRetMensuel)}/mois</div>
          <div class="sub">${_n(cRetAnnuel)}/an</div>
        </div>
        <div class="card">
          <div class="lbl">Portfolio final</div>
          <div class="val">${cLast ? _n(cLast.portfolio) : '—'}</div>
          <div class="sub">${cLast ? cLast.age + ' ans' : ''}</div>
        </div>
      </div>
      <table>
        <thead><tr>
          <th>Age</th><th class="r">Debut</th><th class="r">Rendement</th>
          <th class="r">Versements</th><th class="r">Retraits</th>
          <th class="r">Retrait/mois</th><th class="r">Fin</th>
        </tr></thead>
        <tbody>${fireRows}</tbody>
      </table>
    </div>

    <div class="section pb">
      <h2>Simulation Die with Zero</h2>
      <div class="grid3" style="margin-bottom:10pt">
        <div class="card">
          <div class="lbl">Age DWZ</div>
          <div class="val ${dFireData ? 'amber' : ''}">${dFireData ? dFireData.age + ' ans (' + (curYear + dFireYear) + ')' : 'Non atteint'}</div>
          <div class="sub">Epuisement a ${_fp.dwzTargetAge || 90} ans</div>
        </div>
        <div class="card">
          <div class="lbl">Retrait DWZ</div>
          <div class="val">${_n(dRetMensuel)}/mois</div>
          <div class="sub">${_n(dRetMensuel * 12)}/an</div>
        </div>
        <div class="card">
          <div class="lbl">Portfolio final</div>
          <div class="val">${dLast ? _n(dLast.portfolio) : '—'}</div>
          <div class="sub">${dLast ? dLast.age + ' ans' : ''}</div>
        </div>
      </div>
      <table>
        <thead><tr>
          <th>Age</th><th class="r">Debut</th><th class="r">Rendement</th>
          <th class="r">Versements</th><th class="r">Retraits</th>
          <th class="r">Retrait/mois</th><th class="r">Fin</th>
        </tr></thead>
        <tbody>${dwzRows}</tbody>
      </table>
    </div>

    ${vpwSection}
    ${projSection}`;
}

// ── Rapport Portfolio ─────────────────────────────────────────────────────────

function generatePdfPortfolio() {
  const now     = new Date();
  const dateStr = now.toLocaleDateString('fr-FR',{day:'2-digit',month:'long',year:'numeric'});
  const gs      = globalStats();

  // Positions par portefeuille → enveloppe
  let sections = '';
  STATE.portfolios.forEach(pf => {
    const ps   = portfolioStats(pf.id);
    const envs = STATE.envelopes.filter(e => e.portfolio_id === pf.id);
    let envRows = '';
    envs.forEach(env => {
      const es   = envelopeStats(env.id);
      const pls  = es.invested > 0 ? (es.total - es.invested) / es.invested * 100 : 0;
      const positions = STATE.positions.filter(p => p.envelope_id === env.id);
      if (!positions.length) return;
      envRows += `<h3>${env.nom} <span class="muted">(${env.type})</span> — ${_n(es.total)}
        <span class="tag ${_sgn(es.total-es.invested) === 'green' ? 'tag-green':'tag-red'}">${_pct(pls)}</span></h3>
        <table>
          <thead><tr>
            <th>Identifiant / Nom</th>
            <th class="r">Quantité</th>
            <th class="r">Prix achat unit.</th>
            <th class="r">Prix actuel</th>
            <th class="r">Valeur</th>
            <th class="r">+/−</th>
          </tr></thead>
          <tbody>`;
      positions.forEach(pos => {
        const qty  = Number(pos.quantite)||0;
        const pa   = Number(pos.prix_achat)||0;
        const isEp = isPosEpargne(pos, env.type);
        const va   = isEp ? (pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : pa) : null;
        const prix = isEp ? 1 : currentPrice(pos.identifiant, env.type);
        const val  = isEp ? va : prix*qty;
        const pv   = isEp ? (va - pa) : (prix - pa) * qty;
        const pls2 = isEp ? (pa > 0 ? (va - pa) / pa * 100 : 0) : (pa>0 ? (prix-pa)/pa*100 : 0);
        const posNom = pos.nom && pos.nom !== pos.identifiant ? pos.nom
          : (STATE.prices.find(p => p.isin === pos.identifiant)?.nom || '');
        envRows += `<tr>
          <td><strong>${pos.identifiant}</strong>${posNom && posNom !== pos.identifiant?` <span class="muted">— ${posNom}</span>`:''}</td>
          <td class="r">${isEp?(qty>0?qty+'%':'—'):qty}</td>
          <td class="r muted">${isEp?_n(pa):_n(pa)}</td>
          <td class="r">${isEp?(va!==pa?_n(va):'—'):_n(prix)}</td>
          <td class="r"><strong>${_n(val)}</strong></td>
          <td class="r ${_sgn(pls2)}">${isEp&&pa>0?_pct(pls2):(isEp?'—':_pct(pls2))}</td>
        </tr>`;
      });
      envRows += `</tbody></table>`;
    });
    if (!envRows) return;
    const pfPls = ps.invested>0?(ps.total-ps.invested)/ps.invested*100:0;
    sections += `<div class="section">
      <h2>${pf.nom} <span style="font-size:10pt;font-weight:400">— ${_n(ps.total)}
        <span class="${_sgn(pfPls)}">(${_pct(pfPls)})</span></span></h2>
      ${envRows}
    </div>`;
  });

  // Immobilier (résumé)
  let immoSection = '';
  if (STATE.biens_immo.length) {
    const ig = immoGlobalStats(now.getFullYear());
    immoSection = `<div class="section pb">
      <h2>Immobilier locatif</h2>
      <div class="grid4">
        <div class="card"><div class="lbl">Valeur brute</div><div class="val">${_n(ig.brut)}</div></div>
        <div class="card"><div class="lbl">Capital remboursé</div><div class="val green">${_n(ig.equity)}</div></div>
        <div class="card"><div class="lbl">Restant dû</div><div class="val amber">${_n(ig.crd)}</div></div>
        <div class="card"><div class="lbl">CF projeté</div><div class="val ${_sgn(ig.cfProjete/12)}">${_n(ig.cfProjete/12)}/mois</div></div>
      </div>
      <table>
        <thead><tr><th>Bien</th><th>Surface</th><th>Prix achat</th><th class="r">Rdt brut</th><th class="r">Rdt net</th><th class="r">CF/mois</th></tr></thead>
        <tbody>
        ${STATE.biens_immo.map(b => {
          const r = immoRentabilite(b);
          return `<tr>
            <td><strong>${b.nom}</strong></td>
            <td>${b.surface_m2?b.surface_m2+' m²':'—'}</td>
            <td>${_n(b.prix_achat)}</td>
            <td class="r">${_pct(r.rendBrut,false)}</td>
            <td class="r ${_sgn(r.rendNetCredit)}">${_pct(r.rendNetCredit)}</td>
            <td class="r ${_sgn(r.cfMensCredit)}">${_n(r.cfMensCredit)}/mois</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>
    </div>`;
  }

  // Charges à venir (frais ponctuels déductibles par portfolio)
  let chargesSection = '';
  if (STATE.charges.length) {
    const total = STATE.charges.reduce((s,c)=>s+Number(c.montant||0),0);
    chargesSection = `<div class="section">
      <h2>Charges à venir</h2>
      <table>
        <thead><tr><th>Charge</th><th class="r">Montant</th><th>Date de fin</th></tr></thead>
        <tbody>
          ${STATE.charges.map(c=>`<tr>
            <td>${c.nom||c.label||'—'}</td>
            <td class="r">${_n(c.montant)}</td>
            <td class="muted">${c.date_fin ? new Date(c.date_fin+'T00:00:00').toLocaleDateString('fr-FR') : '—'}</td>
          </tr>`).join('')}
          <tr style="font-weight:700;border-top:2px solid #a0aec0"><td>Total</td><td class="r">${_n(total)}</td><td></td></tr>
        </tbody>
      </table>
    </div>`;
  }

  // Patrimoine global consolidé
  const pfNet    = Math.max(0, gs.total - gs.totalCharges);
  const plGlobal = gs.invested > 0 ? (gs.total - gs.invested) / gs.invested * 100 : 0;
  let immoBrut = 0, immoDette = 0;
  STATE.biens_immo.forEach(b => { immoBrut += Number(b.prix_achat||0); immoDette += immoCapitalRestantDu(b, now); });
  let residBrut = 0, residNet = 0, residDette = 0;
  (STATE.residences||[]).forEach(r => {
    residBrut  += residValeurPart(r);
    residNet   += residPatrimoineNet(r, now);
    residDette += residCapitalRestantDu(r, now);
  });
  const totalBrut  = gs.total + immoBrut + residBrut;
  const totalNet   = pfNet + Math.max(0, immoBrut - immoDette) + residNet;
  const totalDette = gs.totalCharges + immoDette + residDette;
  const hasImmo    = STATE.biens_immo.length > 0;
  const hasResid   = (STATE.residences||[]).length > 0;

  // Résidences (résumé)
  let residSection = '';
  if (hasResid) {
    residSection = `<div class="section pb">
      <h2>Résidences</h2>
      <div class="grid3" style="margin-bottom:8pt">
        <div class="card"><div class="lbl">Valeur estimée (ma part)</div><div class="val green">${_n(Math.round(residBrut))}</div></div>
        <div class="card"><div class="lbl">Patrimoine net</div><div class="val green">${_n(Math.round(residNet))}</div></div>
        <div class="card"><div class="lbl">Crédit restant</div><div class="val amber">${_n(Math.round(residDette))}</div></div>
      </div>
      <table>
        <thead><tr><th>Résidence</th><th>Type</th><th>Part</th><th class="r">Valeur estimée</th><th class="r">Valeur ma part</th><th class="r">Patrimoine net</th></tr></thead>
        <tbody>
        ${(STATE.residences||[]).map(r => {
          const qp   = Math.round(residQP(r) * 100);
          const val  = Math.round(residValeurRef(r));
          const vPart= Math.round(residValeurPart(r));
          const net  = Math.round(residPatrimoineNet(r, now));
          const pv   = Math.round(residPlusValue(r));
          return `<tr>
            <td><strong>${r.nom}</strong></td>
            <td>${r.type === 'principale' ? 'Principale' : 'Secondaire'}</td>
            <td>${qp}%</td>
            <td class="r">${_n(val)}</td>
            <td class="r">${_n(vPart)}</td>
            <td class="r ${_sgn(net)}">${_n(net)}</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>
    </div>`;
  }

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Rapport Portfolio — ${dateStr}</title>
  ${_pdfStyle()}
  </head><body>
    <div class="no-print"><button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">🖨 Imprimer / Enregistrer PDF</button></div>
    ${_pdfHeader('Rapport Portfolio', `Synthèse au ${dateStr}`, dateStr)}

    ${(hasImmo || hasResid) ? `
    <div class="section">
      <h2>🌍 Patrimoine global consolidé</h2>
      <div class="grid4" style="margin-bottom:8pt">
        <div class="card"><div class="lbl">Valeur brute totale</div><div class="val">${_n(Math.round(totalBrut))}</div><div class="sub">Tous actifs</div></div>
        <div class="card"><div class="lbl">Valeur nette totale</div><div class="val green">${_n(Math.round(totalNet))}</div><div class="sub">Après dettes</div></div>
        <div class="card"><div class="lbl">Dette totale</div><div class="val amber">${_n(Math.round(totalDette))}</div><div class="sub">Crédits + charges</div></div>
        <div class="card"><div class="lbl">Ratio net / brut</div><div class="val">${totalBrut > 0 ? (totalNet/totalBrut*100).toFixed(1)+'%' : '—'}</div></div>
      </div>
      <table>
        <thead><tr><th>Composante</th><th class="r">Valeur brute</th><th class="r">Valeur nette</th></tr></thead>
        <tbody>
          <tr><td>📊 Patrimoine financier</td><td class="r">${_n(gs.total)}</td><td class="r ${_sgn(pfNet)}">${_n(pfNet)}</td></tr>
          ${hasImmo  ? `<tr><td>🏠 Immobilier locatif</td><td class="r">${_n(immoBrut)}</td><td class="r green">${_n(Math.round(immoBrut-immoDette))}</td></tr>` : ''}
          ${hasResid ? `<tr><td>🏡 Résidences</td><td class="r">${_n(Math.round(residBrut))}</td><td class="r green">${_n(Math.round(residNet))}</td></tr>` : ''}
        </tbody>
        <tfoot>
          <tr style="font-weight:700;border-top:2px solid #a0aec0">
            <td>Total</td>
            <td class="r">${_n(Math.round(totalBrut))}</td>
            <td class="r green">${_n(Math.round(totalNet))}</td>
          </tr>
        </tfoot>
      </table>
    </div>` : ''}

    <div class="section">
      <h2>📊 Patrimoine financier</h2>
      <div class="grid4">
        <div class="card"><div class="lbl">Valeur totale</div><div class="val">${_n(gs.total)}</div><div class="sub">Portefeuille</div></div>
        <div class="card"><div class="lbl">Capital investi</div><div class="val">${_n(gs.invested)}</div></div>
        <div class="card"><div class="lbl">Plus-value</div><div class="val ${_sgn(gs.total-gs.invested)}">${_n(gs.total-gs.invested)}</div><div class="sub ${_sgn(plGlobal)}">${_pct(plGlobal)}</div></div>
        <div class="card"><div class="lbl">Répartition</div>
          <div style="font-size:9pt;margin-top:3pt">
            Actions: <strong>${gs.alloc.actions}%</strong><br>
            Oblig.: <strong>${gs.alloc.obligations}%</strong><br>
            Cash: <strong>${gs.alloc.cash}%</strong>
          </div>
        </div>
      </div>
    </div>

    ${sections}
    ${immoSection}
    ${residSection}
    ${chargesSection}
    ${_pdfPortfolioExpenses(now)}
    ${_pdfPortfolioFire(now)}
    ${_pdfFooter(dateStr)}
  </body></html>`;
  _pdfOpen(html);
}

// ── Rapport Immobilier ────────────────────────────────────────────────────────

function generatePdfImmo() {
  const now     = new Date();
  const year    = now.getFullYear();
  const dateStr = now.toLocaleDateString('fr-FR',{day:'2-digit',month:'long',year:'numeric'});
  const ig      = immoGlobalStats(year);

  let biensHtml = '';
  STATE.biens_immo.forEach(b => {
    const r   = immoRentabilite(b);
    const rr  = immoRentabiliteReelle(b.id, year);
    const crd = immoCapitalRestantDu(b, now);
    const remb= Math.max(0, Number(b.montant_credit||0) - crd);
    const pct = Number(b.montant_credit||0)>0 ? Math.round(remb/Number(b.montant_credit)*100) : null;
    const hasCr = Number(b.montant_credit||0)>0;

    biensHtml += `
    <div class="section">
      <h2>${b.nom}</h2>
      <div class="grid4" style="margin-bottom:8pt">
        <div class="card"><div class="lbl">Prix d'achat</div><div class="val">${_n(b.prix_achat)}</div></div>
        <div class="card"><div class="lbl">Surface</div><div class="val">${b.surface_m2||'—'} m²</div></div>
        <div class="card"><div class="lbl">Loyer annuel HT</div><div class="val green">${_n(b.loyer_annuel_ht)}</div><div class="sub">${_n(Number(b.loyer_annuel_ht||0)/12)}/mois</div></div>
        <div class="card"><div class="lbl">Taxe foncière</div><div class="val">${_n(b.taxe_fonciere)}/an</div></div>
      </div>

      <div class="grid2">
        <div>
          <h3>Rentabilité théorique</h3>
          <table>
            <thead><tr><th>Indicateur</th>${hasCr?'<th class="r">Pendant crédit</th>':''}<th class="r">Post crédit</th></tr></thead>
            <tbody>
              <tr><td>Rendement brut</td>${hasCr?`<td class="r">${_pct(r.rendBrut,false)}</td>`:''}<td class="r">${_pct(r.rendBrut,false)}</td></tr>
              <tr><td>Rendement net</td>${hasCr?`<td class="r ${_sgn(r.rendNetCredit)}">${_pct(r.rendNetCredit)}</td>`:''}<td class="r ${_sgn(r.rendNetPost)}">${_pct(r.rendNetPost)}</td></tr>
              <tr><td>Cashflow annuel</td>${hasCr?`<td class="r ${_sgn(r.cfAnnCredit)}">${_n(r.cfAnnCredit)}</td>`:''}<td class="r ${_sgn(r.cfAnnPost)}">${_n(r.cfAnnPost)}</td></tr>
              <tr><td>Cashflow mensuel</td>${hasCr?`<td class="r ${_sgn(r.cfMensCredit)}"><strong>${_n(r.cfMensCredit)}/mois</strong></td>`:''}<td class="r ${_sgn(r.cfMensPost)}"><strong>${_n(r.cfMensPost)}/mois</strong></td></tr>
            </tbody>
          </table>
        </div>
        <div>
          <h3>Réel ${year}</h3>
          ${rr&&(rr.moisLoyers>0||rr.moisCharges>0) ? `<table>
            <tbody>
              <tr><td>Loyers HT perçus</td><td class="r green">${_n(rr.loyersHt)}</td></tr>
              <tr><td>Dépenses + TF</td><td class="r red">−${_n(rr.depenses+rr.taxe)}</td></tr>
              <tr><td>Cashflow réel YTD</td><td class="r ${_sgn(rr.cfReel)}"><strong>${_n(rr.cfReel)}</strong></td></tr>
              <tr><td>Cashflow projeté</td><td class="r ${_sgn(rr.cfProjete)}"><strong>${_n(rr.cfProjete/12)}/mois</strong></td></tr>
              <tr><td class="muted">Mois de données</td><td class="r muted">${rr.moisLoyers} loyers · ${rr.moisCharges} charges</td></tr>
            </tbody>
          </table>` : `<p class="muted" style="padding:8pt 0">Aucune donnée saisie pour ${year}</p>`}
        </div>
      </div>

      ${hasCr ? `<h3>Capital crédit</h3>
      <table>
        <tbody>
          <tr><td>Emprunté</td><td class="r">${_n(b.montant_credit)}</td><td>Durée</td><td class="r">${b.duree_credit_mois} mois</td></tr>
          <tr><td>Remboursé</td><td class="r green">${_n(remb)}</td><td>Mensualité</td><td class="r">${_n(immoMensualite(b))}/mois</td></tr>
          <tr><td>Restant dû</td><td class="r amber">${_n(crd)}</td><td>Taux annuel</td><td class="r">${(Number(b.taux_credit||0)*100).toFixed(2)}%</td></tr>
        </tbody>
      </table>
      <div class="bar-bg"><div class="bar-fg" style="width:${pct}%"></div></div>
      <p class="muted" style="text-align:right;font-size:8.5pt;margin-top:2pt">${pct}% remboursé</p>` : ''}
    </div>`;
  });

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Rapport Immobilier — ${dateStr}</title>
  ${_pdfStyle()}
  </head><body>
    <div class="no-print"><button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">🖨 Imprimer / Enregistrer PDF</button></div>
    ${_pdfHeader('Rapport Immobilier Locatif', `Synthèse au ${dateStr}`, dateStr)}

    <div class="section">
      <h2>Patrimoine global · ${STATE.biens_immo.length} bien${STATE.biens_immo.length>1?'s':''}</h2>
      <div class="grid4">
        <div class="card"><div class="lbl">Valeur brute</div><div class="val">${_n(ig.brut)}</div></div>
        <div class="card"><div class="lbl">Capital remboursé</div><div class="val green">${_n(ig.equity)}</div></div>
        <div class="card"><div class="lbl">Restant dû</div><div class="val amber">${_n(ig.crd)}</div></div>
        <div class="card"><div class="lbl">Valeur nette</div><div class="val">${_n(ig.brut-ig.crd)}</div></div>
      </div>
      <div class="grid4">
        <div class="card"><div class="lbl">CF théorique</div><div class="val ${_sgn(ig.cfAnnCredit/12)}">${_n(ig.cfAnnCredit/12)}/mois</div></div>
        <div class="card"><div class="lbl">CF projeté ${year}</div><div class="val ${_sgn(ig.cfProjete/12)}">${_n(ig.cfProjete/12)}/mois</div><div class="sub">${_pct(ig.rendProjete)} rdt</div></div>
        <div class="card"><div class="lbl">Rdt brut moy.</div><div class="val">${_pct(ig.rendBrut,false)}</div></div>
        <div class="card"><div class="lbl">Rdt net (crédit)</div><div class="val ${_sgn(ig.rendNetCredit)}">${_pct(ig.rendNetCredit)}</div></div>
      </div>
    </div>

    ${biensHtml}
    ${_pdfFooter(dateStr)}
  </body></html>`;
  _pdfOpen(html);
}

// ── Rapport Résidences ───────────────────────────────────────────────────────

function generatePdfResidences() {
  const now     = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
  const resids  = STATE.residences || [];

  if (!resids.length) { alert('Aucune résidence enregistrée.'); return; }

  // Totaux globaux
  let totalBrut = 0, totalNet = 0, totalDette = 0, totalRemb = 0;
  resids.forEach(r => {
    totalBrut  += residValeurPart(r);
    totalNet   += residPatrimoineNet(r, now);
    totalDette += residCapitalRestantDu(r, now);
    totalRemb  += residCapitalRembourse(r, now);
  });

  // Détail par résidence
  const residHtml = resids.map(r => {
    const qp      = residQP(r);
    const valTot  = residValeurRef(r);
    const valPart = residValeurPart(r);
    const pxPart  = residPrixAchatPart(r);
    const crd     = residCapitalRestantDu(r, now);
    const remb    = residCapitalRembourse(r, now);
    const net     = residPatrimoineNet(r, now);
    const pv      = residPlusValue(r);
    const C       = Number(r.montant_credit || 0);
    const hasCr   = C > 0;
    const mens    = residMensualite(r);
    const assur   = Number(r.mensualite_assurance || 0);
    const soldee  = r.credit_part_soldee == 1 || r.credit_part_soldee === true || r.credit_part_soldee === 'true';
    const pct     = hasCr ? Math.round((soldee ? C : remb) / C * 100) : 100;
    const pvCol   = pv >= 0 ? 'green' : 'red';
    const badge   = r.type === 'principale' ? 'PRINCIPALE' : 'SECONDAIRE';
    const qpLabel = qp < 1 ? ` · Ma part : ${Math.round(qp*100)}%` : '';

    // Calcul date de fin du crédit
    let dateFin = '—';
    if (hasCr && r.date_debut_credit && Number(r.duree_credit_mois)) {
      const d = new Date(r.date_debut_credit);
      d.setMonth(d.getMonth() + Number(r.duree_credit_mois));
      dateFin = d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    }

    return `
    <div class="section">
      <h2>${r.nom} <span style="font-size:9pt;font-weight:400;background:#e9d8fd;color:#553c9a;padding:1pt 6pt;border-radius:3pt">${badge}</span>${qpLabel ? `<span style="font-size:9pt;font-weight:400;color:#975a16"> ${qpLabel}</span>` : ''}</h2>

      <div class="grid${qp < 1 ? '4' : '3'}" style="margin-bottom:8pt">
        ${qp < 1 ? `<div class="card"><div class="lbl">Valeur totale estimée</div><div class="val">${_n(Math.round(valTot))}</div></div>` : ''}
        <div class="card"><div class="lbl">Valeur ma part (${Math.round(qp*100)}%)</div><div class="val green">${_n(Math.round(valPart))}</div>${r.date_valeur_estimee ? `<div class="sub">MAJ ${new Date(r.date_valeur_estimee+'T00:00:00').toLocaleDateString('fr-FR')}</div>` : ''}</div>
        <div class="card"><div class="lbl">Patrimoine net</div><div class="val green">${_n(Math.round(net))}</div></div>
        <div class="card"><div class="lbl">Plus-value latente</div><div class="val ${pvCol}">${pv>=0?'+':''}${_n(Math.round(pv))}</div></div>
      </div>

      <div class="grid2">
        <div>
          <h3>Patrimoine</h3>
          <table>
            <tbody>
              ${qp < 1 ? `
              <tr><td>Prix d'achat total</td><td class="r muted">${_n(Number(r.prix_achat||0))}</td></tr>
              <tr><td>Prix d'achat ma part</td><td class="r">${_n(Math.round(pxPart))}</td></tr>
              <tr><td>Valeur estimée totale</td><td class="r muted">${_n(Math.round(valTot))}</td></tr>
              <tr><td>Valeur estimée ma part</td><td class="r green">${_n(Math.round(valPart))}</td></tr>
              ` : `
              <tr><td>Prix d'achat</td><td class="r">${_n(Number(r.prix_achat||0))}</td></tr>
              <tr><td>Valeur estimée</td><td class="r green">${_n(Math.round(valPart))}</td></tr>
              `}
              <tr><td>Plus-value latente</td><td class="r ${pvCol}">${pv>=0?'+':''}${_n(Math.round(pv))}</td></tr>
              ${hasCr ? `
              <tr><td>Mon crédit</td><td class="r">${_n(C)}</td></tr>
              <tr><td>Capital remboursé</td><td class="r" style="color:#2b6cb0">${soldee ? _n(C)+' ✓' : _n(Math.round(remb))}</td></tr>
              <tr><td>Capital restant dû</td><td class="r ${crd > 0 ? 'amber' : 'green'}">${soldee ? '0 — Soldé ✓' : _n(Math.round(crd))}</td></tr>
              ` : `<tr><td>Crédit</td><td class="r green">Soldé ✓</td></tr>`}
              <tr style="font-weight:700;border-top:1.5px solid #a0aec0">
                <td>Patrimoine net</td><td class="r green">${_n(Math.round(net))}</td>
              </tr>
            </tbody>
          </table>
          ${hasCr ? `
          <div style="margin-top:6pt">
            <div style="background:#e2e8f0;border-radius:2pt;height:6pt">
              <div style="background:#3182ce;height:6pt;border-radius:2pt;width:${pct}%"></div>
            </div>
            <p style="font-size:8.5pt;color:#718096;text-align:right;margin-top:2pt">${soldee ? '100% — Soldé ✓' : pct + '% de mon crédit remboursé'}</p>
          </div>` : ''}
        </div>
        <div>
          <h3>Crédit${hasCr ? '' : ' (aucun)'}</h3>
          ${hasCr ? `<table>
            <tbody>
              <tr><td>Montant</td><td class="r">${_n(C)}</td></tr>
              <tr><td>Durée</td><td class="r">${r.duree_credit_mois} mois</td></tr>
              <tr><td>Taux annuel</td><td class="r">${(Number(r.taux_credit||0)*100).toFixed(2)}%</td></tr>
              <tr><td>Mensualité crédit</td><td class="r amber">${_n(Math.round(mens))}/mois</td></tr>
              ${assur > 0 ? `<tr><td>Assurance crédit</td><td class="r">${_n(assur)}/mois</td></tr>` : ''}
              <tr><td>Mensualité totale</td><td class="r" style="font-weight:700">${_n(Math.round(mens+assur))}/mois</td></tr>
              ${r.numero_pret ? `<tr><td>N° prêt</td><td class="r muted"><span class="num">${r.numero_pret}</span></td></tr>` : ''}
              ${r.date_debut_credit ? `<tr><td>Début</td><td class="r">${r.date_debut_credit}</td></tr>` : ''}
              <tr><td>Fin théorique</td><td class="r">${dateFin}</td></tr>
              <tr><td>Ma part</td><td class="r ${soldee ? 'green' : 'amber'}">${soldee ? 'Remboursée ✓' : 'En cours'}</td></tr>
            </tbody>
          </table>` : `<p class="muted" style="padding:8pt 0">Pas de crédit — bien entièrement acquis.</p>`}
          ${r.surface_m2 || r.prix_achat ? `
          <h3 style="margin-top:10pt">Caractéristiques</h3>
          <table><tbody>
            ${r.surface_m2 ? `<tr><td>Surface</td><td class="r">${r.surface_m2} m²</td></tr>` : ''}
            ${r.surface_m2 && r.prix_achat ? `<tr><td>Prix/m²</td><td class="r muted">${_n(Math.round(Number(r.prix_achat)/Number(r.surface_m2)))}/m²</td></tr>` : ''}
          </tbody></table>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">
  <title>Rapport Résidences — ${dateStr}</title>
  ${_pdfStyle()}
  </head><body>
    <div class="no-print">
      <button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">
        🖨 Imprimer / Enregistrer PDF
      </button>
    </div>
    ${_pdfHeader('Rapport Résidences', `${resids.length} bien${resids.length>1?'s':''} · Synthèse au ${dateStr}`, dateStr)}

    <div class="section">
      <h2>Patrimoine résidentiel</h2>
      <div class="grid4">
        <div class="card"><div class="lbl">Valeur estimée (mes parts)</div><div class="val green">${_n(Math.round(totalBrut))}</div></div>
        <div class="card"><div class="lbl">Patrimoine net</div><div class="val green">${_n(Math.round(totalNet))}</div></div>
        <div class="card"><div class="lbl">Capital remboursé</div><div class="val" style="color:#2b6cb0">${_n(Math.round(totalRemb))}</div></div>
        <div class="card"><div class="lbl">Crédits restants</div><div class="val ${totalDette > 0 ? 'amber' : 'green'}">${_n(Math.round(totalDette))}</div></div>
      </div>
    </div>

    ${residHtml}
    ${_pdfFooter(dateStr)}
  </body></html>`;
  _pdfOpen(html);
}

// ── Rapport Dépenses ──────────────────────────────────────────────────────────

function generatePdfExpenses() {
  const year    = _expYear || new Date().getFullYear();
  const now     = new Date();
  const dateStr = now.toLocaleDateString('fr-FR',{day:'2-digit',month:'long',year:'numeric'});
  const { entryMap, noteMap } = expLookup();
  const trackedMonths = expTrackedMonthsCount(year);
  const allCatTypes = [...new Set(STATE.expense_categories.map(c => c.type).filter(Boolean))];
  const TYPES = ['vital', 'superflu', ...allCatTypes.filter(t => t !== 'vital' && t !== 'superflu')];
  const TYPE_LABELS = { vital:'Vital', superflu:'Superflux', confort:'Confort', loisir:'Loisirs', 'épargne':'Épargne', immo:'Immo', autre:'Autre' };
  const MOIS = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];

  // Trier catégories par ordre
  const sortedCats = [...STATE.expense_categories].sort((a,b) => {
    const oa = a.ordre!==undefined&&a.ordre!==''?Number(a.ordre):Infinity;
    const ob = b.ordre!==undefined&&b.ordre!==''?Number(b.ordre):Infinity;
    return oa-ob;
  });

  let typeSections = '';
  TYPES.forEach(type => {
    const cats = sortedCats.filter(c=>c.type===type);
    if (!cats.length) return;

    let catRows = '';
    let typeTotal = 0;
    cats.forEach(cat => {
      const items = STATE.expense_items.filter(i=>i.category_id===cat.id);
      if (!items.length) return;
      let catTotal = 0;
      items.forEach(item => {
        for(let m=1;m<=12;m++) {
          const v = Number(entryMap[`${item.id}_${year}_${m}`]||0);
          catTotal += v;
        }
      });
      typeTotal += catTotal;
      const avg = trackedMonths>0 ? catTotal/trackedMonths : 0;
      catRows += `<tr>
        <td style="padding-left:14pt">${cat.nom}</td>
        <td class="r muted">${_n(catTotal)}</td>
        <td class="r"><strong>${_n(avg)}/mois</strong></td>
      </tr>`;
      items.forEach(item => {
        let itemTotal = 0;
        for(let m=1;m<=12;m++) itemTotal += Number(entryMap[`${item.id}_${year}_${m}`]||0);
        if (!itemTotal) return;
        catRows += `<tr style="font-size:8.5pt">
          <td style="padding-left:24pt;color:#718096">${item.nom}</td>
          <td class="r muted">${_n(itemTotal)}</td>
          <td class="r muted">${_n(trackedMonths>0?itemTotal/trackedMonths:0)}/mois</td>
        </tr>`;
      });
    });
    if (!catRows) return;
    const typeAvg = trackedMonths>0?typeTotal/trackedMonths:0;
    typeSections += `
      <h3>${TYPE_LABELS[type]||type}</h3>
      <table>
        <thead><tr><th>Catégorie / Poste</th><th class="r">Total ${year}</th><th class="r">Moy./mois</th></tr></thead>
        <tbody>
          ${catRows}
          <tr style="font-weight:700;border-top:1.5px solid #a0aec0">
            <td>Sous-total ${TYPE_LABELS[type]||type}</td>
            <td class="r">${_n(typeTotal)}</td>
            <td class="r">${_n(typeAvg)}/mois</td>
          </tr>
        </tbody>
      </table>`;
  });

  // Aides et reste
  const aidsTotal = STATE.expense_aids.reduce((s,a)=>s+aidMontant(a),0);
  const totalByType = {};
  TYPES.forEach(t => {
    const ids = STATE.expense_categories.filter(c=>c.type===t).map(c=>c.id);
    const itemIds = STATE.expense_items.filter(i=>ids.includes(i.category_id)).map(i=>i.id);
    totalByType[t] = STATE.expense_entries.filter(e=>Number(e.annee)===year&&itemIds.includes(e.item_id)).reduce((ss,e)=>ss+Number(e.montant||0),0);
  });
  const grandTotal = TYPES.reduce((s,t)=>s+totalByType[t],0);
  const grandAvg   = trackedMonths>0?grandTotal/trackedMonths:0;
  const vitalTotal = totalByType['vital']||0;
  const vitalAvg   = trackedMonths>0?vitalTotal/trackedMonths:0;
  const resteGlobal = grandAvg - aidsTotal;
  const resteVital  = vitalAvg - aidsTotal;

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Rapport Dépenses ${year}</title>
  ${_pdfStyle()}
  </head><body>
    <div class="no-print"><button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">🖨 Imprimer / Enregistrer PDF</button></div>
    ${_pdfHeader(`Rapport Dépenses ${year}`, `${trackedMonths} mois de données · Généré le ${dateStr}`, dateStr)}

    <div class="section">
      <h2>Synthèse</h2>
      <div class="grid3">
        <div class="card"><div class="lbl">Total brut ${year}</div><div class="val red">${_n(grandTotal)}</div><div class="sub">${_n(grandAvg)}/mois · ${trackedMonths} mois</div></div>
        <div class="card"><div class="lbl">Sous-total Vital</div><div class="val red">${_n(vitalTotal)}</div><div class="sub">${_n(vitalAvg)}/mois</div></div>
        <div class="card"><div class="lbl">Aides mensuelles</div><div class="val green">${_n(aidsTotal)}/mois</div></div>
        <div class="card"><div class="lbl">Reste à financer (global)</div><div class="val ${resteGlobal>0?'red':'green'}">${_n(resteGlobal)}/mois</div><div class="sub">après aides</div></div>
        <div class="card"><div class="lbl">Reste à financer (vital)</div><div class="val ${resteVital>0?'red':'green'}">${_n(resteVital)}/mois</div><div class="sub">vital après aides</div></div>
      </div>
    </div>

    <div class="section">
      <h2>Détail par type</h2>
      ${typeSections}
    </div>

    ${STATE.expense_aids.length ? `
    <div class="section">
      <h2>Aides & revenus mensuels</h2>
      <table>
        <thead><tr><th>Aide</th><th class="r">Montant</th></tr></thead>
        <tbody>
          ${STATE.expense_aids.map(a=>`<tr><td>${a.nom||a.label||'—'}${a.type==='immo'?' ⟳':''}</td><td class="r green">${_n(aidMontant(a))}/mois</td></tr>`).join('')}
          <tr style="font-weight:700;border-top:1.5px solid #a0aec0">
            <td>Total aides</td><td class="r green">${_n(aidsTotal)}/mois</td>
          </tr>
        </tbody>
      </table>
    </div>` : ''}

    ${_pdfFooter(dateStr)}
  </body></html>`;
  _pdfOpen(html);
}

// ── Rapport Historique Portfolio ──────────────────────────────────────────────

function generatePdfHistory() {
  const now     = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });

  if (!STATE.history.length) {
    alert('Aucun historique disponible.'); return;
  }

  // Garde le dernier snapshot de chaque mois pour un rapport compact
  function toMonthly(entries) {
    const byMonth = {};
    entries.forEach(e => {
      const key = e.date.slice(0, 7); // YYYY-MM
      if (!byMonth[key] || e.date > byMonth[key].date) byMonth[key] = e;
    });
    return Object.values(byMonth).sort((a, b) => a.date.localeCompare(b.date));
  }

  // Variation vs entrée précédente
  function delta(entries) {
    return entries.map((e, i) => ({
      ...e,
      prev: i > 0 ? entries[i - 1].valeur_actuelle : null,
    }));
  }

  function histRows(entries, showDelta = true) {
    const monthly = delta(toMonthly(entries));
    return monthly.map(e => {
      const pv    = Number(e.pv_euros  || (e.valeur_actuelle - e.valeur_investie)) ;
      const pvPct = Number(e.pv_pct    || (e.valeur_investie > 0 ? (e.valeur_actuelle / e.valeur_investie - 1) * 100 : 0));
      const mDiff = e.prev !== null ? Number(e.valeur_actuelle) - Number(e.prev) : null;
      const mois  = new Date(e.date + 'T00:00:00').toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' });
      return `<tr>
        <td>${mois}</td>
        <td class="r">${_n(e.valeur_investie)}</td>
        <td class="r"><strong>${_n(e.valeur_actuelle)}</strong></td>
        <td class="r ${_sgn(pv)}">${_n(pv)}</td>
        <td class="r ${_sgn(pvPct)}">${_pct(pvPct)}</td>
        ${showDelta ? `<td class="r ${mDiff !== null ? _sgn(mDiff) : ''}">${mDiff !== null ? _n(mDiff) : '—'}</td>` : ''}
      </tr>`;
    }).join('');
  }

  const globalH  = globalHistory();
  const firstDate = globalH.length ? new Date(globalH[0].date + 'T00:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }) : '—';
  const lastH     = globalH.length ? globalH[globalH.length - 1] : null;
  const firstH    = globalH.length ? globalH[0] : null;
  const totalGain = lastH ? Number(lastH.valeur_actuelle) - Number(firstH.valeur_actuelle) : 0;
  const totalGainPct = firstH && Number(firstH.valeur_actuelle) > 0
    ? (Number(lastH.valeur_actuelle) / Number(firstH.valeur_actuelle) - 1) * 100 : 0;

  // Section globale
  const globalSection = `
    <div class="section">
      <h2>Évolution globale</h2>
      <div class="grid3" style="margin-bottom:10pt">
        <div class="card">
          <div class="lbl">Valeur actuelle</div>
          <div class="val">${lastH ? _n(lastH.valeur_actuelle) : '—'}</div>
          <div class="sub">${lastH ? 'Au ' + new Date(lastH.date + 'T00:00:00').toLocaleDateString('fr-FR') : ''}</div>
        </div>
        <div class="card">
          <div class="lbl">Gain depuis le début</div>
          <div class="val ${_sgn(totalGain)}">${_n(totalGain)}</div>
          <div class="sub ${_sgn(totalGainPct)}">${_pct(totalGainPct)} depuis le ${firstDate}</div>
        </div>
        <div class="card">
          <div class="lbl">Points historiques</div>
          <div class="val">${toMonthly(globalH).length} mois</div>
          <div class="sub">${globalH.length} snapshots total</div>
        </div>
      </div>
      <table>
        <thead><tr>
          <th>Mois</th>
          <th class="r">Investi</th>
          <th class="r">Valeur</th>
          <th class="r">+/− €</th>
          <th class="r">+/− %</th>
          <th class="r">Variation mois</th>
        </tr></thead>
        <tbody>${histRows(globalH)}</tbody>
      </table>
    </div>`;

  // Section par portfolio
  let pfSections = '';
  STATE.portfolios.forEach(pf => {
    const pfH = portfolioHistory(pf.id);
    if (!pfH.length) return;
    const pfLast = pfH[pfH.length - 1];

    // Détail par enveloppe (dernier snapshot connu)
    const envs = STATE.envelopes.filter(e => e.portfolio_id === pf.id);
    let envRows = '';
    envs.forEach(env => {
      const envH = envelopeHistory(env.id);
      if (!envH.length) return;
      const last = envH[envH.length - 1];
      const pv   = Number(last.valeur_actuelle) - Number(last.valeur_investie);
      const pvPct = Number(last.valeur_investie) > 0 ? pv / Number(last.valeur_investie) * 100 : 0;
      const firstEnv = envH[0];
      const gain = Number(last.valeur_actuelle) - Number(firstEnv.valeur_actuelle);
      envRows += `<tr>
        <td>${env.nom} <span class="muted">(${env.type})</span></td>
        <td class="r">${_n(last.valeur_investie)}</td>
        <td class="r"><strong>${_n(last.valeur_actuelle)}</strong></td>
        <td class="r ${_sgn(pv)}">${_n(pv)}</td>
        <td class="r ${_sgn(pvPct)}">${_pct(pvPct)}</td>
        <td class="r muted">${envH.length} snap.</td>
      </tr>`;
    });

    pfSections += `
    <div class="section">
      <h2>${pf.nom}</h2>
      ${envRows ? `
      <h3>Composition actuelle</h3>
      <table>
        <thead><tr>
          <th>Enveloppe</th>
          <th class="r">Investi</th>
          <th class="r">Valeur</th>
          <th class="r">+/− €</th>
          <th class="r">+/− %</th>
          <th class="r">Historique</th>
        </tr></thead>
        <tbody>${envRows}</tbody>
      </table>` : ''}
      <h3>Évolution mensuelle</h3>
      <table>
        <thead><tr>
          <th>Mois</th>
          <th class="r">Investi</th>
          <th class="r">Valeur</th>
          <th class="r">+/− €</th>
          <th class="r">+/− %</th>
          <th class="r">Variation mois</th>
        </tr></thead>
        <tbody>${histRows(pfH)}</tbody>
      </table>
    </div>`;
  });

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">
  <title>Historique Portfolio — ${dateStr}</title>
  ${_pdfStyle()}
  <style>
    /* Tableaux historiques plus compacts */
    table td, table th { padding: 3.5pt 6pt; font-size: 9pt; }
  </style>
  </head><body>
    <div class="no-print">
      <button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">
        🖨 Imprimer / Enregistrer PDF
      </button>
    </div>
    ${_pdfHeader('Historique Portfolio', `Du ${firstDate} au ${dateStr}`, dateStr)}
    ${globalSection}
    ${pfSections}
    ${_pdfFooter(dateStr)}
  </body></html>`;

  _pdfOpen(html);
}

function generatePdfFinancier() {
  const now     = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });

  const ASSET_LABELS = { action: 'Actions', bond: 'Obligations', immobilier: 'Immobilier', matieres_premieres: 'Mat. premières', diversifie: 'Diversifié' };
  const ASSET_COLORS = { action: '#3182ce', bond: '#d69e2e', immobilier: '#dd6b20', matieres_premieres: '#d69e2e', diversifie: '#805ad5' };

  // ── Calcul allocation réelle par enveloppe ───────────────────────────────
  function envelopeAlloc(env) {
    const positions = STATE.positions.filter(p => p.envelope_id === env.id);
    let actions = 0, obligations = 0, cash = 0, other = 0;
    positions.forEach(pos => {
      const isEp = isPosEpargne(pos, env.type);
      const val  = isEp
        ? (pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : Number(pos.prix_achat))
        : currentPrice(pos.identifiant, env.type) * Number(pos.quantite);
      if (pos.identifiant === 'LIQUIDITES') { cash += val; return; }
      if (pos.asset_type === 'action')    actions     += val;
      else if (pos.asset_type === 'bond') obligations += val;
      else if (isEp)                      cash        += val;
      else                                other       += val;
    });
    const total = actions + obligations + cash + other;
    return { actions, obligations, cash, other, total };
  }

  // ── Barre SVG inline actions/obligations/cash ────────────────────────────
  function allocBar(a, ob, c, oth, total) {
    if (!total) return '<span class="muted">—</span>';
    const pA  = (a   / total * 100).toFixed(1);
    const pOb = (ob  / total * 100).toFixed(1);
    const pC  = (c   / total * 100).toFixed(1);
    const pOth= (oth / total * 100).toFixed(1);
    return `
      <div style="display:flex;height:7pt;border-radius:3pt;overflow:hidden;margin:3pt 0 2pt;gap:1pt">
        ${a   > 0 ? `<div style="background:#3182ce;width:${pA}%"  title="Actions ${pA}%"></div>`      : ''}
        ${ob  > 0 ? `<div style="background:#d69e2e;width:${pOb}%" title="Obligations ${pOb}%"></div>` : ''}
        ${c   > 0 ? `<div style="background:#38a169;width:${pC}%"  title="Cash ${pC}%"></div>`         : ''}
        ${oth > 0 ? `<div style="background:#a0aec0;width:${pOth}%" title="Non classifié ${pOth}%"></div>` : ''}
      </div>
      <div style="font-size:8pt;color:#718096;display:flex;gap:8pt;flex-wrap:wrap">
        ${a   > 0 ? `<span>🔵 Actions ${pA}%</span>`       : ''}
        ${ob  > 0 ? `<span>🟡 Oblig. ${pOb}%</span>`       : ''}
        ${c   > 0 ? `<span>🟢 Cash ${pC}%</span>`          : ''}
        ${oth > 0 ? `<span>⚪ Non classifié ${pOth}%</span>` : ''}
      </div>`;
  }

  // ── Sections par portfolio ───────────────────────────────────────────────
  let pfSections = '';
  let globalActions = 0, globalOblig = 0, globalCash = 0, globalOther = 0, globalTotal = 0;

  STATE.portfolios.forEach(pf => {
    const envs = STATE.envelopes.filter(e => e.portfolio_id === pf.id && e.actif !== false);
    if (!envs.length) return;

    let envRows = '';
    let pfActions = 0, pfOblig = 0, pfCash = 0, pfOther = 0, pfTotal = 0;

    envs.forEach(env => {
      const stats = envelopeStats(env.id);
      if (!stats.total) return;
      const alloc = envelopeAlloc(env);
      pfActions += alloc.actions; pfOblig += alloc.obligations;
      pfCash    += alloc.cash;    pfOther += alloc.other;
      pfTotal   += alloc.total;

      const pv    = stats.total - stats.invested;
      const pvPct = stats.invested > 0 ? (pv / stats.invested * 100).toFixed(2) : 0;

      // Détail des positions (hors LIQUIDITES et épargne pure non classifiée)
      const positions = STATE.positions.filter(p => p.envelope_id === env.id && p.identifiant !== 'LIQUIDITES');
      let posRows = '';
      positions.forEach(pos => {
        const isEp  = isPosEpargne(pos, env.type);
        const valAct = isEp
          ? (pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : Number(pos.prix_achat))
          : currentPrice(pos.identifiant, env.type) * Number(pos.quantite);
        const valInv = isEp ? Number(pos.prix_achat) : Number(pos.prix_achat) * Number(pos.quantite);
        const pvPos  = valAct - valInv;
        const pvPctP = valInv > 0 ? (pvPos / valInv * 100).toFixed(2) : 0;
        const nom    = pos.nom || STATE.prices.find(p => p.isin === pos.identifiant)?.nom || pos.identifiant;
        const typeLabel = pos.asset_type ? (ASSET_LABELS[pos.asset_type] || pos.asset_type) : (isEp ? 'Épargne' : '—');
        posRows += `<tr>
          <td><strong>${pos.identifiant}</strong>${nom && nom !== pos.identifiant ? ` <span class="muted">— ${nom}</span>` : ''}</td>
          <td>${typeLabel}</td>
          <td class="r">${_n(valInv)}</td>
          <td class="r">${_n(valAct)}</td>
          <td class="r ${_sgn(pvPos)}">${pvPos >= 0 ? '+' : ''}${_n(pvPos)} (${pvPos >= 0 ? '+' : ''}${pvPctP}%)</td>
        </tr>`;
      });

      const envCagr = _envelopeAnnualReturn(env);
      const envCagrStr = envCagr?.value != null ? ` · ${envCagr.value >= 0 ? '+' : ''}${envCagr.value}%/an${envCagr.estimated ? '*' : ''}` : '';
      const pvColor = pv >= 0 ? '#276749' : '#c53030';
      envRows += `
        <tr style="background:#f7fafc;font-weight:600">
          <td colspan="5">
            ${env.nom} <span class="muted tag" style="font-weight:400">${env.type}</span>${env.date_ouverture ? ` <span class="muted" style="font-weight:400;font-size:8pt">ouvert le ${new Date(env.date_ouverture).toLocaleDateString('fr-FR')}</span>` : ''}
            <div style="margin-top:3pt">${allocBar(alloc.actions, alloc.obligations, alloc.cash, alloc.other, alloc.total)}</div>
          </td>
        </tr>
        <tr style="background:#f7fafc">
          <td class="muted" style="padding-left:14pt">Investi</td>
          <td></td>
          <td class="r muted">${_n(stats.invested)}</td>
          <td class="r muted">${_n(stats.total)}</td>
          <td class="r" style="color:${pvColor}">${pv >= 0 ? '+' : ''}${_n(pv)} (${pv >= 0 ? '+' : ''}${pvPct}%${envCagrStr})</td>
        </tr>
        ${posRows}`;
    });

    if (!pfTotal) return;
    globalActions += pfActions; globalOblig += pfOblig;
    globalCash    += pfCash;    globalOther += pfOther;
    globalTotal   += pfTotal;

    const pfInvested = STATE.envelopes.filter(e => e.portfolio_id === pf.id && e.actif !== false).reduce((s, e) => s + envelopeStats(e.id).invested, 0);
    const pvPf    = pfTotal - pfInvested;
    const pvPctPf = pfInvested > 0 ? (pvPf / pfInvested * 100).toFixed(2) : '0.00';
    const pfEnvs  = STATE.envelopes.filter(e => e.portfolio_id === pf.id && e.actif !== false);
    const pfCagr  = estimateAnnualReturnForEnvelopes(pfEnvs);
    const pfCagrStr = pfCagr.value !== null ? `${pfCagr.value >= 0 ? '+' : ''}${pfCagr.value}%/an${pfCagr.estimated ? '*' : ''}` : '—';
    const pvPfColor = pvPf >= 0 ? '#276749' : '#c53030';

    pfSections += `
    <div class="section">
      <h2>${pf.nom}</h2>
      <div class="grid4" style="margin-bottom:8pt">
        <div class="card"><div class="lbl">Valeur totale</div><div class="val">${_n(pfTotal)}</div><div class="sub">${_n(pfInvested)} investi</div></div>
        <div class="card"><div class="lbl">Plus-value</div><div class="val" style="color:${pvPfColor}">${pvPf >= 0 ? '+' : ''}${_n(pvPf)}</div><div class="sub" style="color:${pvPfColor}">${pvPf >= 0 ? '+' : ''}${pvPctPf}% · ${pfCagrStr}</div></div>
        <div class="card"><div class="lbl">Actions</div><div class="val" style="color:#3182ce">${(pfActions/pfTotal*100).toFixed(1)}%</div><div class="sub">${_n(pfActions)}</div></div>
        <div class="card"><div class="lbl">Obligations / Cash</div><div class="val" style="color:#d69e2e">${(pfOblig/pfTotal*100).toFixed(1)}% / <span style="color:#38a169">${((pfCash+pfOther)/pfTotal*100).toFixed(1)}%</span></div><div class="sub">${_n(pfOblig)} / ${_n(pfCash+pfOther)}</div></div>
      </div>
      <div style="margin-bottom:10pt">${allocBar(pfActions, pfOblig, pfCash, pfOther, pfTotal)}</div>
      <table>
        <thead><tr>
          <th>Position / Enveloppe</th>
          <th>Type</th>
          <th class="r">Investi</th>
          <th class="r">Valeur actuelle</th>
          <th class="r">+/− €</th>
        </tr></thead>
        <tbody>${envRows}</tbody>
      </table>
    </div>`;
  });

  // ── Synthèse globale ─────────────────────────────────────────────────────
  const globalInvested = STATE.envelopes.filter(e => e.actif !== false).reduce((s, e) => s + envelopeStats(e.id).invested, 0);
  const globalPv       = globalTotal - globalInvested;
  const globalPvPct    = globalInvested > 0 ? (globalPv / globalInvested * 100).toFixed(2) : '0.00';
  const globalCagr     = estimateAnnualReturn();
  const globalCagrStr  = globalCagr.value !== null ? `${globalCagr.value >= 0 ? '+' : ''}${globalCagr.value}%/an${globalCagr.estimated ? '*' : ''}` : '—';
  const gPvColor       = globalPv >= 0 ? '#276749' : '#c53030';

  const globalSection = globalTotal ? `
    <div class="section">
      <h2>Synthèse globale</h2>
      <div class="grid4" style="margin-bottom:8pt">
        <div class="card"><div class="lbl">Total patrimoine financier</div><div class="val">${_n(globalTotal)}</div><div class="sub">${_n(globalInvested)} investi</div></div>
        <div class="card"><div class="lbl">Plus-value</div><div class="val" style="color:${gPvColor}">${globalPv >= 0 ? '+' : ''}${_n(globalPv)}</div><div class="sub" style="color:${gPvColor}">${globalPv >= 0 ? '+' : ''}${globalPvPct}% · ${globalCagrStr}</div></div>
        <div class="card"><div class="lbl">Actions</div><div class="val" style="color:#3182ce">${(globalActions/globalTotal*100).toFixed(1)}%</div><div class="sub">${_n(globalActions)}</div></div>
        <div class="card"><div class="lbl">Obligations / Cash</div><div class="val" style="color:#d69e2e">${(globalOblig/globalTotal*100).toFixed(1)}% / <span style="color:#38a169">${((globalCash+globalOther)/globalTotal*100).toFixed(1)}%</span></div><div class="sub">${_n(globalOblig)} / ${_n(globalCash+globalOther)}</div></div>
      </div>
      ${allocBar(globalActions, globalOblig, globalCash, globalOther, globalTotal)}
    </div>` : '';

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">
  <title>Rapport Financier — ${dateStr}</title>
  ${_pdfStyle()}
  </head><body>
    <div class="no-print"><button onclick="window.print()" style="padding:6pt 14pt;background:#1a365d;color:#fff;border:none;border-radius:4pt;cursor:pointer;font-size:10pt">🖨 Imprimer / Enregistrer PDF</button></div>
    ${_pdfHeader('Rapport Financier', `Répartition & allocation au ${dateStr}`, dateStr)}
    ${globalSection}
    ${pfSections}
    ${_pdfFooter(dateStr)}
  </body></html>`;

  _pdfOpen(html);
}

// ─── LOADER GLOBAL ───────────────────────────────────────────────────────────

function setGlobalLoader() {} // no-op
function forceRefresh() { render(); }

// ─── DASHBOARD// ─── DASHBOARD ───────────────────────────────────────────────────────────────

function patrimoineGlobalBloc(pfStats) {
  const now = new Date();

  // ── Patrimoine financier ──────────────────────────────────────────────────
  const pfBrut = pfStats.total;
  const pfNet  = Math.max(0, pfStats.total - pfStats.totalCharges);

  // ── Immobilier locatif ────────────────────────────────────────────────────
  let immoBrut = 0, immoDette = 0;
  STATE.biens_immo.forEach(b => {
    immoBrut  += Number(b.prix_achat || 0);
    immoDette += immoCapitalRestantDu(b, now);
  });
  const immoNet = Math.max(0, immoBrut - immoDette);

  // ── Résidences ────────────────────────────────────────────────────────────
  let residBrut = 0, residNet = 0, residDette = 0;
  (STATE.residences || []).forEach(r => {
    residBrut  += residValeurPart(r);
    residNet   += residPatrimoineNet(r, now);
    residDette += residCapitalRestantDu(r, now);
  });

  // ── Totaux ────────────────────────────────────────────────────────────────
  const totalBrut  = pfBrut  + immoBrut  + residBrut;
  const totalNet   = pfNet   + immoNet   + residNet;
  const totalDette = pfStats.totalCharges + immoDette + residDette;

  const hasImmo   = STATE.biens_immo.length > 0;
  const hasResid  = (STATE.residences || []).length > 0;
  const multiComp = hasImmo || hasResid;

  const cc   = v => v >= 0 ? 'text-emerald-400' : 'text-red-400';
  const pct  = (net, brut) => brut > 0 ? (net / brut * 100).toFixed(1) + '%' : '—';
  const row  = (icon, label, brut, net, href) => `
    <tr class="border-b border-slate-700/40 hover:bg-slate-700/20 transition cursor-pointer" onclick="navigate('${href}')">
      <td class="py-3 px-3 text-sm">
        <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-slate-300">
          ${icon} <span>${label}</span>
        </span>
      </td>
      <td class="py-3 px-2 text-right text-slate-300 text-xs sm:text-sm">${fmt(Math.round(brut))}</td>
      <td class="py-3 px-2 text-right font-semibold text-xs sm:text-sm ${cc(net)}">${fmt(Math.round(net))}</td>
      <td class="py-3 px-2 text-right text-slate-500 text-xs hidden sm:table-cell">${pct(net, brut)}</td>
    </tr>`;

  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-semibold text-white">🌍 Patrimoine global</h2>
      </div>

      <!-- Cartes résumé -->
      <div class="grid grid-cols-2 ${multiComp ? 'sm:grid-cols-4' : 'sm:grid-cols-2'} gap-3 mb-5">
        <div class="bg-slate-700/40 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Valeur brute totale</p>
          <p class="text-white font-bold text-xl">${fmt(Math.round(totalBrut))}</p>
          <p class="text-slate-600 text-xs mt-0.5">Tous actifs confondus</p>
        </div>
        <div class="bg-slate-700/40 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Valeur nette totale</p>
          <p class="text-emerald-400 font-bold text-xl">${fmt(Math.round(totalNet))}</p>
          <p class="text-slate-600 text-xs mt-0.5">Après dettes · ${pct(totalNet, totalBrut)}</p>
        </div>
        ${multiComp ? `
        <div class="bg-slate-700/40 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Dette totale</p>
          <p class="${totalDette > 0 ? 'text-amber-400' : 'text-slate-400'} font-bold text-xl">${fmt(Math.round(totalDette))}</p>
          <p class="text-slate-600 text-xs mt-0.5">Crédits + charges</p>
        </div>
        <div class="bg-slate-700/40 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Ratio net / brut</p>
          <p class="text-blue-400 font-bold text-xl">${pct(totalNet, totalBrut)}</p>
          <p class="text-slate-600 text-xs mt-0.5">${totalBrut > 0 ? fmt(Math.round(totalDette)) + ' de dettes' : '—'}</p>
        </div>` : ''}
      </div>

      <!-- Tableau de répartition (affiché seulement si plusieurs composantes) -->
      ${multiComp ? `
      <div class="bg-slate-900 rounded-lg overflow-hidden">
        <table class="w-full text-sm">
          <thead class="bg-slate-800 text-slate-500 text-xs">
            <tr>
              <th class="py-2.5 px-3 text-left font-medium">Composante</th>
              <th class="py-2.5 px-2 text-right font-medium">Valeur brute</th>
              <th class="py-2.5 px-2 text-right font-medium">Valeur nette</th>
              <th class="py-2.5 px-2 text-right font-medium hidden sm:table-cell">% du brut</th>
            </tr>
          </thead>
          <tbody>
            ${row('📊', 'Patrimoine financier', pfBrut, pfNet, '#dashboard')}
            ${hasImmo  ? row('🏠', 'Immobilier locatif', immoBrut, immoNet, '#immo') : ''}
            ${hasResid ? row('🏡', 'Résidences', residBrut, residNet, '#residences') : ''}
          </tbody>
          <tfoot class="border-t-2 border-slate-600">
            <tr class="bg-slate-800/60">
              <td class="py-3 px-3 text-white font-bold text-sm">Total</td>
              <td class="py-3 px-2 text-right text-white font-bold text-xs sm:text-sm">${fmt(Math.round(totalBrut))}</td>
              <td class="py-3 px-2 text-right text-emerald-400 font-bold text-sm sm:text-base">${fmt(Math.round(totalNet))}</td>
              <td class="py-3 px-2 text-right text-blue-400 font-semibold text-xs hidden sm:table-cell">${pct(totalNet, totalBrut)}</td>
            </tr>
          </tfoot>
        </table>
      </div>` : ''}
    </div>`;
}

function _dashBlock(id, stats) {
  const { total, invested, alloc, totalCharges } = stats;
  switch (id) {
    case 'stats': return `
      <div class="flex items-center justify-between mb-1 gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white cursor-pointer hover:text-blue-300 transition truncate"
            onclick="navigate('#investissements')">📊 Patrimoine financier</h2>
        <div class="flex gap-1.5 flex-shrink-0">
          <a href="#hist-global" onclick="navigate('#hist-global');return false;"
            class="btn-secondary text-xs px-2 py-1 whitespace-nowrap">
            <span class="hidden sm:inline">📈 </span>Historique
          </a>
          <a href="#investissements" onclick="navigate('#investissements');return false;"
            class="btn-secondary text-xs px-2 py-1 whitespace-nowrap">
            <span class="hidden sm:inline">Détail </span>→
          </a>
        </div>
      </div>
      ${statCards(total, invested, totalCharges, estimateAnnualReturn(), '#investissements')}
      ${allocBar(alloc, 'Allocation globale', 'md', null, total)}
      ${historySparkline(globalHistory(), '#hist-global')}`;
    case 'patrimoine_global': return patrimoineGlobalBloc(stats);
    case 'immo': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white cursor-pointer hover:text-blue-300 transition truncate"
            onclick="navigate('#immo')">🏠 Immobilier locatif</h2>
        <a href="#immo" onclick="navigate('#immo');return false;" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">Détail →</a>
      </div>
      ${immoDashboardCard()}`;
    case 'residences': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white cursor-pointer hover:text-violet-300 transition truncate"
            onclick="navigate('#residences')">🏡 Résidences</h2>
        <a href="#residences" onclick="navigate('#residences');return false;" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">Détail →</a>
      </div>
      ${residDashboardCard()}`;
    case 'eoy': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white truncate">📅 Projection fin d'année</h2>
      </div>
      <div id="eoy-card-wrapper">${eoyCard()}</div>`;
    case 'projections': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white truncate">🎯 Simulations</h2>
        <button onclick="openProjModal()" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">+ Simulation</button>
      </div>
      <div id="proj-section">${projBlock()}</div>`;
    case 'milestones': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white truncate">🏆 Jalons</h2>
        <button onclick="openMilestoneModal()" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">+ Jalon</button>
      </div>
      <div id="milestone-section">${milestoneGauge()}</div>`;
    case 'fire': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white cursor-pointer hover:text-orange-300 transition truncate"
            onclick="navigate('#fire')">🔥 Simulation FIRE</h2>
        <a href="#fire" onclick="navigate('#fire');return false;" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">Configurer →</a>
      </div>
      ${fireDashboardCards()}`;
    case 'expenses': return `
      <div class="flex items-center justify-between gap-2 min-w-0">
        <h2 class="text-base sm:text-lg font-semibold text-white cursor-pointer hover:text-emerald-300 transition truncate"
            onclick="navigate('#expenses')">💰 Dépenses</h2>
        <a href="#expenses" onclick="navigate('#expenses');return false;" class="btn-secondary text-xs px-2 py-1 flex-shrink-0">Détail →</a>
      </div>
      ${expenseDashboardCard()}`;
    default: return '';
  }
}

function renderDashboard(app) {
  const stats = globalStats();
  const order  = loadDashOrder();
  const hidden = loadDashHidden();
  const visible = order.filter(id => !hidden.includes(id));

  app.innerHTML = `
    ${navbar({ dashReorder: true })}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      ${visible.map(id => _dashBlock(id, stats)).join('')}
    </div>
    ${modalPortfolio()}
    ${modalEoy()}
    ${modalProjection()}
    ${modalMilestone()}`;
}

function portfolioCard(p) {
  const envs    = STATE.envelopes.filter(e => e.portfolio_id === p.id);
  const { total, invested, alloc, totalCharges } = portfolioStats(p.id);
  const pv      = total - invested;
  const pvPct   = invested > 0 ? ((pv / invested) * 100).toFixed(1) : 0;
  const cagr    = estimateAnnualReturnForEnvelopes(envs.filter(e => e.actif !== false));
  const cagrStr = cagr.value !== null ? `${cagr.value >= 0 ? '+' : ''}${cagr.value}%/an${cagr.estimated ? '*' : ''}` : null;
  const pvColor = pv >= 0 ? 'text-emerald-400' : 'text-red-400';

  return `
    <div class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer" onclick="navigate('#portfolio/${p.id}')">
      <div class="flex items-start justify-between mb-3">
        <div>
          <h3 class="text-white font-semibold">${esc(p.nom)}</h3>
          <p class="text-slate-400 text-xs">${envs.length} enveloppe${envs.length > 1 ? 's' : ''}</p>
        </div>
        <div class="text-right">
          <p class="${pvColor} text-sm font-medium">${pv >= 0 ? '+' : ''}${fmt(pv)} (${pvPct}%)</p>
          ${cagrStr ? `<p class="${pvColor} text-xs opacity-70">${cagrStr}</p>` : ''}
        </div>
      </div>
      <p class="text-white text-xl font-bold mb-1">${fmt(totalCharges > 0 ? total - totalCharges : total)}</p>
      <p class="text-slate-500 text-xs h-4 mb-2">${totalCharges > 0 ? `Brut : ${fmt(total)} · Charges : −${fmt(totalCharges)}` : ''}</p>
      ${allocBar(alloc, null, 'sm')}
    </div>`;
}

// ─── PORTFOLIO DETAIL ─────────────────────────────────────────────────────────

function portfolioDiversificationBloc(portfolioId) {
  // Positions bourse de ce portfolio uniquement
  const bourseEnvIds = STATE.envelopes
    .filter(e => e.portfolio_id === portfolioId && e.type === 'bourse')
    .map(e => e.id);
  if (!bourseEnvIds.length) return '';

  const byCat = {};
  bourseEnvIds.forEach(envId => {
    const env = STATE.envelopes.find(e => e.id === envId);
    STATE.positions.filter(p => p.envelope_id === envId).forEach(pos => {
      if (isPosEpargne(pos, 'bourse') || pos.identifiant === 'LIQUIDITES') return;
      const val = Math.round(currentPrice(pos.identifiant, 'bourse') * Number(pos.quantite || 0));
      if (val <= 0) return;
      const cat = inferEtfCategory(pos, 'bourse');
      byCat[cat] = (byCat[cat] || 0) + val;
    });
  });

  const entries = INVEST_CATEGORIES
    .filter(c => byCat[c.key] > 0)
    .map(c => ({ ...c, val: byCat[c.key] }))
    .sort((a, b) => b.val - a.val);

  if (!entries.length) return '';

  const total = entries.reduce((s, e) => s + e.val, 0);
  const chart = svgHorizBars(entries, 'ETF Bourse');

  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-1">Analyse Bourse — Diversification ETF</h2>
      <p class="text-slate-500 text-xs mb-4">${fmt(Math.round(total))} · Positions bourse de ce portfolio</p>
      ${chart}
    </div>`;
}

function renderPortfolio(app, portfolioId) {
  const p = STATE.portfolios.find(x => x.id === portfolioId);
  if (!p) { navigate('#dashboard'); return; }

  const { total, invested, alloc, totalCharges } = portfolioStats(portfolioId);
  const pv    = total - invested;
  const rebal = rebalancingSuggestions(portfolioId);
  const envs  = STATE.envelopes.filter(e => e.portfolio_id === portfolioId);

  app.innerHTML = `
    ${navbar(`<a href="#investissements" onclick="navigate('#investissements');return false;" class="text-slate-400 hover:text-white text-sm">← Retour</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <h1 class="text-lg sm:text-2xl font-bold text-white truncate">${esc(p.nom)}</h1>
          <div class="flex gap-1.5 flex-shrink-0">
            <button onclick='openEditPortfolio(${JSON.stringify(p)})' class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Modifier">
              <span class="sm:hidden">✏</span><span class="hidden sm:inline">✏ Modifier</span>
            </button>
            <a href="#hist-pf/${p.id}" onclick="navigate('#hist-pf/${p.id}');return false;" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Historique">
              <span class="sm:hidden">📈</span><span class="hidden sm:inline">📈 Historique</span>
            </a>
            <button onclick="openModal('envelope','${portfolioId}')" class="btn-primary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2">
              +<span class="hidden sm:inline"> Enveloppe</span>
            </button>
            <button onclick="confirmDelete('portfolio','${p.id}')" class="btn-danger text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Supprimer">
              <span class="sm:hidden">✕</span><span class="hidden sm:inline">Supprimer</span>
            </button>
          </div>
        </div>
        <p class="text-slate-400 text-xs sm:text-sm">Cible : ${p.cible_actions}% actions · ${p.cible_obligations}% obligations · ${p.cible_cash}% cash</p>
      </div>
      ${statCards(total, invested, totalCharges, estimateAnnualReturnForEnvelopes(envs.filter(e => e.actif !== false)))}
      ${historySparkline(portfolioHistory(portfolioId), '#hist-pf/' + portfolioId)}
      ${allocBar(alloc, 'Allocation réelle', 'lg', { actions: p.cible_actions, obligations: p.cible_obligations, cash: p.cible_cash }, total)}
      ${rebal.length ? rebalancingCard(rebal) : ''}
      <h2 class="text-lg font-semibold text-white">Enveloppes</h2>
      ${envelopeTypeAllocBar(STATE.envelopes.filter(e => e.portfolio_id === portfolioId))}
      ${envelopesSection(portfolioId)}
      ${portfolioDiversificationBloc(portfolioId)}
      ${chargesSection(portfolioId)}
    </div>
    ${modalEnvelope()}
    ${modalEditPortfolio()}
    ${modalCharge()}
    ${modalEditCharge()}`;
}

function envelopeCard(e) {
  const isActive = e.actif !== false;
  const { total, invested } = envelopeStats(e.id);
  const pv    = total - invested;
  const pvPct = invested > 0 ? ((pv / invested) * 100).toFixed(1) : 0;
  const badge = { bourse: 'bg-blue-500/20 text-blue-300', crypto: 'bg-purple-500/20 text-purple-300', épargne: 'bg-emerald-500/20 text-emerald-300' };
  const cagr    = !e.exclure_rendement ? _envelopeAnnualReturn(e) : null;
  const cagrStr = cagr?.value != null ? `${cagr.value >= 0 ? '+' : ''}${cagr.value}%/an${cagr.estimated ? '*' : ''}` : null;
  const pvColor = pv >= 0 ? 'text-emerald-400' : 'text-red-400';

  return `
    <div class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition ${isActive ? '' : 'opacity-50'}">
      <div class="flex items-start justify-between mb-2">
        <div class="cursor-pointer flex-1 min-w-0" onclick="navigate('#envelope/${e.id}')">
          <h3 class="text-white font-semibold">${esc(e.nom)}</h3>
          <span class="text-xs px-2 py-0.5 rounded-full ${badge[e.type] || 'bg-slate-600 text-slate-300'}">${e.type}</span>
        </div>
        <div class="flex flex-col items-end gap-1.5 flex-shrink-0 ml-2">
          <div class="text-right">
            <p class="${pvColor} text-sm">${pv >= 0 ? '+' : ''}${fmt(pv)} (${pvPct}%)</p>
            ${cagrStr ? `<p class="${pvColor} text-xs opacity-70">${cagrStr}</p>` : ''}
          </div>
          <div class="flex items-center gap-1.5 mt-1">
            ${e.exclure_rendement ? `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-500" title="Exclue du calcul de rendement">exclu rend.</span>` : ''}
            <button onclick="event.stopPropagation();toggleEnvelope('${e.id}')" class="text-xs transition px-1.5 py-0.5 rounded ${isActive ? 'bg-emerald-500/20 text-emerald-400 hover:bg-red-500/20 hover:text-red-400' : 'bg-slate-600 text-slate-400 hover:bg-emerald-500/20 hover:text-emerald-400'}" title="${isActive ? 'Désactiver' : 'Activer'}">${isActive ? 'Actif' : 'Inactif'}</button>
          </div>
        </div>
      </div>
      <p class="text-white text-xl font-bold mt-3 cursor-pointer" onclick="navigate('#envelope/${e.id}')">${fmt(total)}</p>
    </div>`;
}

// ─── ENVELOPE DETAIL ──────────────────────────────────────────────────────────

function renderEnvelope(app, envelopeId) {
  const e  = STATE.envelopes.find(x => x.id === envelopeId);
  if (!e) { navigate('#dashboard'); return; }
  const portfolio = STATE.portfolios.find(p => p.id === e.portfolio_id);
  const positions = STATE.positions.filter(p => p.envelope_id === envelopeId);
  const { total, invested } = envelopeStats(envelopeId);

  app.innerHTML = `
    ${navbar(`<a href="#portfolio/${e.portfolio_id}" class="text-slate-400 hover:text-white text-sm">← ${esc(portfolio?.nom || 'Retour')}</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <h1 class="text-lg sm:text-2xl font-bold text-white truncate">${esc(e.nom)}</h1>
          <div class="flex gap-1.5 flex-shrink-0">
            <button onclick='openEditEnvelope(${JSON.stringify(e)})' class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Renommer">
              <span class="sm:hidden">✏</span><span class="hidden sm:inline">✏ Renommer</span>
            </button>
            <a href="#hist-env/${e.id}" onclick="navigate('#hist-env/${e.id}');return false;" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Historique">
              <span class="sm:hidden">📈</span><span class="hidden sm:inline">📈 Historique</span>
            </a>
            <button onclick="openModal('position','${envelopeId}','${e.type}')" class="btn-primary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2">
              +<span class="hidden sm:inline"> Position</span>
            </button>
            <button onclick="confirmDelete('envelope','${e.id}')" class="btn-danger text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Supprimer">
              <span class="sm:hidden">✕</span><span class="hidden sm:inline">Supprimer</span>
            </button>
          </div>
        </div>
        <p class="text-slate-400 text-xs sm:text-sm capitalize">${e.type}</p>
      </div>
      ${statCards(total, invested, 0, computeAnnualReturn(envelopeHistory(envelopeId), e.date_ouverture || null))}
      ${historySparkline(envelopeHistory(envelopeId), '#hist-env/' + envelopeId)}
      <h2 class="text-lg font-semibold text-white">Positions</h2>
      ${positionsTable(positions, e.type)}
    </div>
    ${modalPosition(envelopeId, e.type)}
    ${modalEditPosition(e.type)}
    ${modalEditEnvelope()}`;
}

function positionsTable(positions, type) {
  if (!positions.length) return empty('Aucune position — ajoutes-en une.');
  const isEpargne = type === 'épargne';
  const isBourse  = type === 'bourse';

  // Tri selon _posSort
  const typeOrder = { action: 0, bond: 1, immobilier: 2, matieres_premieres: 3, diversifie: 4 };
  const dir = _posSort.dir === 'asc' ? 1 : -1;

  const sorted = [...positions].sort((a, b) => {
    const col = _posSort.col;
    if (col === 'type' && isBourse) {
      const tA = a.asset_type || 'z';
      const tB = b.asset_type || 'z';
      return dir * ((typeOrder[tA] ?? 9) - (typeOrder[tB] ?? 9));
    }
    if (col === 'identifiant' || (col === 'type' && !isBourse)) {
      return dir * String(a.identifiant).toLowerCase().localeCompare(String(b.identifiant).toLowerCase());
    }
    if (col === 'valeur') {
      const epA = isPosEpargne(a, type); const epB = isPosEpargne(b, type);
      const vA = epA ? (a.valeur_actuelle != null ? Number(a.valeur_actuelle) : Number(a.prix_achat)) : currentPrice(a.identifiant, type) * Number(a.quantite);
      const vB = epB ? (b.valeur_actuelle != null ? Number(b.valeur_actuelle) : Number(b.prix_achat)) : currentPrice(b.identifiant, type) * Number(b.quantite);
      return dir * (vA - vB);
    }
    if (col === 'pv') {
      const epA = isPosEpargne(a, type); const epB = isPosEpargne(b, type);
      const vaA = epA ? (a.valeur_actuelle != null ? Number(a.valeur_actuelle) : Number(a.prix_achat)) : currentPrice(a.identifiant, type) * Number(a.quantite);
      const vaB = epB ? (b.valeur_actuelle != null ? Number(b.valeur_actuelle) : Number(b.prix_achat)) : currentPrice(b.identifiant, type) * Number(b.quantite);
      const paA = epA ? Number(a.prix_achat) : Number(a.prix_achat) * Number(a.quantite);
      const paB = epB ? Number(b.prix_achat) : Number(b.prix_achat) * Number(b.quantite);
      return dir * ((vaA - paA) - (vaB - paB));
    }
    return 0;
  });

  // Helper header cliquable
  const th = (col, label) => {
    const active = _posSort.col === col;
    const icon = active ? (_posSort.dir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="py-3 px-4 cursor-pointer select-none hover:text-slate-200 transition whitespace-nowrap" onclick="sortPositions('${col}')">${label}${icon}</th>`;
  };

    const rowData = sorted.map(pos => {
    const isEpPos    = isPosEpargne(pos, type);
    const prix       = isEpPos ? 1 : currentPrice(pos.identifiant, type);
    const pa         = Number(pos.prix_achat) || 0;
    const va         = pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : pa;
    const valAchat   = isEpPos ? pa : pa * Number(pos.quantite);
    const valActuel  = isEpPos ? va : prix * Number(pos.quantite);
    const pv         = valActuel - valAchat;
    const pvPct      = valAchat > 0 ? ((pv / valAchat) * 100).toFixed(1) : 0;
    const etfNom     = type === 'bourse' && !isEpPos
      ? pos.nom || STATE.prices.find(p => p.isin === pos.identifiant)?.nom || ''
      : type === 'crypto'
        ? pos.symbole || STATE.crypto_prices.find(p => p.id === pos.identifiant)?.nom || pos.identifiant
        : '';
    const isCash     = pos.identifiant === 'LIQUIDITES';
    const assetType  = type === 'bourse' && !isCash && !isEpPos ? (pos.asset_type || '') : '';
    const assetBadgeMap = {
      action:           `<span class="text-xs px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300">actions</span>`,
      bond:             `<span class="text-xs px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">obligations</span>`,
      immobilier:       `<span class="text-xs px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300">immo</span>`,
      matieres_premieres:`<span class="text-xs px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-300">mat. premières</span>`,
      diversifie:       `<span class="text-xs px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300">diversifié</span>`,
    };
    const typeBadge  = isCash
      ? `<span class="text-xs px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">cash</span>`
      : isEpPos && type === 'bourse'
        ? (assetBadgeMap[pos.asset_type] || `<span class="text-xs px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300">épargne</span>`)
        : (assetBadgeMap[assetType] || '');
    const label = isCash ? '💶 Liquidités' : (isEpPos ? (pos.identifiant || '—') : (etfNom || pos.identifiant));

    const pvColor = pv >= 0 ? 'text-emerald-400' : 'text-red-400';
    const pvStr   = `${pv >= 0 ? '+' : ''}${fmt(pv)} (${pvPct}%)`;
    const paFmt   = Number(pa).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 });
    const qtyStr  = isEpPos
      ? (Number(pos.quantite) > 0 ? `${Number(pos.quantite).toFixed(2)}%` : '—')
      : `${pos.quantite} × ${paFmt}`;

    const etfCat = type === 'bourse' && !isCash && !isEpPos ? inferEtfCategory(pos, type) : null;
    return { pos, label, typeBadge, qtyStr, pvColor, pvStr, valActuel, pv, isEpPos, etfCat };
  });

  // Récap allocation pour les enveloppes bourse
  const allocRecap = (() => {
    if (type !== 'bourse') return '';
    let actions = 0, bonds = 0;
    sorted.forEach(pos => {
      if (pos.identifiant === 'LIQUIDITES') return;
      const isEp = isPosEpargne(pos, type);
      const val  = isEp
        ? (pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : Number(pos.prix_achat))
        : currentPrice(pos.identifiant, type) * Number(pos.quantite);
      if (pos.asset_type === 'action')    actions += val;
      else if (pos.asset_type === 'bond') bonds   += val;
    });
    const total = actions + bonds;
    if (!total) return '';
    const pctA = (actions / total * 100).toFixed(1);
    const pctB = (bonds   / total * 100).toFixed(1);
    return `
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-2">Répartition de l'enveloppe</p>
        <div class="flex rounded-full overflow-hidden h-2 gap-0.5">
          <div class="bg-blue-500" style="width:${pctA}%"></div>
          <div class="bg-amber-500" style="width:${pctB}%"></div>
        </div>
        <div class="flex gap-4 text-xs text-slate-400 mt-2">
          <span><span class="inline-block w-2 h-2 rounded-full bg-blue-500 mr-1"></span>Actions ${pctA}% — ${fmt(actions)}</span>
          <span><span class="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1"></span>Bonds ${pctB}% — ${fmt(bonds)}</span>
        </div>
      </div>`;
  })();

  const catBadgeMap = {
    'Monde':             `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">🌍 Monde</span>`,
    'USA':               `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">🇺🇸 USA</span>`,
    'Europe':            `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">🇪🇺 Europe</span>`,
    'Pays émergents':    `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">🌏 Émergents</span>`,
    'Obligataire':       `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">📉 Oblig.</span>`,
    'Monétaire & Divers':`<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">💰 Monét.</span>`,
    'Crypto':            `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">₿ Crypto</span>`,
    'Liquidités':        `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">💶 Cash</span>`,
  };

  const mobileCards = rowData.map(({ pos, label, typeBadge, qtyStr, pvColor, pvStr, valActuel, etfCat }) => `
    <div class="border-t border-slate-700 px-4 py-3">
      <div class="flex items-start justify-between gap-2 mb-1.5">
        <div class="min-w-0">
          <p class="text-white font-medium text-sm truncate">${esc(label)}</p>
          <p class="text-slate-500 text-xs">${esc(pos.identifiant)}</p>
        </div>
        <div class="flex gap-2 flex-shrink-0">
          <button onclick='openEditPosition(${JSON.stringify(pos)})' class="text-slate-400 hover:text-blue-400 text-xs transition" title="Modifier">✏</button>
          <button onclick="confirmDelete('position','${pos.id}')" class="text-slate-500 hover:text-red-400 text-xs transition" title="Supprimer">✕</button>
        </div>
      </div>
      <div class="flex items-center gap-2 flex-wrap mt-1">
        ${typeBadge}
        ${etfCat ? (catBadgeMap[etfCat] || `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">${esc(etfCat)}</span>`) : ''}
        <span class="text-slate-400 text-xs">${qtyStr}</span>
        <span class="text-white text-sm font-semibold">${fmt(valActuel)}</span>
        <span class="${pvColor} text-xs font-medium">${pvStr}</span>
      </div>
    </div>`).join('');

  const desktopRows = rowData.map(({ pos, label, typeBadge, qtyStr, pvColor, pvStr, valActuel, etfCat }) => `
    <tr class="border-t border-slate-700 hover:bg-slate-750">
      <td class="py-3 px-4">
        <p class="text-white font-medium">${esc(label)}</p>
        <p class="text-slate-500 text-xs">${esc(pos.identifiant)}</p>
      </td>
      ${type === 'bourse' ? `<td class="py-3 px-4">${typeBadge}</td>` : ''}
      ${type === 'bourse' ? `<td class="py-3 px-4">${etfCat ? (catBadgeMap[etfCat] || `<span class="text-xs px-1.5 py-0.5 rounded bg-slate-600/60 text-slate-300">${esc(etfCat)}</span>`) : '<span class="text-slate-600 text-xs">—</span>'}</td>` : ''}
      <td class="py-3 px-4 text-slate-300">${qtyStr}</td>
      <td class="py-3 px-4 text-white">${fmt(valActuel)}</td>
      <td class="py-3 px-4 ${pvColor}">${pvStr}</td>
      <td class="py-3 px-4 flex gap-3">
        <button onclick='openEditPosition(${JSON.stringify(pos)})' class="text-slate-400 hover:text-blue-400 text-xs transition" title="Modifier">✏</button>
        <button onclick="confirmDelete('position','${pos.id}')" class="text-slate-500 hover:text-red-400 text-xs transition" title="Supprimer">✕</button>
      </td>
    </tr>`).join('');

  return `${allocRecap}
    <div class="bg-slate-800 rounded-xl overflow-hidden">
      <!-- Vue cartes mobile -->
      <div class="sm:hidden">${mobileCards}</div>
      <!-- Vue tableau desktop -->
      <table class="hidden sm:table w-full text-sm">
        <thead>
          <tr class="text-slate-400 text-left">
            ${th('identifiant', isEpargne ? 'Compte' : 'Identifiant')}
            ${isBourse ? th('type', 'Type') : ''}
            ${isBourse ? th('categorie', 'Catégorie') : ''}
            <th class="py-3 px-4">${isEpargne ? 'Taux' : 'Quantité × Prix achat'}</th>
            ${th('valeur', 'Valeur actuelle')}
            ${th('pv', 'Plus-value')}
            <th class="py-3 px-4"></th>
          </tr>
        </thead>
        <tbody>${desktopRows}</tbody>
      </table>
    </div>`;
}

// ─── MODALES ─────────────────────────────────────────────────────────────────

function modalPortfolio() {
  return `
    <div id="modal-portfolio" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Nouveau portfolio</h2>
        <form id="form-portfolio" class="space-y-3">
          <input name="nom" placeholder="Nom du portfolio" required class="input" />
          <div class="grid grid-cols-3 gap-2">
            <div><label class="label">Actions %</label><input name="cible_actions" type="number" min="0" max="100" value="70" required class="input" /></div>
            <div><label class="label">Obligations %</label><input name="cible_obligations" type="number" min="0" max="100" value="20" required class="input" /></div>
            <div><label class="label">Cash %</label><input name="cible_cash" type="number" min="0" max="100" value="10" required class="input" /></div>
          </div>
          <p id="err-portfolio" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Créer</button>
            <button type="button" onclick="closeModal('portfolio')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalEnvelope() {
  return `
    <div id="modal-envelope" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Nouvelle enveloppe</h2>
        <form id="form-envelope" class="space-y-3">
          <input name="nom" placeholder="Nom (ex: PEA Boursorama)" required class="input" />
          <select name="type" required class="input">
            <option value="bourse">Bourse</option>
            <option value="crypto">Crypto</option>
            <option value="épargne">Épargne</option>
          </select>
          <div>
            <label class="label">Date d'ouverture <span class="text-slate-500">optionnel</span></label>
            <input name="date_ouverture" type="date" class="input" />
          </div>
          <p id="err-envelope" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Créer</button>
            <button type="button" onclick="closeModal('envelope')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalPosition(envelopeId, type) {
  const isEpargne = type === 'épargne';
  const isCrypto  = type === 'crypto';

  return `
    <div id="modal-position" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Nouvelle position</h2>
        <!-- Champ caché pour tracker le mode actif (etf|epargne|cash|epargne-env) -->
        <input type="hidden" id="pos-current-mode" value="${isEpargne ? 'epargne-env' : 'etf'}" />
        <form id="form-position" class="space-y-3" novalidate>
          ${!isEpargne && !isCrypto ? `
          <!-- Toggle bourse / épargne / liquidités -->
          <div class="flex gap-1 p-1 bg-slate-700/50 rounded-lg">
            <button type="button" id="pos-mode-etf" onclick="setPosMode('etf')"
              class="flex-1 py-1.5 rounded text-xs font-medium transition bg-slate-600 text-white">📊 ETF / Action</button>
            <button type="button" id="pos-mode-epargne" onclick="setPosMode('epargne')"
              class="flex-1 py-1.5 rounded text-xs font-medium transition text-slate-400 hover:text-white">🏦 Épargne</button>
            <button type="button" id="pos-mode-cash" onclick="setPosMode('cash')"
              class="flex-1 py-1.5 rounded text-xs font-medium transition text-slate-400 hover:text-white">💶 Liquidités</button>
          </div>` : ''}

          <!-- Mode ETF/Action (bourse standard) -->
          <div id="pos-fields-etf" class="${isEpargne || isCrypto ? 'hidden' : ''}">
            ${isCrypto ? '' : `
            <label class="label">ISIN</label>
            <input id="pos-isin" placeholder="LU0274208692" class="input" />
            <div class="grid grid-cols-2 gap-2 mt-3">
              <div><label class="label">Prix d'achat (€)</label><input id="pos-pa" type="number" step="0.01" min="0" class="input" /></div>
              <div><label class="label">Quantité</label><input id="pos-qty" type="number" step="0.000001" min="0" class="input" /></div>
            </div>
            <div class="mt-3">
              <label class="label">Type d'actif <span class="text-slate-500">optionnel</span></label>
              <select id="pos-asset-type" class="input">
                <option value="">— Non défini</option>
                <option value="action">📈 Actions</option>
                <option value="bond">📉 Obligations</option>
                <option value="immobilier">🏠 Immobilier (SCPI/REIT)</option>
                <option value="matieres_premieres">🪙 Matières premières</option>
                <option value="diversifie">🌍 Diversifié / Multi-actifs</option>
              </select>
            </div>
            <div>
              <label class="label">Catégorie diversification <span class="text-slate-500">optionnel</span></label>
              <select id="pos-categorie" class="input">
                <option value="">— Auto (par nom)</option>
                <option value="Monde">🌍 Monde</option>
                <option value="USA">🇺🇸 USA</option>
                <option value="Europe">🇪🇺 Europe</option>
                <option value="Pays émergents">🌏 Pays émergents</option>
                <option value="Obligataire">📉 Obligataire</option>
                <option value="Monétaire & Divers">💰 Monétaire & Divers</option>
              </select>
            </div>`}
          </div>

          <!-- Mode crypto -->
          ${isCrypto ? `
          <div class="grid grid-cols-2 gap-2">
            <div><label class="label">Symbole</label><input id="pos-symbole" placeholder="BTC, ETH…" class="input" style="text-transform:uppercase" /></div>
            <div><label class="label">ID CoinGecko</label><input id="pos-cg-id" placeholder="bitcoin, ethereum…" class="input" /></div>
          </div>
          <p class="text-slate-500 text-xs">ID = URL coingecko.com/en/coins/<span class="text-slate-300">bitcoin</span></p>
          <div class="grid grid-cols-2 gap-2 mt-3">
            <div><label class="label">Prix d'achat (€)</label><input id="pos-pa" type="number" step="0.01" min="0" class="input" /></div>
            <div><label class="label">Quantité</label><input id="pos-qty" type="number" step="0.000001" min="0" class="input" /></div>
          </div>` : ''}

          <!-- Mode Épargne (enveloppe épargne OU fonds euros dans bourse) -->
          <div id="pos-fields-epargne" class="${isEpargne ? '' : 'hidden'} space-y-3">
            ${isEpargne ? '' : `<div class="bg-teal-500/10 border border-teal-500/20 rounded-lg p-3 text-teal-300 text-xs">
              🏦 Position épargne dans votre AV/PER — fonds euros, garantie en capital…
            </div>`}
            <div>
              <label class="label">${isEpargne ? 'Nom du compte' : 'Nom du produit'}</label>
              <input id="pos-ep-nom" placeholder="${isEpargne ? 'Livret A BNP' : 'Fonds euros Generali'}" class="input" />
            </div>
            <div class="grid grid-cols-2 gap-2">
              <div><label class="label">Montant investi (€)</label><input id="pos-ep-investi" type="number" step="0.01" min="0" class="input" placeholder="Capital versé" /></div>
              <div><label class="label">Valeur actuelle (€)</label><input id="pos-ep-actuel" type="number" step="0.01" min="0" class="input" placeholder="= investi si vide" /></div>
            </div>
            <div><label class="label">Taux annuel (%) <span class="text-slate-500">optionnel</span></label><input id="pos-ep-taux" type="number" step="0.01" min="0" class="input" placeholder="ex : 2.5" /></div>
            <div>
              <label class="label">Type d'actif <span class="text-slate-500">optionnel</span></label>
              <select id="pos-ep-asset-type" class="input">
                <option value="">— Non défini</option>
                <option value="bond">📉 Obligations / Fonds euro</option>
                <option value="action">📈 Actions</option>
                <option value="immobilier">🏠 Immobilier (SCPI/REIT)</option>
                <option value="matieres_premieres">🪙 Matières premières</option>
                <option value="diversifie">🌍 Diversifié / Multi-actifs</option>
              </select>
            </div>
          </div>

          <!-- Mode Liquidités -->
          <div id="pos-fields-cash" class="hidden space-y-3">
            <div class="bg-slate-700/30 rounded-lg p-3 text-slate-400 text-xs">
              💶 Le montant saisi sera compté comme <span class="text-white font-medium">poche cash</span>.
            </div>
            <div><label class="label">Montant de liquidités (€)</label>
              <input id="pos-cash-montant" type="number" step="0.01" min="0" placeholder="ex : 1500" class="input" /></div>
          </div>

          <p id="err-position" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Ajouter</button>
            <button type="button" onclick="closeModal('position')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalCharge() {
  return `
    <div id="modal-charge" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Nouvelle charge</h2>
        <form id="form-charge" class="space-y-3">
          <div><label class="label">Nom</label>
            <input name="nom" placeholder="Ex: Remboursement prêt immo" required class="input" /></div>
          <div><label class="label">Montant (€)</label>
            <input name="montant" type="number" step="0.01" min="0" required class="input" /></div>
          <div><label class="label">Date de fin (optionnelle)</label>
            <input name="date_fin" type="date" class="input" /></div>
          <p id="err-charge" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Ajouter</button>
            <button type="button" onclick="closeModal('charge')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalEditCharge() {
  return `
    <div id="modal-edit-charge" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Modifier la charge</h2>
        <form id="form-edit-charge" class="space-y-3">
          <div><label class="label">Nom</label>
            <input name="nom" id="edit-charge-nom" required class="input" /></div>
          <div><label class="label">Montant (€)</label>
            <input name="montant" id="edit-charge-montant" type="number" step="0.01" min="0" required class="input" /></div>
          <div><label class="label">Date de fin (optionnelle)</label>
            <input name="date_fin" id="edit-charge-date" type="date" class="input" /></div>
          <p id="err-edit-charge" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Enregistrer</button>
            <button type="button" onclick="closeModal('edit-charge')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalEditPortfolio() {
  return `
    <div id="modal-edit-portfolio" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Modifier le portfolio</h2>
        <form id="form-edit-portfolio" class="space-y-3">
          <div>
            <label class="label">Nom</label>
            <input name="nom" id="edit-portfolio-nom" required class="input" />
          </div>
          <div class="grid grid-cols-3 gap-2">
            <div><label class="label">Actions %</label><input name="cible_actions" id="edit-portfolio-actions" type="number" min="0" max="100" required class="input" /></div>
            <div><label class="label">Obligations %</label><input name="cible_obligations" id="edit-portfolio-oblig" type="number" min="0" max="100" required class="input" /></div>
            <div><label class="label">Cash %</label><input name="cible_cash" id="edit-portfolio-cash" type="number" min="0" max="100" required class="input" /></div>
          </div>
          <p id="err-edit-portfolio" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Enregistrer</button>
            <button type="button" onclick="closeModal('edit-portfolio')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalEditEnvelope() {
  return `
    <div id="modal-edit-envelope" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Renommer l'enveloppe</h2>
        <form id="form-edit-envelope" class="space-y-3">
          <div>
            <label class="label">Nom</label>
            <input name="nom" id="edit-envelope-nom" required class="input" />
          </div>
          <div>
            <label class="label">Date d'ouverture <span class="text-slate-500">optionnel</span></label>
            <input name="date_ouverture" id="edit-envelope-date-ouverture" type="date" class="input" />
          </div>
          <div class="flex items-center gap-3 py-1">
            <input type="checkbox" id="edit-envelope-exclure-rendement" class="w-4 h-4 rounded accent-blue-500" />
            <label for="edit-envelope-exclure-rendement" class="text-slate-300 text-sm cursor-pointer">Exclure du calcul de rendement</label>
          </div>
          <p id="err-edit-envelope" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Enregistrer</button>
            <button type="button" onclick="closeModal('edit-envelope')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

function modalEditPosition(type) {
  const isEpargne = type === 'épargne';
  const isCrypto  = type === 'crypto';
  return `
    <div id="modal-edit-position" class="modal-backdrop hidden">
      <div class="modal-box">
        <h2 class="text-white font-semibold mb-4">Modifier la position</h2>
        <form id="form-edit-position" novalidate class="space-y-3">
          <input type="hidden" id="edit-current-mode" value="${isEpargne ? 'epargne' : (isCrypto ? 'crypto' : 'etf')}" />
          ${isCrypto ? `
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="label">Symbole</label>
              <input id="edit-symbole" placeholder="BTC, ETH…" class="input" style="text-transform:uppercase" />
            </div>
            <div>
              <label class="label">ID CoinGecko</label>
              <input id="edit-identifiant" placeholder="bitcoin, ethereum…" class="input" />
            </div>
          </div>
          <p class="text-slate-500 text-xs mt-1">ID = URL coingecko.com/en/coins/<span class="text-slate-300">bitcoin</span></p>
          ` : ''}
          <!-- Champs épargne (enveloppe épargne OU pos_type=épargne dans bourse) -->
          <div id="edit-fields-epargne" class="${isEpargne ? '' : 'hidden'} space-y-3">
            <div><label class="label">Nom du compte / produit</label><input id="edit-ep-nom" class="input" /></div>
            <div class="grid grid-cols-2 gap-2">
              <div><label class="label">Montant investi (€)</label><input id="edit-ep-pa" type="number" step="0.01" min="0" class="input" /></div>
              <div><label class="label">Valeur actuelle (€)</label><input id="edit-ep-actuel" type="number" step="0.01" min="0" class="input" placeholder="= investi si vide" /></div>
            </div>
            <div><label class="label">Taux annuel (%) <span class="text-slate-500">optionnel</span></label><input id="edit-ep-taux" type="number" step="0.01" min="0" class="input" /></div>
            <div>
              <label class="label">Type d'actif <span class="text-slate-500">optionnel</span></label>
              <select id="edit-ep-asset-type" class="input">
                <option value="">— Non défini</option>
                <option value="bond">📉 Obligations / Fonds euro</option>
                <option value="action">📈 Actions</option>
                <option value="immobilier">🏠 Immobilier (SCPI/REIT)</option>
                <option value="matieres_premieres">🪙 Matières premières</option>
                <option value="diversifie">🌍 Diversifié / Multi-actifs</option>
              </select>
            </div>
          </div>
          <!-- Champs ETF/bourse standard -->
          <div id="edit-fields-bourse" class="${!isEpargne && !isCrypto ? '' : 'hidden'}">
            ${!isCrypto ? `
            <div class="grid grid-cols-2 gap-2">
              <div><label class="label">ISIN</label><input id="edit-isin" class="input" /></div>
              <div><label class="label">Nom <span class="text-slate-500">optionnel</span></label><input id="edit-nom" class="input" placeholder="ex: VWCE" /></div>
            </div>` : ''}
            <div class="grid grid-cols-2 gap-2 mt-2">
              <div><label class="label">Prix d'achat (€)</label><input id="edit-pa" type="number" step="0.01" min="0" class="input" /></div>
              <div><label class="label">Quantité</label><input id="edit-qty" type="number" step="0.000001" min="0" class="input" /></div>
            </div>
            <div class="mt-2">
              <label class="label">Type d'actif <span class="text-slate-500">optionnel</span></label>
              <select id="edit-asset-type" class="input">
                <option value="">— Non défini</option>
                <option value="action">📈 Actions</option>
                <option value="bond">📉 Obligations</option>
                <option value="immobilier">🏠 Immobilier (SCPI/REIT)</option>
                <option value="matieres_premieres">🪙 Matières premières</option>
                <option value="diversifie">🌍 Diversifié / Multi-actifs</option>
              </select>
            </div>
            <div class="mt-2">
              <label class="label">Catégorie diversification <span class="text-slate-500">optionnel</span></label>
              <select id="edit-pos-categorie" class="input">
                <option value="">— Auto (par nom)</option>
                <option value="Monde">🌍 Monde</option>
                <option value="USA">🇺🇸 USA</option>
                <option value="Europe">🇪🇺 Europe</option>
                <option value="Pays émergents">🌏 Pays émergents</option>
                <option value="Obligataire">📉 Obligataire</option>
                <option value="Monétaire & Divers">💰 Monétaire & Divers</option>
              </select>
            </div>
          </div>
          <p id="err-edit-position" class="text-red-400 text-xs hidden"></p>
          <div class="flex gap-2 pt-1">
            <button type="submit" class="btn-primary flex-1">Enregistrer</button>
            <button type="button" onclick="closeModal('edit-position')" class="btn-secondary flex-1">Annuler</button>
          </div>
        </form>
      </div>
    </div>`;
}

// ─── MODAL ACTIONS ────────────────────────────────────────────────────────────

let _modalContext = {};

function openModal(type, ...args) {
  _modalContext = { type, args };
  document.getElementById(`modal-${type}`)?.classList.remove('hidden');

  if (type === 'portfolio') {
    document.getElementById('form-portfolio').onsubmit = async e => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      setLoading(btn, true);
      const d = Object.fromEntries(new FormData(e.target));
      try {
        STATE.portfolios.push({ id: newId('p'), nom: d.nom, cible_actions: Number(d.cible_actions)||0, cible_obligations: Number(d.cible_obligations)||0, cible_cash: Number(d.cible_cash)||0 });
        closeModal('portfolio'); saveAndRender();
      } finally { setLoading(btn, false); }
    };
  }
  if (type === 'envelope') {
    document.getElementById('form-envelope').onsubmit = async e => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      setLoading(btn, true);
      const d = Object.fromEntries(new FormData(e.target));
      try {
        STATE.envelopes.push({ id: newId('env'), nom: d.nom, type: d.type, portfolio_id: args[0], sub_portfolio_id: '', date_ouverture: d.date_ouverture || null });
        closeModal('envelope'); saveAndRender();
      } finally { setLoading(btn, false); }
    };
  }
  if (type === 'charge') {
    document.getElementById('form-charge').reset();
    document.getElementById('form-charge').onsubmit = async e => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      setLoading(btn, true);
      const d = Object.fromEntries(new FormData(e.target));
      try {
        STATE.charges.push({ id: newId('ch'), nom: d.nom, montant: Number(d.montant)||0, date_fin: d.date_fin||'', portfolio_id: args[0] });
        closeModal('charge'); saveAndRender();
      } finally { setLoading(btn, false); }
    };
  }
  if (type === 'position') {
    // S'assurer que le bon panneau est affiché à l'ouverture
    if (args[1] !== 'épargne' && !document.getElementById('pos-fields-epargne')?.classList.contains('hidden')) {
      setPosMode('etf');
    }
    document.getElementById('form-position').onsubmit = async e => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      setLoading(btn, true);
      const errEl = document.getElementById('err-position');
      errEl?.classList.add('hidden');

      const mode = document.getElementById('pos-current-mode')?.value || 'etf';
      const g = id => document.getElementById(id)?.value?.trim() || '';
      const gn = id => parseFloat(document.getElementById(id)?.value) || 0;

      let payload;
      if (mode === 'cash') {
        const montant = parseFloat(document.getElementById('pos-cash-montant')?.value) || 0;
        if (!montant) { setLoading(btn, false); return; }
        payload = { envelope_id: args[0], identifiant: 'LIQUIDITES', prix_achat: 1, quantite: montant };
      } else if (mode === 'epargne' || mode === 'epargne-env') {
        const nom = g('pos-ep-nom');
        const pa  = gn('pos-ep-investi');
        if (!nom || !pa) {
          if (errEl) { errEl.textContent = 'Nom et montant investi requis.'; errEl.classList.remove('hidden'); }
          setLoading(btn, false); return;
        }
        const actuel     = parseFloat(document.getElementById('pos-ep-actuel')?.value);
        const taux       = parseFloat(document.getElementById('pos-ep-taux')?.value);
        const assetTypeEp = g('pos-ep-asset-type');
        payload = {
          envelope_id: args[0], identifiant: nom, prix_achat: pa,
          quantite: isNaN(taux) ? 0 : taux,
          pos_type: 'épargne',
          ...(!isNaN(actuel) ? { valeur_actuelle: actuel } : {}),
          ...(assetTypeEp ? { asset_type: assetTypeEp } : {}),
        };
      } else if (mode === 'crypto') {
        const symbole = g('pos-symbole');
        const cgId    = g('pos-cg-id');
        const pa      = gn('pos-pa');
        const qty     = parseFloat(document.getElementById('pos-qty')?.value) || 0;
        if (!cgId || !pa || !qty) { setLoading(btn, false); return; }
        payload = { envelope_id: args[0], identifiant: cgId, symbole: symbole.toUpperCase(), prix_achat: pa, quantite: qty };
      } else {
        // mode etf (bourse standard)
        const isin       = g('pos-isin');
        const pa         = gn('pos-pa');
        const qty        = parseFloat(document.getElementById('pos-qty')?.value) || 0;
        const assetType  = g('pos-asset-type');
        const categorie  = g('pos-categorie');
        if (!isin || !pa || !qty) {
          if (errEl) { errEl.textContent = 'ISIN, prix et quantité requis.'; errEl.classList.remove('hidden'); }
          setLoading(btn, false); return;
        }
        payload = { envelope_id: args[0], identifiant: isin, prix_achat: pa, quantite: qty, ...(assetType ? { asset_type: assetType } : {}), ...(categorie ? { categorie } : {}) };
      }
      try {
        STATE.positions.push({ id: newId('pos'), ...payload });
        closeModal('position'); saveAndRender();
      } finally { setLoading(btn, false); }
    };
  }
}

function setPosMode(mode) {
  const etfFields     = document.getElementById('pos-fields-etf');
  const cashFields    = document.getElementById('pos-fields-cash');
  const epargneFields = document.getElementById('pos-fields-epargne');
  const modeInput     = document.getElementById('pos-current-mode');
  const etfBtn        = document.getElementById('pos-mode-etf');
  const cashBtn       = document.getElementById('pos-mode-cash');
  const epargneBtn    = document.getElementById('pos-mode-epargne');
  if (!etfFields && !epargneFields) return;
  const active   = `flex-1 py-1.5 rounded text-xs font-medium transition bg-slate-600 text-white`;
  const inactive = `flex-1 py-1.5 rounded text-xs font-medium transition text-slate-400 hover:text-white`;
  if (etfFields)     etfFields.classList.toggle('hidden', mode !== 'etf');
  if (cashFields)    cashFields.classList.toggle('hidden', mode !== 'cash');
  if (epargneFields) epargneFields.classList.toggle('hidden', mode !== 'epargne');
  if (modeInput)     modeInput.value = mode;
  if (etfBtn)     etfBtn.className     = mode === 'etf'     ? active : inactive;
  if (cashBtn)    cashBtn.className    = mode === 'cash'    ? active : inactive;
  if (epargneBtn) epargneBtn.className = mode === 'epargne' ? active : inactive;
  // Rendre les champs ETF non-required en mode cash
  etfFields.querySelectorAll('[required]').forEach(el => {
    isCash ? el.removeAttribute('required') : el.setAttribute('required', '');
  });
}

function closeModal(type) {
  document.getElementById(`modal-${type}`)?.classList.add('hidden');
}

function openEditCharge(c) {
  document.getElementById('modal-edit-charge')?.classList.remove('hidden');
  document.getElementById('edit-charge-nom').value     = c.nom     || '';
  document.getElementById('edit-charge-montant').value = c.montant || '';
  document.getElementById('edit-charge-date').value    = c.date_fin || '';

  document.getElementById('form-edit-charge').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    setLoading(btn, true);
    const d = Object.fromEntries(new FormData(e.target));
    try {
      STATE.charges = STATE.charges.map(ch => ch.id === c.id ? { ...ch, ...d } : ch);
      closeModal('edit-charge'); saveAndRender();
    } finally { setLoading(btn, false); }
  };
}

function openEditPortfolio(p) {
  document.getElementById('modal-edit-portfolio')?.classList.remove('hidden');
  document.getElementById('edit-portfolio-nom').value     = p.nom || '';
  document.getElementById('edit-portfolio-actions').value = p.cible_actions ?? 0;
  document.getElementById('edit-portfolio-oblig').value   = p.cible_obligations ?? 0;
  document.getElementById('edit-portfolio-cash').value    = p.cible_cash ?? 0;

  document.getElementById('form-edit-portfolio').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    setLoading(btn, true);
    const d = Object.fromEntries(new FormData(e.target));
    try {
      STATE.portfolios = STATE.portfolios.map(pf => pf.id === p.id ? { ...pf, ...d } : pf);
      closeModal('edit-portfolio');
      saveAndRender();
    } finally { setLoading(btn, false); }
  };
}

function openEditEnvelope(e) {
  document.getElementById('modal-edit-envelope')?.classList.remove('hidden');
  document.getElementById('edit-envelope-nom').value = e.nom || '';
  document.getElementById('edit-envelope-date-ouverture').value = e.date_ouverture || '';
  document.getElementById('edit-envelope-exclure-rendement').checked = !!e.exclure_rendement;

  document.getElementById('form-edit-envelope').onsubmit = async ev => {
    ev.preventDefault();
    const btn = ev.target.querySelector('[type=submit]');
    setLoading(btn, true);
    const d = Object.fromEntries(new FormData(ev.target));
    const exclure = document.getElementById('edit-envelope-exclure-rendement').checked;
    try {
      STATE.envelopes = STATE.envelopes.map(en => en.id === e.id
        ? { ...en, nom: d.nom, date_ouverture: d.date_ouverture || null, exclure_rendement: exclure || undefined }
        : en);
      closeModal('edit-envelope');
      saveAndRender();
    } finally { setLoading(btn, false); }
  };
}

function openEditPosition(pos) {
  document.getElementById('modal-edit-position')?.classList.remove('hidden');

  const env = STATE.envelopes.find(e => e.id === pos.envelope_id);
  const isEpPos = pos.pos_type === 'épargne' || env?.type === 'épargne';
  const isCrypto = env?.type === 'crypto';

  // Basculer les champs selon le type de position
  const fieldsEp     = document.getElementById('edit-fields-epargne');
  const fieldsBourse = document.getElementById('edit-fields-bourse');
  const modeInput    = document.getElementById('edit-current-mode');
  if (fieldsEp)    fieldsEp.classList.toggle('hidden', !isEpPos);
  if (fieldsBourse) fieldsBourse.classList.toggle('hidden', isEpPos || isCrypto);
  if (modeInput)   modeInput.value = isEpPos ? 'epargne' : (isCrypto ? 'crypto' : 'etf');

  const g = id => document.getElementById(id);

  if (isEpPos) {
    if (g('edit-ep-nom'))        g('edit-ep-nom').value        = pos.identifiant       || '';
    if (g('edit-ep-pa'))         g('edit-ep-pa').value         = pos.prix_achat        != null ? pos.prix_achat        : '';
    if (g('edit-ep-actuel'))     g('edit-ep-actuel').value     = pos.valeur_actuelle   != null ? pos.valeur_actuelle   : '';
    if (g('edit-ep-taux'))       g('edit-ep-taux').value       = pos.quantite          != null ? pos.quantite          : '';
    if (g('edit-ep-asset-type')) g('edit-ep-asset-type').value = pos.asset_type        || '';
  } else if (isCrypto) {
    if (g('edit-symbole'))    g('edit-symbole').value    = pos.symbole     || '';
    if (g('edit-identifiant')) g('edit-identifiant').value = pos.identifiant || '';
  } else {
    if (g('edit-isin'))          g('edit-isin').value          = pos.identifiant  || '';
    if (g('edit-nom'))           g('edit-nom').value           = pos.nom !== pos.identifiant ? (pos.nom || '') : '';
    if (g('edit-pa'))            g('edit-pa').value            = pos.prix_achat   != null ? pos.prix_achat  : '';
    if (g('edit-qty'))           g('edit-qty').value           = pos.quantite     != null ? pos.quantite    : '';
    if (g('edit-asset-type'))    g('edit-asset-type').value    = pos.asset_type   || '';
    if (g('edit-pos-categorie')) g('edit-pos-categorie').value = pos.categorie    || '';
  }

  document.getElementById('form-edit-position').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    setLoading(btn, true);
    const errEl = document.getElementById('err-edit-position');
    errEl?.classList.add('hidden');
    const mode = g('edit-current-mode')?.value || 'etf';
    const gv   = id => g(id)?.value?.trim() || '';
    const gn   = id => parseFloat(g(id)?.value) || 0;
    try {
      let updates;
      if (mode === 'epargne') {
        const nom = gv('edit-ep-nom');
        const pa  = gn('edit-ep-pa');
        if (!nom || !pa) {
          if (errEl) { errEl.textContent = 'Nom et montant investi requis.'; errEl.classList.remove('hidden'); }
          setLoading(btn, false); return;
        }
        const actuelRaw  = g('edit-ep-actuel')?.value;
        const va         = actuelRaw !== '' && actuelRaw != null ? Number(actuelRaw) : null;
        const assetTypeEp = gv('edit-ep-asset-type');
        updates = {
          identifiant: nom,
          prix_achat:  pa,
          quantite:    gn('edit-ep-taux'),
          pos_type:    'épargne',
          ...(va !== null ? { valeur_actuelle: va } : { valeur_actuelle: undefined }),
          ...(assetTypeEp ? { asset_type: assetTypeEp } : { asset_type: undefined }),
        };
      } else if (mode === 'crypto') {
        updates = {
          symbole:    gv('edit-symbole').toUpperCase(),
          identifiant: gv('edit-identifiant'),
          prix_achat:  gn('edit-pa') || pos.prix_achat,
          quantite:    gn('edit-qty') || pos.quantite,
        };
      } else {
        const isin      = gv('edit-isin');
        const nom       = gv('edit-nom');
        const assetType = gv('edit-asset-type');
        const categorie = gv('edit-pos-categorie');
        updates = {
          identifiant: isin || pos.identifiant,
          ...(nom ? { nom } : {}),
          prix_achat:  gn('edit-pa'),
          quantite:    gn('edit-qty'),
          ...(assetType ? { asset_type: assetType } : { asset_type: undefined }),
          ...(categorie ? { categorie } : { categorie: undefined }),
        };
        // Propager le nom dans STATE.prices pour l'affichage
        if (nom) {
          const priceEntry = STATE.prices.find(p => p.isin === (isin || pos.identifiant));
          if (priceEntry) priceEntry.nom = nom;
        }
      }
      STATE.positions = STATE.positions.map(p => p.id === pos.id ? { ...p, ...updates } : p);
      closeModal('edit-position');
      saveAndRender();
    } finally { setLoading(btn, false); }
  };
}

function confirmDelete(type, id) {
  if (!confirm('Supprimer définitivement ?')) return;
  if (type === 'portfolio') {
    const envIds = STATE.envelopes.filter(e => e.portfolio_id === id).map(e => e.id);
    STATE.positions    = STATE.positions.filter(p => !envIds.includes(p.envelope_id));
    STATE.history      = STATE.history.filter(h => !envIds.includes(h.envelope_id));
    STATE.envelopes    = STATE.envelopes.filter(e => e.portfolio_id !== id);
    STATE.sub_portfolios = STATE.sub_portfolios.filter(s => s.portfolio_id !== id);
    STATE.charges      = STATE.charges.filter(c => c.portfolio_id !== id);
    STATE.portfolios   = STATE.portfolios.filter(p => p.id !== id);
  } else if (type === 'envelope') {
    STATE.positions = STATE.positions.filter(p => p.envelope_id !== id);
    STATE.history   = STATE.history.filter(h => h.envelope_id !== id);
    STATE.envelopes = STATE.envelopes.filter(e => e.id !== id);
  } else if (type === 'position') {
    STATE.positions = STATE.positions.filter(p => p.id !== id);
  } else if (type === 'charge') {
    STATE.charges = STATE.charges.filter(c => c.id !== id);
  }
  saveAndRender();
}

async function withErr(type, fn) {
  const err = document.getElementById(`err-${type}`);
  err?.classList.add('hidden');
  try { await fn(); }
  catch (e) { if (err) { err.textContent = e.message; err.classList.remove('hidden'); } throw e; }
}

function setLoading(btn, isLoading) {
  if (!btn) return;
  btn.disabled = isLoading;
  btn.dataset.label = btn.dataset.label || btn.textContent;
  btn.innerHTML = isLoading
    ? `<svg class="animate-spin inline w-4 h-4 mr-1" viewBox="0 0 24 24" fill="none">
         <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/>
         <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
       </svg>En cours…`
    : btn.dataset.label;
}

// ─── CALCULS ─────────────────────────────────────────────────────────────────

function currentPrice(identifiant, type) {
  if (identifiant === 'LIQUIDITES') return 1; // 1€/unité, quantite = montant en €
  if (type === 'bourse')  return Number(STATE.prices.find(p => p.isin === identifiant)?.prix_actuel) || 0;
  if (type === 'crypto')  return Number(STATE.crypto_prices.find(p => p.id === identifiant || (p.symbole||'').toUpperCase() === identifiant.toUpperCase())?.prix_actuel) || 0;
  return Number(identifiant) || 0;
}

// Retourne true si cette position doit être traitée comme de l'épargne
// (enveloppe épargne OU position avec pos_type='épargne' dans une enveloppe bourse)
function isPosEpargne(pos, envType) {
  return envType === 'épargne' || pos.pos_type === 'épargne';
}

function envelopeStats(envId) {
  const env = STATE.envelopes.find(e => e.id === envId);
  const positions = STATE.positions.filter(p => p.envelope_id === envId);
  let invested = 0, total = 0;

  positions.forEach(pos => {
    const isEp = isPosEpargne(pos, env?.type);
    const qty  = Number(pos.quantite) || 0;
    const pa   = Number(pos.prix_achat) || 0;
    // valeur_actuelle permet de dissocier montant investi et valeur courante pour l'épargne
    const va   = pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : pa;
    const prix = currentPrice(pos.identifiant, isEp ? 'épargne' : env?.type);
    invested += isEp ? pa : pa * qty;
    total    += isEp ? va : prix * qty;
  });

  return { total, invested };
}

function portfolioStats(portfolioId) {
  const envs = STATE.envelopes.filter(e => e.portfolio_id === portfolioId && e.actif !== false);
  let total = 0, invested = 0, actions = 0, obligations = 0, cash = 0;

  envs.forEach(env => {
    const s = envelopeStats(env.id);
    total    += s.total;
    invested += s.invested;
    if (env.type === 'épargne') cash += s.total;
    else {
      const positions = STATE.positions.filter(p => p.envelope_id === env.id);
      positions.forEach(pos => {
        const isEp = isPosEpargne(pos, env.type);
        const val  = isEp
          ? (pos.valeur_actuelle != null ? Number(pos.valeur_actuelle) : Number(pos.prix_achat))
          : currentPrice(pos.identifiant, env.type) * Number(pos.quantite);
        if (pos.identifiant === 'LIQUIDITES') { cash += val; return; }
        if (isEp) {
          if (pos.asset_type === 'action')    actions     += val;
          else if (pos.asset_type === 'bond') obligations += val;
          else                                cash        += val;
          return;
        }
        if (env.type === 'crypto' || pos.asset_type === 'action') actions += val;
        else if (pos.asset_type === 'bond') obligations += val;
      });
    }
  });

  const alloc = total > 0
    ? { actions: (actions / total * 100).toFixed(1), obligations: (obligations / total * 100).toFixed(1), cash: (cash / total * 100).toFixed(1) }
    : { actions: 0, obligations: 0, cash: 0 };

  const totalCharges = STATE.charges
    .filter(c => c.portfolio_id === portfolioId && c.actif !== false)
    .reduce((sum, c) => sum + (Number(c.montant) || 0), 0);

  return { total, invested, alloc, totalCharges };
}

function globalStats() {
  let total = 0, invested = 0, actions = 0, obligations = 0, cash = 0;
  STATE.portfolios.forEach(p => {
    const s = portfolioStats(p.id);
    total       += s.total;
    invested    += s.invested;
    actions     += (s.alloc.actions / 100) * s.total;
    obligations += (s.alloc.obligations / 100) * s.total;
    cash        += (s.alloc.cash / 100) * s.total;
  });
  const alloc = total > 0
    ? { actions: (actions / total * 100).toFixed(1), obligations: (obligations / total * 100).toFixed(1), cash: (cash / total * 100).toFixed(1) }
    : { actions: 0, obligations: 0, cash: 0 };
  const totalCharges = STATE.charges
    .filter(c => c.actif !== false)
    .reduce((sum, c) => sum + (Number(c.montant) || 0), 0);

  return { total, invested, alloc, totalCharges };
}

function rebalancingSuggestions(portfolioId) {
  const p = STATE.portfolios.find(x => x.id === portfolioId);
  const { total, alloc } = portfolioStats(portfolioId);
  if (!total || !p) return [];

  const poches = [
    { label: 'Actions',     actuel: alloc.actions,     cible: Number(p.cible_actions) },
    { label: 'Obligations', actuel: alloc.obligations, cible: Number(p.cible_obligations) },
    { label: 'Cash',        actuel: alloc.cash,        cible: Number(p.cible_cash) },
  ];

  return poches
    .map(({ label, actuel, cible }) => {
      const ecartPct = (cible - Number(actuel)).toFixed(1);
      const ecartEur = ((cible - Number(actuel)) / 100 * total).toFixed(0);
      return { label, ecartPct, ecartEur: Number(ecartEur) };
    })
    .filter(s => Math.abs(s.ecartEur) > 100);
}

// ─── COMPOSANTS UI ───────────────────────────────────────────────────────────

let _navOpen = false;

function toggleNav() {
  _navOpen = !_navOpen;
  const menu = document.getElementById('nav-mobile-menu');
  const icon = document.getElementById('nav-hamburger-icon');
  if (!menu) return;
  if (_navOpen) {
    menu.classList.remove('hidden');
    requestAnimationFrame(() => menu.classList.remove('opacity-0', '-translate-y-2'));
    if (icon) icon.textContent = '✕';
  } else {
    menu.classList.add('opacity-0', '-translate-y-2');
    setTimeout(() => menu.classList.add('hidden'), 150);
    if (icon) icon.textContent = '☰';
  }
}

function navLink(href, label, extraCls = '') {
  return `<a href="${href}" onclick="navigate('${href}');_navOpen=false;document.getElementById('nav-mobile-menu')?.classList.add('hidden');return false;"
    class="${extraCls} transition">${label}</a>`;
}

function navbar(optsOrLeft = '') {
  const opts  = typeof optsOrLeft === 'object' ? optsOrLeft : {};
  const left  = typeof optsOrLeft === 'string'  ? optsOrLeft : (opts.left || '');
  const showReorder = !!opts.dashReorder;

  const links = [
    { href: '#dashboard',      label: '🏠 Dashboard',      cls: 'text-white font-bold' },
    { href: '#investissements',label: '📊 Investissements', cls: 'text-cyan-400 hover:text-cyan-300' },
    { href: '#fire',           label: '🔥 FIRE',            cls: 'text-orange-400 hover:text-orange-300' },
    { href: '#expenses',       label: '💰 Dépenses',        cls: 'text-emerald-400 hover:text-emerald-300' },
    { href: '#immo',           label: '🏠 Immo',            cls: 'text-blue-400 hover:text-blue-300' },
    { href: '#residences',     label: '🏡 Résidences',      cls: 'text-violet-400 hover:text-violet-300' },
  ];

  // Liens desktop (une seule ligne)
  const desktopLinks = links.map(l =>
    navLink(l.href, l.label, `${l.cls} text-sm font-medium whitespace-nowrap hidden md:inline`)
  ).join('');

  // Liens mobile (menu déroulant)
  const mobileLinks = links.map(l =>
    `<li>${navLink(l.href, l.label, `${l.cls} text-base font-medium block py-2.5 px-4 rounded-lg hover:bg-slate-800 w-full`)}</li>`
  ).join('');

  return `
    <nav class="bg-slate-900 border-b border-slate-700 sticky top-0 z-40">
      <!-- Barre principale -->
      <div class="px-4 py-2.5 flex items-center justify-between gap-2">

        <!-- Gauche : retour contextuel + logo -->
        <div class="flex items-center gap-3 min-w-0">
          ${left}
          <a href="#dashboard" onclick="navigate('#dashboard');return false;"
            class="text-white font-bold text-sm hover:text-slate-300 transition whitespace-nowrap">Portfolio Manager</a>
          ${desktopLinks}
        </div>

        <!-- Droite : actions + hamburger -->
        <div class="flex items-center gap-2 flex-shrink-0">
          ${showReorder ? `<button onclick="openDashOrderModal()" class="hidden sm:inline text-slate-500 hover:text-slate-300 text-xs flex items-center gap-1 transition px-2 py-1 rounded hover:bg-slate-800" title="Réorganiser le dashboard">⊞</button>` : ''}
          <span id="price-indicator"></span>
          <span id="snapshot-indicator"></span>
          <span id="autosave-indicator"></span>
          <button onclick="openPdfModal()" class="text-slate-400 hover:text-white transition flex items-center justify-center w-7 h-7 rounded" title="Rapports PDF">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="16" y1="13" x2="8" y2="13"/>
              <line x1="16" y1="17" x2="8" y2="17"/>
              <polyline points="10 9 9 9 8 9"/>
            </svg>
          </button>
          <button onclick="openCacheSettings()" class="text-slate-400 hover:text-white transition flex items-center justify-center w-7 h-7 rounded" title="Paramètres">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="3"/>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
            </svg>
          </button>
          <button onclick="togglePrivacyMode()" id="privacy-btn" class="text-slate-400 hover:text-white transition flex items-center justify-center w-7 h-7 rounded" title="${isPrivacyMode() ? 'Afficher les chiffres' : 'Masquer les chiffres'}">
            ${isPrivacyMode()
              ? `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                  <line x1="1" y1="1" x2="23" y2="23"/>
                </svg>`
              : `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                  <circle cx="12" cy="12" r="3"/>
                </svg>`}
          </button>
          <button onclick="localStorage.clear();location.reload()" class="hidden sm:inline text-slate-500 hover:text-white text-xs transition" title="Déconnexion">⏻</button>
          <!-- Hamburger — visible uniquement sur mobile -->
          <button onclick="toggleNav()" class="md:hidden flex items-center justify-center w-8 h-8 text-slate-400 hover:text-white transition rounded-lg hover:bg-slate-800">
            <span id="nav-hamburger-icon" class="text-lg leading-none">${_navOpen ? '✕' : '☰'}</span>
          </button>
        </div>
      </div>

      <!-- Menu mobile déroulant -->
      <div id="nav-mobile-menu"
        class="${_navOpen ? '' : 'hidden'} md:hidden opacity-0 -translate-y-2 transition-all duration-150 bg-slate-900 border-t border-slate-800 px-3 pb-4">
        <ul class="mt-1 space-y-0.5">
          ${mobileLinks}

          <!-- Séparateur Paramètres -->
          <li class="border-t border-slate-800 mt-2 pt-2">
            <p class="text-slate-600 text-xs font-semibold uppercase tracking-wider px-4 py-1">Paramètres</p>
          </li>
          ${showReorder ? `<li>
            <button onclick="openDashOrderModal();toggleNav()"
              class="text-slate-300 hover:text-white text-sm font-medium block w-full text-left py-2.5 px-4 rounded-lg hover:bg-slate-800 transition">
              ⊞ Réorganiser le dashboard
            </button>
          </li>` : ''}
          <li>
            <button onclick="openCacheSettings();toggleNav()"
              class="text-slate-300 hover:text-white text-sm font-medium block w-full text-left py-2.5 px-4 rounded-lg hover:bg-slate-800 transition">
              ⚙ Paramètres &amp; Rapports PDF
            </button>
          </li>
          <li>
            <button onclick="forceRefresh()"
              class="text-slate-400 hover:text-white text-sm font-medium block w-full text-left py-2.5 px-4 rounded-lg hover:bg-slate-800 transition">
              ↻ Actualiser les données
            </button>
          </li>
          <li>
            <button onclick="localStorage.clear();location.reload()"
              class="text-red-400/70 hover:text-red-400 text-sm font-medium block w-full text-left py-2.5 px-4 rounded-lg hover:bg-slate-800 transition">
              ⏻ Déconnexion
            </button>
          </li>
        </ul>
      </div>
    </nav>`;
}

function statCards(total, invested, totalCharges = 0, annualReturn = null, clickHref = null) {
  const pv    = total - invested;
  const pvPct = invested > 0 ? ((pv / invested) * 100).toFixed(2) : 0;
  const nette = total - totalCharges;
  const pvColor  = pv >= 0 ? 'text-emerald-400' : 'text-red-400';
  const pctColor = pv >= 0 ? 'text-emerald-500' : 'text-red-500';
  const cardClick = clickHref ? `onclick="navigate('${clickHref}')" class="bg-slate-800 rounded-xl p-3 sm:p-4 min-w-0 cursor-pointer hover:bg-slate-700 transition"` : `class="bg-slate-800 rounded-xl p-3 sm:p-4 min-w-0"`;

  // Rendement annualisé — affiché si disponible
  let annualLine = '';
  if (annualReturn && annualReturn.value !== null) {
    const ar  = annualReturn.value;
    const est = annualReturn.estimated;
    // Même couleur que la PV, légèrement atténuée
    const arColor = ar >= 0 ? 'text-emerald-500/70' : 'text-red-500/70';
    annualLine = `<p class="text-xs ${arColor} mt-0.5"><span class="num">${est ? '~' : ''}${ar >= 0 ? '+' : ''}${ar}%/an${est ? '*' : ''}</span></p>`;
  }

  return `
    <div class="grid grid-cols-3 gap-3 sm:gap-4">
      <div ${cardClick}>
        <p class="text-slate-400 text-xs mb-1 truncate">${totalCharges > 0 ? 'Valeur nette' : 'Valeur totale'}</p>
        <p class="text-white text-base sm:text-2xl font-bold leading-tight break-all">${fmt(totalCharges > 0 ? nette : total)}</p>
      </div>
      <div ${cardClick}>
        <p class="text-slate-400 text-xs mb-1">Investi</p>
        <p class="text-white text-base sm:text-2xl font-bold leading-tight break-all">${fmt(invested)}</p>
      </div>
      <div ${cardClick}>
        <p class="text-slate-400 text-xs mb-1">Plus-value</p>
        <p class="text-base sm:text-2xl font-bold leading-tight break-all ${pvColor}">${pv >= 0 ? '+' : ''}${fmt(pv)}</p>
        <p class="text-xs ${pctColor}"><span class="num">${pvPct}%</span></p>
        ${annualLine}
      </div>
    </div>
    ${totalCharges > 0 ? `
    <div class="grid grid-cols-2 gap-3 sm:gap-4">
      <div class="bg-slate-800/50 border border-slate-700 rounded-xl p-3 min-w-0">
        <p class="text-slate-500 text-xs mb-1">Valeur brute</p>
        <p class="text-slate-400 text-base sm:text-lg font-semibold break-all">${fmt(total)}</p>
      </div>
      <div class="bg-slate-800/50 border border-red-500/20 rounded-xl p-3 min-w-0">
        <p class="text-slate-500 text-xs mb-1">Charges à venir</p>
        <p class="text-red-400 text-base sm:text-lg font-semibold break-all">−${fmt(totalCharges)}</p>
      </div>
    </div>` : ''}`;
}

function envelopeTypeAllocBar(envelopes) {
  let bourse = 0, crypto = 0, epargne = 0;
  envelopes.forEach(env => {
    const { total } = envelopeStats(env.id);
    if (env.type === 'bourse')  bourse  += total;
    if (env.type === 'crypto')  crypto  += total;
    if (env.type === 'épargne') epargne += total;
  });
  const total = bourse + crypto + epargne;
  if (!total) return '';

  const items = [
    bourse  > 0 ? { color: 'bg-blue-500',    dot: 'bg-blue-500',    label: 'Bourse',  pct: (bourse  / total * 100).toFixed(1), val: bourse  } : null,
    crypto  > 0 ? { color: 'bg-purple-500',  dot: 'bg-purple-500',  label: 'Crypto',  pct: (crypto  / total * 100).toFixed(1), val: crypto  } : null,
    epargne > 0 ? { color: 'bg-emerald-500', dot: 'bg-emerald-500', label: 'Épargne', pct: (epargne / total * 100).toFixed(1), val: epargne } : null,
  ].filter(Boolean);

  return `
    <div class="bg-slate-800 rounded-xl p-4">
      <p class="text-slate-400 text-xs mb-2">Répartition par type d'enveloppe</p>
      <div class="flex rounded-full overflow-hidden h-3 gap-0.5">
        ${items.map(i => `<div class="${i.color} transition-all" style="width:${i.pct}%"></div>`).join('')}
      </div>
      <div class="flex gap-4 text-xs text-slate-400 mt-2 flex-wrap">
        ${items.map(i => `<span><span class="inline-block w-2 h-2 rounded-full ${i.dot} mr-1"></span>${i.label} ${i.pct}% — ${fmt(i.val)}</span>`).join('')}
      </div>
    </div>`;
}

function allocBar(alloc, title, size = 'md', cible = null, total = null) {
  const h = size === 'sm' ? 'h-2' : 'h-3';
  const amt = (pct) => total ? ` — ${fmt(total * pct / 100)}` : '';
  const cibleLine = cible ? `
    <div class="flex gap-4 text-xs text-slate-500 mt-1">
      <span>Cible : ${cible.actions}% actions · ${cible.obligations}% obligations · ${cible.cash}% cash</span>
    </div>` : '';
  return `
    <div class="bg-slate-800 rounded-xl p-4">
      ${title ? `<p class="text-slate-400 text-xs mb-2">${title}</p>` : ''}
      <div class="flex rounded-full overflow-hidden ${h} gap-0.5">
        <div class="bg-blue-500 transition-all" style="width:${alloc.actions}%"></div>
        <div class="bg-amber-500 transition-all" style="width:${alloc.obligations}%"></div>
        <div class="bg-emerald-500 transition-all" style="width:${alloc.cash}%"></div>
      </div>
      <div class="flex gap-4 text-xs text-slate-400 mt-2">
        <span><span class="inline-block w-2 h-2 rounded-full bg-blue-500 mr-1"></span>Actions ${alloc.actions}%${amt(alloc.actions)}</span>
        <span><span class="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1"></span>Obligations ${alloc.obligations}%${amt(alloc.obligations)}</span>
        <span><span class="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1"></span>Cash ${alloc.cash}%${amt(alloc.cash)}</span>
      </div>
      ${cibleLine}
    </div>`;
}

function rebalancingCard(suggestions) {
  const rows = suggestions.map(s => {
    const buy = s.ecartEur > 0;
    return `<li class="${buy ? 'text-emerald-400' : 'text-red-400'}">
      ${buy ? '▲' : '▼'} ${s.label} : ${buy ? '+' : ''}${s.ecartEur.toLocaleString('fr-FR')} €
      <span class="text-slate-400">(${buy ? '+' : ''}${s.ecartPct}%)</span>
    </li>`;
  }).join('');
  return `
    <div class="bg-slate-800 border border-slate-600 rounded-xl p-4">
      <p class="text-slate-300 text-sm font-medium mb-2">Suggestions de rééquilibrage</p>
      <ul class="space-y-1 text-sm list-none">${rows}</ul>
    </div>`;
}

function empty(msg) {
  return `<div class="col-span-2 text-slate-500 text-sm text-center py-8 bg-slate-800 rounded-xl">${msg}</div>`;
}

function envelopesSection(portfolioId) {
  const envs = STATE.envelopes.filter(e => e.portfolio_id === portfolioId);
  if (!envs.length) return empty('Aucune enveloppe.');

  const typeConfig = [
    { key: 'bourse',  label: 'Bourse',  cls: 'bg-blue-500/10 text-blue-400 border-blue-500/20' },
    { key: 'crypto',  label: 'Crypto',  cls: 'bg-purple-500/10 text-purple-400 border-purple-500/20' },
    { key: 'épargne', label: 'Épargne', cls: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' },
  ];

  return typeConfig
    .filter(tc => envs.some(e => e.type === tc.key))
    .map(tc => {
      const group      = envs.filter(e => e.type === tc.key);
      const groupTotal = group.filter(e => e.actif !== false).reduce((sum, e) => sum + envelopeStats(e.id).total, 0);
      return `
        <div class="space-y-3">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-slate-400">
            <span class="px-2.5 py-0.5 rounded-full border text-xs ${tc.cls}">${tc.label}</span>
            <span class="text-slate-300 font-semibold">${fmt(groupTotal)}</span>
          </h3>
          <div class="grid gap-4 sm:grid-cols-2">
            ${group.map(e => envelopeCard(e)).join('')}
          </div>
        </div>`;
    }).join('');
}

function sortPositions(col) {
  _posSort.col === col
    ? (_posSort.dir = _posSort.dir === 'asc' ? 'desc' : 'asc')
    : (_posSort.col = col, _posSort.dir = (col === 'valeur' || col === 'pv') ? 'desc' : 'asc');
  render();
}

function chargesSection(portfolioId) {
  const charges = STATE.charges.filter(c => c.portfolio_id === portfolioId);
  const activeTotal = charges.filter(c => c.actif !== false).reduce((s, c) => s + (Number(c.montant) || 0), 0);

  const rows = charges.map(c => {
    const isActive = c.actif !== false;
    return `
    <tr class="border-t border-slate-700 hover:bg-slate-750 ${isActive ? '' : 'opacity-50'}">
      <td class="py-3 px-4 text-white font-medium">${esc(c.nom)}</td>
      <td class="py-3 px-4 ${isActive ? 'text-red-400' : 'text-slate-500'} font-medium">−${fmt(Number(c.montant))}</td>
      <td class="py-3 px-4 text-slate-400 text-sm">${c.date_fin ? fmtDate(c.date_fin) : '—'}</td>
      <td class="py-3 px-4 flex gap-3 items-center">
        <button onclick="toggleCharge('${c.id}')" class="text-xs transition px-1.5 py-0.5 rounded ${isActive ? 'bg-emerald-500/20 text-emerald-400 hover:bg-red-500/20 hover:text-red-400' : 'bg-slate-600 text-slate-400 hover:bg-emerald-500/20 hover:text-emerald-400'}" title="${isActive ? 'Désactiver' : 'Activer'}">${isActive ? 'Actif' : 'Inactif'}</button>
        <button onclick='openEditCharge(${JSON.stringify(c)})' class="text-slate-400 hover:text-blue-400 text-xs transition" title="Modifier">✏</button>
        <button onclick="confirmDelete('charge','${c.id}')" class="text-slate-500 hover:text-red-400 text-xs transition" title="Supprimer">✕</button>
      </td>
    </tr>`;
  }).join('');

  return `
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-semibold text-white">Charges à venir</h2>
      <button onclick="openModal('charge','${portfolioId}')" class="btn-danger text-sm">+ Charge</button>
    </div>
    ${charges.length ? `
    <div class="bg-slate-800 rounded-xl overflow-hidden">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-slate-400 text-left">
            <th class="py-3 px-4">Nom</th>
            <th class="py-3 px-4">Montant</th>
            <th class="py-3 px-4">Date de fin</th>
            <th class="py-3 px-4"></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="border-t border-slate-700 px-4 py-3 flex justify-between items-center bg-slate-800/60">
        <span class="text-slate-400 text-sm font-medium">Total charges actives</span>
        <span class="text-red-400 font-semibold">−${fmt(activeTotal)}</span>
      </div>
    </div>`
    : `<p class="text-slate-500 text-sm py-2">Aucune charge à venir.</p>`}`;
}

function toggleCharge(id) {
  const c = STATE.charges.find(x => x.id === id);
  if (!c) return;
  c.actif = c.actif === false ? true : false;
  autoSaveToFile(); render();
}

function toggleEnvelope(id) {
  const e = STATE.envelopes.find(x => x.id === id);
  if (!e) return;
  e.actif = e.actif === false ? true : false;
  autoSaveToFile(); render();
}

function errorBanner(msg) {
  return `<div class="m-8 bg-red-900/30 border border-red-500 text-red-300 rounded-xl p-4 text-sm">Erreur : ${esc(msg)}</div>`;
}

function fmtRaw(n) {
  return Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
}

function fmt(n) {
  return `<span class="num">${fmtRaw(n)}</span>`;
}

function fmtPct(v, sign = true) {
  const p = Number(v || 0);
  const str = (sign && p >= 0 ? '+' : '') + p.toFixed(2) + '%';
  return `<span class="num">${str}</span>`;
}

function fmtDate(dateStr) {
  if (!dateStr) return '—';
  try { return new Date(dateStr).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }); }
  catch { return String(dateStr); }
}

function esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ─── HISTORIQUE ───────────────────────────────────────────────────────────────

function normalizeDate(d) {
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}

// Déduplique les entrées history par (envelope_id, date_jour) en gardant
// la dernière occurrence — les lignes du sheet étant en ordre chronologique,
// la dernière ligne d'une journée = l'enregistrement le plus récent.
function dedupHistory(entries) {
  const seen = new Map();
  entries.forEach(h => {
    seen.set(`${h.envelope_id}__${normalizeDate(h.date)}`, h);
  });
  return Array.from(seen.values());
}

// Toutes les entrées history d'une enveloppe, triées chronologiquement (dédupliquées par jour)
function envelopeHistory(envelopeId) {
  return dedupHistory(STATE.history.filter(h => h.envelope_id === envelopeId))
    .map(h => ({ ...h, date: normalizeDate(h.date) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Somme quotidienne de toutes les enveloppes → courbe de valeur NETTE
// Les charges (portées au niveau portfolio) sont déduites de valeur_actuelle
// pour éviter les chutes brutales quand une charge est saisie.
function globalHistory() {
  const totalCharges = STATE.charges.filter(c => c.actif !== false).reduce((s, c) => s + (Number(c.montant) || 0), 0);

  const byDate = {};
  dedupHistory(STATE.history).forEach(h => {
    const date = normalizeDate(h.date);
    if (!byDate[date]) byDate[date] = { date, valeur_investie: 0, valeur_actuelle: 0 };
    byDate[date].valeur_investie += Number(h.valeur_investie) || 0;
    byDate[date].valeur_actuelle += Number(h.valeur_actuelle) || 0;
  });

  return Object.values(byDate)
    .map(e => {
      const va = Math.max(0, e.valeur_actuelle - totalCharges); // valeur nette (courbe lissée)
      const pv = e.valeur_actuelle - e.valeur_investie;         // PV brute hors charges
      return {
        ...e,
        valeur_actuelle: va,
        pv_euros: pv,
        pv_pct: e.valeur_investie > 0
          ? ((pv / e.valeur_investie) * 100).toFixed(2)
          : 0,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Somme quotidienne des enveloppes d'un portfolio → courbe de valeur NETTE
function portfolioHistory(portfolioId) {
  const totalCharges = STATE.charges
    .filter(c => c.portfolio_id === portfolioId && c.actif !== false)
    .reduce((s, c) => s + (Number(c.montant) || 0), 0);

  const envIds = STATE.envelopes
    .filter(e => e.portfolio_id === portfolioId)
    .map(e => e.id);

  const byDate = {};
  dedupHistory(STATE.history.filter(h => envIds.includes(h.envelope_id))).forEach(h => {
    const date = normalizeDate(h.date);
    if (!byDate[date]) byDate[date] = { date, valeur_investie: 0, valeur_actuelle: 0 };
    byDate[date].valeur_investie += Number(h.valeur_investie) || 0;
    byDate[date].valeur_actuelle += Number(h.valeur_actuelle) || 0;
  });

  return Object.values(byDate)
    .map(e => {
      const va = Math.max(0, e.valeur_actuelle - totalCharges); // valeur nette (courbe lissée)
      const pv = e.valeur_actuelle - e.valeur_investie;         // PV brute hors charges
      return {
        ...e,
        valeur_actuelle: va,
        pv_euros: pv,
        pv_pct: e.valeur_investie > 0
          ? ((pv / e.valeur_investie) * 100).toFixed(2)
          : 0,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Filtre un tableau d'entrées selon la période sélectionnée
function filterByPeriod(entries, period) {
  if (!period || period === 'all') return entries;
  const now    = new Date();
  const cutoff = new Date(now);
  if (period === '1w')  cutoff.setDate(now.getDate() - 7);
  if (period === '1m')  cutoff.setMonth(now.getMonth() - 1);
  if (period === '3m')  cutoff.setMonth(now.getMonth() - 3);
  if (period === '6m')  cutoff.setMonth(now.getMonth() - 6);
  if (period === '1y')  cutoff.setFullYear(now.getFullYear() - 1);
  if (period === 'ytd') { cutoff.setMonth(0); cutoff.setDate(1); }
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  return entries.filter(e => e.date >= cutoffStr);
}

// ─── GRAPHIQUE SVG ────────────────────────────────────────────────────────────

// Formate une valeur pour les graduations de l'axe Y (compact, en €)
function fmtAxis(v) {
  if (Math.abs(v) >= 1_000_000) return (v / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M€';
  if (Math.abs(v) >= 1_000)     return (v / 1_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' k€';
  return Math.round(v).toLocaleString('fr-FR') + ' €';
}

// Formate une valeur d'axe Y en adaptant la précision au pas des graduations.
// Évite le problème "1,4 M€" sur toutes les lignes quand la plage est petite.
function fmtAxisSmart(v, tickStep) {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) {
    // M€ = précision de 100 k. Si le pas est plus fin, descendre en k€.
    if (tickStep < 100_000) {
      const kv = v / 1000;
      // Si le pas est < 1 k€, montrer 1 décimale en k€
      const decimals = tickStep < 1000 ? 1 : 0;
      return kv.toLocaleString('fr-FR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + ' k€';
    }
    return (v / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M€';
  }
  if (abs >= 1_000) {
    const decimals = tickStep < 1000 ? 1 : 0;
    return (v / 1000).toLocaleString('fr-FR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + ' k€';
  }
  return Math.round(v).toLocaleString('fr-FR') + ' €';
}

// Calcule un pas "propre" pour les graduations (ex: 500, 1000, 2500…)
function niceNumber(range, round) {
  if (!range) return 1;
  const exp  = Math.floor(Math.log10(range));
  const frac = range / Math.pow(10, exp);
  let nice;
  if (round) { nice = frac < 1.5 ? 1 : frac < 3 ? 2 : frac < 7 ? 5 : 10; }
  else       { nice = frac <= 1  ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10; }
  return nice * Math.pow(10, exp);
}

function svgLineChart(entries, { width = 600, height = 200, mini = false } = {}) {
  if (entries.length < 2) return '';

  const values = entries.map(e => Number(e.valeur_actuelle));
  const minV   = Math.min(...values);
  const maxV   = Math.max(...values);
  const isUp   = values[values.length - 1] >= values[0];
  const color  = isUp ? '#10b981' : '#ef4444';

  // ── Mode mini (sparkline) ─────────────────────────────────────────────────
  if (mini) {
    const range = maxV - minV || 1;
    const pad = 2, w = width - pad * 2, h = height - pad * 2;
    const pts = values.map((v, i) => {
      const x = pad + (i / Math.max(values.length - 1, 1)) * w;
      const y = pad + (1 - (v - minV) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return `
      <svg viewBox="0 0 ${width} ${height}" class="w-full h-full" preserveAspectRatio="none">
        <polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.5"
          stroke-linejoin="round" stroke-linecap="round"/>
      </svg>`;
  }

  // ── Graphique complet avec axes, graduations et points ───────────────────
  const padL = 72;  // espace pour labels Y
  const padR = 16;
  const padT = 14;
  const padB = 34;  // espace pour labels X
  const cw   = width  - padL - padR;
  const ch   = height - padT - padB;

  // Graduations Y : 4-5 niveaux "propres"
  const rawRange = maxV - minV;
  const tickStep = rawRange > 0
    ? niceNumber(rawRange / 4, false)
    : niceNumber((maxV || 1) / 4, false);
  const tickMin  = rawRange > 0
    ? Math.floor(minV / tickStep) * tickStep
    : Math.floor(maxV * 0.9 / tickStep) * tickStep;
  const tickMax  = rawRange > 0
    ? Math.ceil(maxV  / tickStep) * tickStep
    : Math.ceil(maxV  * 1.1 / tickStep) * tickStep;
  const totalRange = tickMax - tickMin || 1;

  const yTicks = [];
  for (let t = tickMin; t <= tickMax + tickStep * 0.01; t += tickStep) yTicks.push(t);

  const toX = i  => padL + (i / Math.max(values.length - 1, 1)) * cw;
  const toY = v  => padT + ch - ((v - tickMin) / totalRange) * ch;

  // Gridlines horizontales + labels Y (précision adaptative selon le pas)
  const gridLines = yTicks.map(t => {
    const y = toY(t).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${(padL + cw).toFixed(1)}" y2="${y}"
        stroke="#334155" stroke-width="1" stroke-dasharray="4,3"/>
      <text x="${(padL - 7).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle"
        fill="#94a3b8" font-size="11" font-family="system-ui,sans-serif" class="num">${fmtAxisSmart(t, tickStep)}</text>`;
  }).join('');

  // Labels X : max 7 étiquettes, bien réparties
  const maxXLabels = Math.min(7, entries.length);
  const xStep = entries.length <= maxXLabels ? 1 : Math.ceil((entries.length - 1) / (maxXLabels - 1));
  const xIndices = new Set([0, entries.length - 1]);
  for (let i = xStep; i < entries.length - 1; i += xStep) xIndices.add(i);

  const xLabels = [...xIndices].sort((a, b) => a - b).map(i => {
    const parts = (entries[i].date || '').split('-');
    const label = parts.length === 3
      ? `${parts[2]}/${parts[1]}/${parts[0].slice(2)}`
      : entries[i].date;
    return `<text x="${toX(i).toFixed(1)}" y="${(padT + ch + 22).toFixed(1)}"
      text-anchor="middle" fill="#64748b" font-size="10"
      font-family="system-ui,sans-serif">${label}</text>`;
  }).join('');

  // Courbe + aire de remplissage
  const pts     = values.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`);
  const polyPts = pts.join(' ');
  const baseY   = toY(tickMin).toFixed(1);
  const fillPts = `${toX(0).toFixed(1)},${baseY} ${polyPts} ${toX(values.length - 1).toFixed(1)},${baseY}`;

  // Points visuels (non-interactifs — les hit targets sont au-dessus)
  const visualDots = values.map((v, i) =>
    `<circle cx="${toX(i).toFixed(1)}" cy="${toY(v).toFixed(1)}" r="3.5"
      fill="${color}" stroke="#1e293b" stroke-width="1.5" pointer-events="none"/>`
  ).join('');

  // Zones de hit invisibles (rayon large pour faciliter le survol)
  const hitTargets = values.map((v, i) => {
    const e       = entries[i];
    const parts   = (e.date || '').split('-');
    const dateStr = parts.length === 3
      ? new Date(e.date + 'T00:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })
      : e.date;
    const pv      = Number(e.pv_euros);
    const pct     = Math.abs(Number(e.pv_pct)).toFixed(2);
    const pvFmt   = fmtRaw(Math.abs(Math.round(pv)));
    const sign    = pv >= 0 ? '+' : '−';
    const invest  = Number(e.valeur_investie) > 0 ? fmtRaw(Math.round(Number(e.valeur_investie))) : '';
    return `<circle cx="${toX(i).toFixed(1)}" cy="${toY(v).toFixed(1)}" r="14"
      fill="transparent" style="cursor:crosshair"
      data-date="${dateStr}" data-val="${fmtRaw(Math.round(v))}"
      data-invest="${invest}"
      data-pv="${sign}${pvFmt}" data-pct="${sign}${pct}%" data-up="${pv >= 0}"
      onmouseenter="showChartTip(event,this)"
      onmousemove="positionChartTip(event)"
      onmouseleave="hideChartTip()"/>`;
  }).join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="w-full" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="chart-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stop-color="${color}" stop-opacity="0.25"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${gridLines}
      <polygon points="${fillPts}" fill="url(#chart-grad)"/>
      <polyline points="${polyPts}" fill="none" stroke="${color}" stroke-width="2"
        stroke-linejoin="round" stroke-linecap="round"/>
      ${visualDots}
      ${hitTargets}
      ${xLabels}
    </svg>`;
}

// ─── TOOLTIP DU GRAPHIQUE ─────────────────────────────────────────────────────

function showChartTip(event, el) {
  let tip = document.getElementById('chart-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'chart-tip';
    tip.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;display:none';
    tip.className = 'bg-slate-700 border border-slate-500/60 rounded-lg px-3 py-2 text-xs shadow-2xl';
    document.body.appendChild(tip);
  }
  const d    = el.dataset;
  const isUp = d.up === 'true';
  tip.innerHTML = `
    <p class="text-slate-400 text-xs mb-1.5">${d.date}</p>
    <p class="text-white font-bold">${d.val}</p>
    ${d.invest ? `<p class="text-slate-500 text-xs">Investi : ${d.invest}</p>` : ''}
    <p class="${isUp ? 'text-emerald-400' : 'text-red-400'} text-xs mt-1">${d.pv} <span class="opacity-70">(${d.pct})</span></p>`;
  tip.style.display = 'block';
  positionChartTip(event);
}

function positionChartTip(event) {
  const tip = document.getElementById('chart-tip');
  if (!tip || tip.style.display === 'none') return;
  const gap = 16;
  let x = event.clientX + gap;
  let y = event.clientY - tip.offsetHeight / 2;
  if (x + tip.offsetWidth  > window.innerWidth  - 4) x = event.clientX - tip.offsetWidth  - gap;
  if (y < 4)                                          y = 4;
  if (y + tip.offsetHeight > window.innerHeight - 4)  y = window.innerHeight - tip.offsetHeight - 4;
  tip.style.left = x + 'px';
  tip.style.top  = y + 'px';
}

function hideChartTip() {
  const tip = document.getElementById('chart-tip');
  if (tip) tip.style.display = 'none';
}

// Mini sparkline affiché sur les pages portfolio / enveloppe
function historySparkline(entries, histHref) {
  if (entries.length < 2) return '';

  const first     = entries[0];
  const last      = entries[entries.length - 1];
  const change    = last.valeur_actuelle - first.valeur_actuelle;
  const changePct = first.valeur_actuelle > 0
    ? ((change / first.valeur_actuelle) * 100).toFixed(1)
    : 0;
  const isUp = change >= 0;

  return `
    <div class="bg-slate-800 rounded-xl p-4">
      <div class="flex items-center justify-between mb-2">
        <p class="text-slate-400 text-xs">Historique (${entries.length} entrée${entries.length > 1 ? 's' : ''})</p>
        <a href="${histHref}" onclick="navigate('${histHref}');return false;"
           class="text-blue-400 hover:text-blue-300 text-xs transition">Voir le détail →</a>
      </div>
      <div class="h-14 relative">
        ${svgLineChart(entries, { width: 600, height: 56, mini: true })}
      </div>
      <p class="text-xs mt-2 ${isUp ? 'text-emerald-400' : 'text-red-400'}">
        ${isUp ? '+' : ''}${fmt(change)} (${isUp ? '+' : ''}${changePct}%) sur ${entries.length} jour${entries.length > 1 ? 's' : ''}
      </p>
    </div>`;
}

// ─── PAGES HISTORIQUE ─────────────────────────────────────────────────────────

function setHistPeriod(period) {
  _histPeriod = period;
  render();
}

function periodFilter(active) {
  const periods = [
    { key: '1w',  label: '1S'  },
    { key: '1m',  label: '1M'  },
    { key: '3m',  label: '3M'  },
    { key: '6m',  label: '6M'  },
    { key: 'ytd', label: 'YTD' },
    { key: '1y',  label: '1A'  },
    { key: 'all', label: 'Tout'},
  ];
  return `
    <div class="flex gap-1 flex-wrap">
      ${periods.map(p => `
        <button onclick="setHistPeriod('${p.key}')"
          class="px-3 py-1 rounded-lg text-xs font-medium transition ${active === p.key
            ? 'bg-blue-600 text-white'
            : 'bg-slate-800 text-slate-400 hover:text-white'}">
          ${p.label}
        </button>`).join('')}
    </div>`;
}

function historyStatsCards(entries, liveTotal = null) {
  if (!entries.length) return '';
  const first     = entries[0];
  const last      = entries[entries.length - 1];
  const displayVal = liveTotal !== null ? liveTotal : last.valeur_actuelle;
  const change    = last.valeur_actuelle - first.valeur_actuelle;
  const changePct = first.valeur_actuelle > 0
    ? (change / first.valeur_actuelle) * 100 : 0;
  const maxVal    = Math.max(...entries.map(e => Number(e.valeur_actuelle)));
  const minVal    = Math.min(...entries.map(e => Number(e.valeur_actuelle)));

  // Rendement annualisé (affiché seulement si période ≥ 30 jours)
  const days = first.date && last.date
    ? (new Date(last.date) - new Date(first.date)) / 86400000 : 0;
  const annualizedPct = days >= 30 && first.valeur_actuelle > 0
    ? (Math.pow(1 + change / first.valeur_actuelle, 365 / days) - 1) * 100 : null;

  const posCls = change >= 0 ? 'text-emerald-400' : 'text-red-400';
  const subCls = change >= 0 ? 'text-emerald-600' : 'text-red-600';

  return `
    <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Valeur actuelle</p>
        <p class="text-white text-xl font-bold">${fmt(displayVal)}</p>
        <p class="text-slate-600 text-xs mt-1">${last.date ?? ''}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Variation période</p>
        <p class="text-xl font-bold ${posCls}">${change >= 0 ? '+' : ''}${fmt(Math.round(change))}</p>
        <p class="text-xs ${subCls} mt-0.5">sur ${days > 0 ? Math.round(days) + ' jours' : 'la période'}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Rendement période</p>
        <p class="text-xl font-bold ${posCls}">${change >= 0 ? '+' : ''}${changePct.toFixed(2)}%</p>
        ${annualizedPct !== null
          ? `<p class="text-xs ${subCls} mt-0.5">${annualizedPct >= 0 ? '+' : ''}${annualizedPct.toFixed(1)}% annualisé</p>`
          : `<p class="text-xs text-slate-600 mt-0.5">non annualisé</p>`}
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Plus haut</p>
        <p class="text-white text-xl font-bold">${fmt(maxVal)}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Plus bas</p>
        <p class="text-white text-xl font-bold">${fmt(minVal)}</p>
      </div>
    </div>`;
}

function historyTable(entries) {
  if (!entries.length) return `<p class="text-slate-500 text-sm py-4 text-center">Aucune donnée.</p>`;

  const rows = [...entries].reverse().map(h => {
    const pv  = Number(h.pv_euros);
    const pct = Number(h.pv_pct);
    return `
      <tr class="border-t border-slate-700 hover:bg-slate-750">
        <td class="py-3 px-4 text-slate-300 text-sm">${fmtDate(h.date)}</td>
        <td class="py-3 px-4 text-white font-medium">${fmt(h.valeur_actuelle)}</td>
        <td class="py-3 px-4 text-slate-400">${fmt(h.valeur_investie)}</td>
        <td class="py-3 px-4 ${pv >= 0 ? 'text-emerald-400' : 'text-red-400'}">${pv >= 0 ? '+' : ''}${fmt(pv)} (${pct >= 0 ? '+' : ''}${pct}%)</td>
      </tr>`;
  }).join('');

  return `
    <div class="bg-slate-800 rounded-xl overflow-hidden">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-slate-400 text-left">
            <th class="py-3 px-4">Date</th>
            <th class="py-3 px-4">Valeur</th>
            <th class="py-3 px-4">Investi</th>
            <th class="py-3 px-4">Plus-value</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// Contenu partagé entre les deux pages d'historique
function historyContent(allEntries, filtered, liveTotal = null) {
  if (!allEntries.length) return `
    <div class="bg-slate-800 rounded-xl p-10 text-center space-y-2">
      <p class="text-slate-300 font-medium">Aucune donnée historique disponible.</p>
      <p class="text-slate-500 text-sm">Lance <code class="bg-slate-700 px-1.5 py-0.5 rounded text-slate-400">takeDailySnapshot()</code> depuis l'éditeur AppScript, ou configure un déclencheur avec <code class="bg-slate-700 px-1.5 py-0.5 rounded text-slate-400">createDailyTrigger()</code>.</p>
    </div>`;

  return `
    <div class="flex items-center justify-between flex-wrap gap-3">
      ${periodFilter(_histPeriod)}
      <p class="text-slate-500 text-xs">${filtered.length} point${filtered.length > 1 ? 's' : ''}</p>
    </div>
    ${historyStatsCards(filtered, liveTotal)}
    <div class="bg-slate-800 rounded-xl p-4">
      ${svgLineChart(filtered, { width: 900, height: 240 })}
    </div>
    ${historyTable(filtered)}`;
}

function renderHistoryEnv(app, envelopeId) {
  const e = STATE.envelopes.find(x => x.id === envelopeId);
  if (!e) { navigate('#dashboard'); return; }
  const portfolio = STATE.portfolios.find(p => p.id === e.portfolio_id);

  const all      = envelopeHistory(envelopeId);
  const filtered = filterByPeriod(all, _histPeriod);
  const liveEnv  = envelopeStats(envelopeId).total;

  app.innerHTML = `
    ${navbar(`<a href="#envelope/${e.id}" class="text-slate-400 hover:text-white text-sm">← ${esc(e.nom)}</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 class="text-2xl font-bold text-white">${esc(e.nom)}</h1>
        <p class="text-slate-400 text-sm mt-1">Historique · <span class="capitalize">${e.type}</span> · ${esc(portfolio?.nom || '')}</p>
      </div>
      ${historyContent(all, filtered, liveEnv)}
    </div>`;
}

function renderHistoryPf(app, portfolioId) {
  const p = STATE.portfolios.find(x => x.id === portfolioId);
  if (!p) { navigate('#dashboard'); return; }

  const all      = portfolioHistory(portfolioId);
  const filtered = filterByPeriod(all, _histPeriod);
  const { total: livePfTotal, totalCharges: livePfCharges } = (() => {
    const s = portfolioStats(portfolioId);
    const charges = STATE.charges.filter(c => c.portfolio_id === portfolioId).reduce((a, c) => a + (Number(c.montant) || 0), 0);
    return { total: s.total - charges, totalCharges: charges };
  })();

  app.innerHTML = `
    ${navbar(`<a href="#portfolio/${p.id}" class="text-slate-400 hover:text-white text-sm">← ${esc(p.nom)}</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 class="text-2xl font-bold text-white">${esc(p.nom)}</h1>
        <p class="text-slate-400 text-sm mt-1">Historique de valeur du portfolio</p>
      </div>
      ${historyContent(all, filtered, livePfTotal)}
    </div>`;
}

function renderHistoryGlobal(app) {
  const all      = globalHistory();
  const filtered = filterByPeriod(all, _histPeriod);
  const gs       = globalStats();
  const liveNette = gs.total - gs.totalCharges;

  app.innerHTML = `
    ${navbar(`<a href="#dashboard" class="text-slate-400 hover:text-white text-sm">← Dashboard</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 class="text-lg sm:text-2xl font-bold text-white">Historique global</h1>
        <p class="text-slate-400 text-sm mt-1">Tous les portfolios confondus</p>
      </div>
      ${historyContent(all, filtered, liveNette)}
    </div>`;
}

// ─── FIRE / SIMULATION ────────────────────────────────────────────────────────

// Paramètres de simulation (persistés pendant la session)
let _fp = null;

// ─── PARAMÈTRES RENDEMENT ────────────────────────────────────────────────────
// Durée minimale d'historique (en mois) pour considérer le calcul comme fiable
function getMinHistoryMonths() { return Number(getUiPref('return_min_history_months', 6)); }
// Taux de rendement par défaut si l'historique est insuffisant (en %)
function getDefaultReturnRate()  { return Number(getUiPref('return_default_rate', 7)); }

// Calcule la durée en jours pour une enveloppe donnée.
// Priorité : date_ouverture de l'enveloppe → premier snapshot → 0
// Retourne { days, fromOpening }
function _envelopeDurationDays(envelope, histEntries) {
  if (envelope?.date_ouverture) {
    const days = (Date.now() - new Date(envelope.date_ouverture).getTime()) / 86400000;
    return { days: Math.max(1, days), fromOpening: true };
  }
  if (histEntries && histEntries.length >= 2) {
    const days = (new Date(histEntries[histEntries.length - 1].date) - new Date(histEntries[0].date)) / 86400000;
    return { days, fromOpening: false };
  }
  return { days: 0, fromOpening: false };
}

// Calcule le CAGR d'une enveloppe : { value, estimated, valeurActuelle }
// Utilisé pour la moyenne pondérée globale.
function _envelopeAnnualReturn(envelope) {
  const hist = envelopeHistory(envelope.id);
  const last = hist.length ? hist[hist.length - 1] : null;
  if (!last) return null;

  const totalReturn = Number(last.pv_pct) / 100;
  if (!isFinite(totalReturn) || totalReturn <= -1) return null;

  const valeurActuelle = Number(last.valeur_actuelle) || 0;
  const { days, fromOpening } = _envelopeDurationDays(envelope, hist);
  const minDays  = getMinHistoryMonths() * 30;
  const reliable = fromOpening || days >= minDays;

  if (!reliable) {
    return { value: Math.round(totalReturn * 1000) / 10, estimated: true, valeurActuelle };
  }
  const years      = Math.max(days, 1) / 365;
  const annualized = (Math.pow(1 + totalReturn, 1 / years) - 1) * 100;
  return { value: Math.round(annualized * 10) / 10, estimated: false, valeurActuelle };
}

// Calcule le rendement annualisé (CAGR) à partir d'un tableau d'entrées history.
// `dateOuverture` : date d'ouverture de l'enveloppe/périmètre concerné (string YYYY-MM-DD).
//   Si absent, cherche la plus ancienne parmi les enveloppes passées dans `envelopes` (ou toutes).
// Retourne { value: number|null, estimated: boolean }
function computeAnnualReturn(histEntries, dateOuverture = null) {
  if (!histEntries || !histEntries.length) return { value: null, estimated: false };
  const last        = histEntries[histEntries.length - 1];
  const totalReturn = Number(last.pv_pct) / 100;
  if (!isFinite(totalReturn) || totalReturn <= -1) return { value: null, estimated: false };

  let days, fromOpening;
  if (dateOuverture) {
    days        = (Date.now() - new Date(dateOuverture).getTime()) / 86400000;
    fromOpening = true;
  } else if (histEntries.length >= 2) {
    days        = (new Date(last.date) - new Date(histEntries[0].date)) / 86400000;
    fromOpening = false;
  } else {
    days = 0; fromOpening = false;
  }

  const minDays  = getMinHistoryMonths() * 30;
  const reliable = fromOpening || days >= minDays;
  if (!reliable) return { value: Math.round(totalReturn * 1000) / 10, estimated: true };

  const years      = Math.max(days, 1) / 365;
  const annualized = (Math.pow(1 + totalReturn, 1 / years) - 1) * 100;
  return { value: Math.round(annualized * 10) / 10, estimated: false };
}

// Moyenne pondérée des CAGR par enveloppe, filtrée sur un portfolio (ou globale si null).
// Retourne { value, estimated } pour compatibilité avec statCards.
function estimateAnnualReturnForEnvelopes(envelopes) {
  const results = envelopes
    .filter(e => !e.exclure_rendement)
    .map(e => _envelopeAnnualReturn(e)).filter(r => r !== null && r.value !== null);
  if (!results.length) return { value: getDefaultReturnRate(), estimated: true };

  const totalVal = results.reduce((s, r) => s + r.valeurActuelle, 0);
  const estimated = results.some(r => r.estimated);
  let value;
  if (totalVal <= 0) {
    value = results.reduce((s, r) => s + r.value, 0) / results.length;
  } else {
    value = results.reduce((s, r) => s + r.value * r.valeurActuelle, 0) / totalVal;
  }
  return { value: Math.max(0, Math.min(20, Math.round(value * 2) / 2)), estimated };
}

// Estime le rendement annuel net global — moyenne pondérée par valeur des CAGR par enveloppe.
// Retourne { value, estimated } pour compatibilité avec statCards.
function estimateAnnualReturn() {
  return estimateAnnualReturnForEnvelopes(STATE.envelopes.filter(e => e.actif !== false));
}

// ─── PROJECTION FIN D'ANNÉE (EOY) ────────────────────────────────────────────

// ═══════════════════════════════════════════════════════════════════════════════
// ORDRE DES BLOCS DU DASHBOARD
// ═══════════════════════════════════════════════════════════════════════════════

const DASH_ORDER_KEY = 'dashboard_block_order';
const DASH_BLOCKS_DEF = [
  { id: 'patrimoine_global', label: '🌍 Patrimoine global'   },
  { id: 'stats',       label: '📊 Patrimoine financier'      },
  { id: 'immo',        label: '🏠 Immobilier locatif'        },
  { id: 'residences',  label: '🏡 Résidences'                },
  { id: 'eoy',         label: '📅 Projection fin d\'année'   },
  { id: 'projections', label: '🎯 Simulations'               },
  { id: 'milestones',  label: '🏆 Jalons'                    },
  { id: 'fire',        label: '🔥 Simulation FIRE'           },
  { id: 'expenses',    label: '💰 Dépenses'                  },
];

function loadDashOrder() {
  const allIds = DASH_BLOCKS_DEF.map(b => b.id);
  const saved  = getUiPref(DASH_ORDER_KEY, null);
  if (!saved || !Array.isArray(saved)) return allIds;
  const filtered = saved.filter(id => allIds.includes(id));
  const missing  = allIds.filter(id => !filtered.includes(id));
  return [...filtered, ...missing];
}
function saveDashOrder(arr) { persistUiPref(DASH_ORDER_KEY, arr); }

function loadDashHidden() { return getUiPref('dash_blocks_hidden', []); }
function saveDashHidden(arr) { persistUiPref('dash_blocks_hidden', arr); }
function toggleDashBlockVisible(id) {
  const hidden = loadDashHidden();
  const idx = hidden.indexOf(id);
  if (idx >= 0) hidden.splice(idx, 1); else hidden.push(id);
  saveDashHidden(hidden);
  _renderDashOrderModal();
}

function openDashOrderModal() {
  let modal = document.getElementById('modal-dash-order');
  if (!modal) {
    modal = document.createElement('div');
    modal.id        = 'modal-dash-order';
    modal.className = 'fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4';
    modal.addEventListener('click', e => { if (e.target === modal) closeDashOrderModal(); });
    document.body.appendChild(modal);
  }
  modal.classList.remove('hidden');
  _renderDashOrderModal();
}

function closeDashOrderModal() {
  document.getElementById('modal-dash-order')?.classList.add('hidden');
}

function _renderDashOrderModal() {
  const modal = document.getElementById('modal-dash-order');
  if (!modal) return;
  const order  = loadDashOrder();
  const hidden = loadDashHidden();
  modal.innerHTML = `
    <div class="modal-box w-full max-w-sm" onclick="event.stopPropagation()">
      <h3 class="text-base font-bold text-white mb-1">⊞ Blocs du dashboard</h3>
      <p class="text-slate-500 text-xs mb-4">▲ ▼ pour réorganiser · 👁 pour afficher/masquer.</p>
      <div class="space-y-1.5 mb-5">
        ${order.map((id, i) => {
          const block   = DASH_BLOCKS_DEF.find(b => b.id === id);
          if (!block) return '';
          const visible = !hidden.includes(id);
          return `
            <div class="flex items-center gap-2 rounded-lg px-3 py-2.5 transition ${visible ? 'bg-slate-700/60' : 'bg-slate-800/40'}">
              <span class="text-slate-600 text-xs w-4 text-center select-none">${visible ? i + 1 : '—'}</span>
              <span class="flex-1 text-sm ${visible ? 'text-white' : 'text-slate-500 line-through'}">${block.label}</span>
              <button onclick="toggleDashBlockVisible('${id}')"
                class="p-1 rounded transition ${visible ? 'text-slate-300 hover:text-white hover:bg-slate-600' : 'text-slate-600 hover:text-slate-400 hover:bg-slate-700'}"
                title="${visible ? 'Masquer' : 'Afficher'}">
                ${visible
                  ? `<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.75"><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/><circle cx="12" cy="12" r="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`
                  : `<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.75"><path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.477 0-8.268-2.943-9.542-7a9.97 9.97 0 012.07-3.542M6.228 6.228A9.98 9.98 0 0112 5c4.478 0 8.268 2.943 9.542 7a9.98 9.98 0 01-4.512 5.5M6.228 6.228L3 3m3.228 3.228l3.65 3.65M17.772 17.772l3.228 3.228m-3.228-3.228l-3.65-3.65"/></svg>`}
              </button>
              <div class="flex gap-0.5">
                <button onclick="moveDashBlock('${id}',-1)"
                  class="px-1.5 py-0.5 rounded text-xs transition ${i === 0 ? 'text-slate-700 cursor-not-allowed' : 'text-slate-400 hover:text-white hover:bg-slate-600'}"
                  ${i === 0 ? 'disabled' : ''}>▲</button>
                <button onclick="moveDashBlock('${id}',1)"
                  class="px-1.5 py-0.5 rounded text-xs transition ${i === order.length - 1 ? 'text-slate-700 cursor-not-allowed' : 'text-slate-400 hover:text-white hover:bg-slate-600'}"
                  ${i === order.length - 1 ? 'disabled' : ''}>▼</button>
              </div>
            </div>`;
        }).join('')}
      </div>
      <div class="flex gap-3">
        <button onclick="applyDashOrder()" class="btn-primary flex-1">Appliquer</button>
        <button onclick="resetDashOrder()" class="btn-secondary text-xs">Réinitialiser</button>
        <button onclick="closeDashOrderModal()" class="btn-secondary flex-1">Fermer</button>
      </div>
    </div>`;
}

function moveDashBlock(id, dir) {
  const order  = loadDashOrder();
  const idx    = order.indexOf(id);
  const newIdx = idx + dir;
  if (idx < 0 || newIdx < 0 || newIdx >= order.length) return;
  [order[idx], order[newIdx]] = [order[newIdx], order[idx]];
  saveDashOrder(order);
  _renderDashOrderModal();
}

function applyDashOrder() {
  closeDashOrderModal();
  render();
}

function resetDashOrder() {
  saveDashOrder(DASH_BLOCKS_DEF.map(b => b.id));
  _renderDashOrderModal();
}

// ═══════════════════════════════════════════════════════════════════════════════
// SIMULATIONS PERSONNALISÉES
// ═══════════════════════════════════════════════════════════════════════════════

const PROJ_KEY  = 'portfolio_projections';
const MILE_KEY  = 'portfolio_milestones';
let _projEdit   = null;
let _mileEdit   = null;

function loadProjections() { return getUiPref(PROJ_KEY, []); }
function saveProjections(arr) { persistUiPref(PROJ_KEY, arr); }

function loadMilestones() { return getUiPref(MILE_KEY, []); }
function saveMilestones(arr) { persistUiPref(MILE_KEY, arr); }

// ── Calcul projection ─────────────────────────────────────────────────────────

function projCalc(sim) {
  const { total, totalCharges } = globalStats();
  const pv     = Math.max(0, total - totalCharges);
  const now    = new Date();
  const target = new Date(Number(sim.annee), 11, 31);
  const t      = Math.max(0, Math.round((target - now) / (1000 * 60 * 60 * 24 * 30.44)));
  const r      = (sim.rate || 0) / 100 / 12;
  const pmt    = Number(sim.pmt) || 0;
  const fv     = r === 0 ? pv + pmt * t : pv * Math.pow(1 + r, t) + pmt * (Math.pow(1 + r, t) - 1) / r;
  return { pv, fv: Math.round(fv), gain: Math.round(fv - pv), t };
}

// ── Rendu carte simulation ────────────────────────────────────────────────────

function moveProjSim(id, dir) {
  const sims = loadProjections();
  const idx  = sims.findIndex(s => s.id === id);
  const to   = idx + dir;
  if (to < 0 || to >= sims.length) return;
  [sims[idx], sims[to]] = [sims[to], sims[idx]];
  saveProjections(sims);
  setEl('proj-section', projBlock());
}

function projCard(sim) {
  const { pv, fv, gain, t } = projCalc(sim);
  const sims     = loadProjections();
  const idx      = sims.findIndex(s => s.id === sim.id);
  const isFirst  = idx === 0;
  const isLast   = idx === sims.length - 1;
  const gainPct  = pv > 0 ? ((gain / pv) * 100).toFixed(1) : '0.0';
  const gc       = gain >= 0 ? 'text-emerald-400' : 'text-red-400';
  const pmtLine  = sim.pmt > 0 ? ` · +${fmt(sim.pmt)}/mois` : '';
  const yearsLeft = Number(sim.annee) - new Date().getFullYear();
  const yLabel    = yearsLeft > 0 ? `dans ${yearsLeft} an${yearsLeft > 1 ? 's' : ''}` : 'cette année';
  return `
    <div class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition"
         data-proj-id="${sim.id}"
         draggable="true"
         ondragstart="projDragStart(event,'${sim.id}')"
         ondragend="projDragEnd(event)"
         ondragover="projDragOver(event,'${sim.id}')"
         ondragleave="projDragLeave(event)"
         ondrop="projDrop(event,'${sim.id}')">
      <div class="flex items-start justify-between mb-3">
        <p class="text-slate-400 text-xs">🎯 <span class="font-medium text-slate-300">${esc(sim.nom)}</span></p>
        <div class="flex items-center gap-0.5 flex-shrink-0 ml-2">
          <!-- Handle drag desktop -->
          <span class="hidden sm:flex w-6 h-8 items-center justify-center text-slate-600 hover:text-slate-400 cursor-grab active:cursor-grabbing transition select-none" title="Glisser pour réordonner">⠿</span>
          <!-- Flèches mobile -->
          <button onclick="moveProjSim('${sim.id}',-1)" class="sm:hidden w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:text-white hover:bg-slate-700 transition text-lg font-bold ${isFirst ? 'opacity-20 pointer-events-none' : ''}" title="Monter">↑</button>
          <button onclick="moveProjSim('${sim.id}',1)"  class="sm:hidden w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:text-white hover:bg-slate-700 transition text-lg font-bold ${isLast  ? 'opacity-20 pointer-events-none' : ''}" title="Descendre">↓</button>
        </div>
      </div>
      <div class="cursor-pointer" onclick="openProjModal('${sim.id}')">
        <div class="flex items-baseline justify-between gap-2">
          <p class="text-white text-2xl font-bold">${fmt(fv)}</p>
          <p class="text-slate-500 text-xs text-right flex-shrink-0">${sim.rate}%/an${pmtLine}</p>
        </div>
        <div class="flex items-baseline justify-between gap-2 mt-0.5">
          <p class="${gc} text-sm">${gain >= 0 ? '+' : ''}${fmt(gain)} <span class="text-xs opacity-70">(${gain >= 0 ? '+' : ''}${gainPct}%)</span></p>
          <p class="text-slate-600 text-xs text-right flex-shrink-0">Fin ${sim.annee} · ${yLabel}</p>
        </div>
      </div>
    </div>`;
}

let _projDragId = null;

function projDragStart(e, id) {
  _projDragId = id;
  e.dataTransfer.effectAllowed = 'move';
  setTimeout(() => e.target.closest('[data-proj-id]')?.classList.add('opacity-40'), 0);
}

function projDragEnd(e) {
  e.target.closest('[data-proj-id]')?.classList.remove('opacity-40');
  document.querySelectorAll('[data-proj-id]').forEach(el => el.classList.remove('border-blue-500', 'border-2'));
  _projDragId = null;
}

function projDragOver(e, id) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('[data-proj-id]').forEach(el => el.classList.remove('border-blue-500', 'border-2'));
  if (id !== _projDragId) {
    e.currentTarget.classList.add('border-blue-500', 'border-2');
  }
}

function projDragLeave(e) {
  e.currentTarget.classList.remove('border-blue-500', 'border-2');
}

function projDrop(e, targetId) {
  e.preventDefault();
  e.currentTarget.classList.remove('border-blue-500', 'border-2');
  if (!_projDragId || _projDragId === targetId) return;
  const sims    = loadProjections();
  const fromIdx = sims.findIndex(s => s.id === _projDragId);
  const toIdx   = sims.findIndex(s => s.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return;
  const [moved] = sims.splice(fromIdx, 1);
  sims.splice(toIdx, 0, moved);
  saveProjections(sims);
  setEl('proj-section', projBlock());
}

function projBlock() {
  const sims = loadProjections();
  const cards = sims.map(s => projCard(s)).join('');
  return `
    <div class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      ${cards}
    </div>`;
}

function openProjModal(id = null) {
  _projEdit = id;
  const sim = id ? loadProjections().find(s => s.id === id) : null;
  document.getElementById('proj-nom').value   = sim?.nom   || '';
  document.getElementById('proj-annee').value = sim?.annee || (new Date().getFullYear() + 5);
  document.getElementById('proj-rate').value  = sim?.rate  ?? estimateAnnualReturn().value;
  document.getElementById('proj-pmt').value   = sim?.pmt   || 0;
  document.getElementById('proj-delete-row')?.classList.toggle('hidden', !id);
  document.getElementById('modal-proj').classList.remove('hidden');
  refreshProjPreview();
  setTimeout(() => document.getElementById('proj-nom')?.focus(), 50);
}

function closeProjModal() {
  document.getElementById('modal-proj').classList.add('hidden');
  _projEdit = null;
}

function refreshProjPreview() {
  const rate  = parseFloat(document.getElementById('proj-rate')?.value) || 0;
  const pmt   = parseFloat(String(document.getElementById('proj-pmt')?.value || '').replace(',', '.')) || 0;
  const annee = parseInt(document.getElementById('proj-annee')?.value) || new Date().getFullYear() + 5;
  const { total, totalCharges } = globalStats();
  const pv     = Math.max(0, total - totalCharges);
  const target = new Date(annee, 11, 31);
  const t      = Math.max(0, Math.round((target - new Date()) / (1000 * 60 * 60 * 24 * 30.44)));
  const r      = rate / 100 / 12;
  const fv     = r === 0 ? pv + pmt * t : pv * Math.pow(1 + r, t) + pmt * (Math.pow(1 + r, t) - 1) / r;
  const gain   = fv - pv;
  const el = document.getElementById('proj-preview');
  if (el) el.innerHTML = `${fmt(Math.round(fv))} <span class="${gain >= 0 ? 'text-emerald-400' : 'text-red-400'} text-sm">(${gain >= 0 ? '+' : ''}${fmt(Math.round(gain))})</span>`;
  const tEl = document.getElementById('proj-months');
  if (tEl) tEl.textContent = `${t} mois jusqu'au 31 déc. ${annee}`;
}

function saveProjSim() {
  const nom   = document.getElementById('proj-nom')?.value.trim();
  const annee = parseInt(document.getElementById('proj-annee')?.value);
  const rate  = parseFloat(document.getElementById('proj-rate')?.value) || 0;
  const pmt   = parseFloat(String(document.getElementById('proj-pmt')?.value || '').replace(',', '.')) || 0;
  if (!nom) { alert('Le nom est obligatoire.'); return; }
  const sims = loadProjections();
  if (_projEdit) {
    const idx = sims.findIndex(s => s.id === _projEdit);
    if (idx !== -1) sims[idx] = { ...sims[idx], nom, annee, rate, pmt };
  } else {
    sims.push({ id: 'proj_' + Date.now(), nom, annee, rate, pmt });
  }
  saveProjections(sims);
  closeProjModal();
  setEl('proj-section', projBlock());
}

function deleteProjSim(id) {
  if (!confirm('Supprimer cette simulation ?')) return;
  saveProjections(loadProjections().filter(s => s.id !== id));
  setEl('proj-section', projBlock());
}

function modalProjection() {
  const cy = new Date().getFullYear();
  const yearOpts = Array.from({ length: 21 }, (_, i) => cy + i)
    .map(y => `<option value="${y}">${y}</option>`).join('');
  return `
    <div id="modal-proj" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeProjModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 class="text-lg font-bold text-white mb-4">🎯 Simulation</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Nom de la simulation *</label>
            <input id="proj-nom" type="text" placeholder="Ex : Retraite 2032, Appart 2028…"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Année cible</label>
            <select id="proj-annee" onchange="refreshProjPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              ${yearOpts}
            </select>
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Rendement annuel estimé (%)</label>
            <input id="proj-rate" type="number" step="0.1" min="0" max="100" oninput="refreshProjPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Versements mensuels (€)</label>
            <input id="proj-pmt" type="number" step="100" min="0" oninput="refreshProjPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div class="bg-slate-700/50 rounded-lg p-3 space-y-1">
            <p class="text-slate-400 text-xs">Projection calculée</p>
            <p id="proj-preview" class="text-white font-bold text-lg">—</p>
            <p id="proj-months" class="text-slate-600 text-xs">—</p>
          </div>
        </div>
        <div class="flex gap-3 mt-5">
          <button onclick="saveProjSim()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeProjModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="proj-delete-row" class="hidden mt-2">
          <button onclick="deleteProjSimFromModal()" class="w-full text-center text-red-400 hover:text-red-300 text-xs py-1.5 rounded hover:bg-slate-700 transition">
            🗑 Supprimer cette simulation
          </button>
        </div>
      </div>
    </div>`;
}

function deleteProjSimFromModal() {
  if (!_projEdit) return;
  if (!confirm('Supprimer cette simulation ?')) return;
  saveProjections(loadProjections().filter(s => s.id !== _projEdit));
  closeProjModal();
  setEl('proj-section', projBlock());
}

// ── Jalons (milestone gauge) ─────────────────────────────────────────────────

function milestoneGauge() {
  const miles   = loadMilestones().sort((a, b) => Number(a.valeur) - Number(b.valeur));
  const { total, totalCharges } = globalStats();
  const current = Math.max(0, total - totalCharges);

  if (!miles.length) return `
    <div class="bg-slate-800 rounded-xl p-6 text-center">
      <p class="text-3xl mb-2">🏆</p>
      <p class="text-slate-300 font-medium mb-1">Jalons de progression</p>
      <p class="text-slate-500 text-sm mb-4">Définissez des paliers de valeur et visualisez votre progression vers l'indépendance financière</p>
      <button onclick="openMilestoneModal()" class="btn-primary text-sm">+ Créer mon premier jalon</button>
    </div>`;

  const unlocked = miles.filter(m => current >= Number(m.valeur));
  const locked   = miles.filter(m => current < Number(m.valeur));
  const curLevel = unlocked[unlocked.length - 1] || null;
  const nxtLevel = locked[0] || null;

  // ── Frise complète ─────────────────────────────────────────────────────────
  // Échelle : de 0 jusqu'au dernier jalon (ou au-delà si current > tout)
  const maxVal   = Math.max(...miles.map(m => Number(m.valeur)), current) * 1.06;
  const curPct   = Math.min(97, (current / maxVal) * 100);

  // Chaque jalon : position + étiquette alternée (pair = bas, impair = haut)
  const markerHtml = miles.map((m, i) => {
    const val    = Number(m.valeur);
    const pct    = Math.min(97, (val / maxVal) * 100);
    const fire   = Math.round(val * Number(m.txRetrait || 4) / 100 / 12);
    const done   = current >= val;
    const isNext = m.id === nxtLevel?.id;
    const above  = i % 2 !== 0; // odd = au-dessus
    const dotColor = done ? '#10b981' : isNext ? '#3b82f6' : '#475569';
    const dotBorder = done ? '#34d399' : isNext ? '#93c5fd' : '#64748b';
    const txtColor  = done ? '#34d399' : isNext ? '#93c5fd' : '#64748b';
    const labelPos  = above
      ? `bottom:18px;`
      : `top:18px;`;
    return `
      <div style="position:absolute;left:${pct}%;top:50%;transform:translate(-50%,-50%);z-index:10">
        <div style="width:12px;height:12px;background:${dotColor};border:2px solid ${dotBorder};border-radius:50%;box-shadow:0 0 6px ${dotColor}55"></div>
        <div style="position:absolute;${labelPos}left:50%;transform:translateX(-50%);text-align:center;white-space:nowrap;pointer-events:none">
          <div style="font-size:10px;font-weight:600;color:${txtColor}">${done ? '✓ ' : isNext ? '→ ' : ''}${esc(m.nom)}</div>
          <div style="font-size:9px;color:#64748b">${fmt(val)}</div>
          <div style="font-size:9px;color:${txtColor}">+${fmt(fire)}/m</div>
        </div>
      </div>`;
  }).join('');

  const frise = `
    <div class="bg-slate-800 rounded-xl p-5">
      <div style="position:relative;margin:52px 8px 52px;height:8px">
        <!-- Piste -->
        <div style="position:absolute;inset:0;background:#334155;border-radius:4px"></div>
        <!-- Progression verte -->
        <div style="position:absolute;top:0;left:0;bottom:0;width:${curPct}%;background:linear-gradient(to right,#059669,#3b82f6);border-radius:4px"></div>
        <!-- Jalons -->
        ${markerHtml}
        <!-- Marqueur position actuelle -->
        <div style="position:absolute;left:${curPct}%;top:50%;transform:translate(-50%,-50%);z-index:20">
          <div style="width:18px;height:18px;background:white;border:3px solid #3b82f6;border-radius:50%;box-shadow:0 0 14px rgba(59,130,246,.7)"></div>
          <div style="position:absolute;bottom:24px;left:50%;transform:translateX(-50%);white-space:nowrap">
            <div style="background:#1d4ed8;color:white;font-size:11px;font-weight:700;padding:3px 8px;border-radius:5px">${fmt(Math.round(current))}</div>
            <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:5px solid #1d4ed8;margin:0 auto"></div>
          </div>
        </div>
      </div>
      <!-- Légende statut -->
      ${nxtLevel ? `
        <div class="flex items-center justify-between text-xs text-slate-500 mt-1">
          <span>${curLevel ? `🏅 Niveau actuel : <span class="text-emerald-400 font-medium">${esc(curLevel.nom)}</span>` : `🚀 En route vers le 1er jalon`}</span>
          <span>🎯 Prochain : <span class="text-blue-400 font-medium">${esc(nxtLevel.nom)}</span> — manque <span class="text-blue-300">${fmt(Math.round(Number(nxtLevel.valeur) - current))}</span></span>
        </div>` : `
        <div class="text-center text-xs text-emerald-400 mt-1">🎉 Tous les jalons atteints !</div>`}
    </div>`;

  // ── Cartes jalons (cliquables) ─────────────────────────────────────────────
  const mileCards = miles.map(m => {
    const val    = Number(m.valeur);
    const rate   = Number(m.txRetrait || 4);
    const fire   = Math.round(val * rate / 100 / 12);
    const done   = current >= val;
    const isNext = m.id === nxtLevel?.id;
    return `
      <div class="bg-slate-700/40 rounded-lg p-4 border cursor-pointer hover:bg-slate-700/60 transition
                  ${done ? 'border-emerald-500/40' : isNext ? 'border-blue-500/40' : 'border-slate-700'}"
           onclick="openMilestoneModal('${m.id}')">
        <div class="flex items-start justify-between">
          <div>
            <p class="text-xs font-semibold ${done ? 'text-emerald-400' : isNext ? 'text-blue-300' : 'text-slate-400'}">
              ${done ? '✅' : isNext ? '🎯' : '⬜'} ${esc(m.nom)}
            </p>
            <p class="text-white font-bold text-base mt-0.5">${fmt(val)}</p>
          </div>
          <div class="text-right">
            <p class="text-xs text-slate-500">${rate}% SWR</p>
            <p class="text-sm font-semibold ${done ? 'text-emerald-400' : isNext ? 'text-blue-300' : 'text-slate-500'}">+${fmt(fire)}/mois</p>
          </div>
        </div>
        ${done
          ? `<p class="text-xs text-emerald-500 mt-1.5">Atteint ✓</p>`
          : `<p class="text-xs text-slate-500 mt-1.5">Manque : <span class="${isNext ? 'text-blue-400' : 'text-slate-400'} font-medium">${fmt(Math.round(val - current))}</span></p>`}
      </div>`;
  }).join('');

  return `
    <div class="space-y-4">
      ${frise}
      <div class="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        ${mileCards}
      </div>
    </div>`;
}

function openMilestoneModal(id = null) {
  _mileEdit = id;
  const m = id ? loadMilestones().find(x => x.id === id) : null;
  document.getElementById('mile-nom').value      = m?.nom      || '';
  document.getElementById('mile-valeur').value   = m?.valeur   || '';
  document.getElementById('mile-retrait').value  = m?.txRetrait ?? 4;
  document.getElementById('mile-delete-row')?.classList.toggle('hidden', !id);
  document.getElementById('modal-milestone').classList.remove('hidden');
  refreshMilePreview();
  setTimeout(() => document.getElementById('mile-nom')?.focus(), 50);
}

function closeMilestoneModal() {
  document.getElementById('modal-milestone').classList.add('hidden');
  _mileEdit = null;
}

function refreshMilePreview() {
  const val  = parseFloat(document.getElementById('mile-valeur')?.value) || 0;
  const rate = parseFloat(document.getElementById('mile-retrait')?.value) || 4;
  const fire = Math.round(val * rate / 100 / 12);
  const el   = document.getElementById('mile-preview');
  if (el) el.innerHTML = val > 0 ? `FIRE : +${fmt(fire)}/mois (${rate}% SWR)` : '—';
}

function saveMilestone() {
  const nom      = document.getElementById('mile-nom')?.value.trim();
  const valeur   = parseFloat(document.getElementById('mile-valeur')?.value) || 0;
  const txRetrait = parseFloat(document.getElementById('mile-retrait')?.value) || 4;
  if (!nom || !valeur) { alert('Nom et valeur sont obligatoires.'); return; }
  const miles = loadMilestones();
  if (_mileEdit) {
    const idx = miles.findIndex(m => m.id === _mileEdit);
    if (idx !== -1) miles[idx] = { ...miles[idx], nom, valeur, txRetrait };
  } else {
    miles.push({ id: 'mile_' + Date.now(), nom, valeur, txRetrait });
  }
  saveMilestones(miles);
  closeMilestoneModal();
  setEl('milestone-section', milestoneGauge());
}

function deleteMilestone(id) {
  if (!confirm('Supprimer ce jalon ?')) return;
  saveMilestones(loadMilestones().filter(m => m.id !== id));
  setEl('milestone-section', milestoneGauge());
}

function modalMilestone() {
  return `
    <div id="modal-milestone" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeMilestoneModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 class="text-lg font-bold text-white mb-4">🏆 Jalon</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Nom du jalon *</label>
            <input id="mile-nom" type="text" placeholder="Ex : 100k Club, Mi-chemin FIRE…"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Valeur cible (€) *</label>
            <input id="mile-valeur" type="number" step="1000" min="0" oninput="refreshMilePreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Taux de retrait SWR (%)</label>
            <input id="mile-retrait" type="number" step="0.1" min="1" max="10" oninput="refreshMilePreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            <p class="text-slate-600 text-xs mt-1">Règle des 4% recommandée. Revenu FIRE = valeur × taux ÷ 12</p>
          </div>
          <div class="bg-slate-700/50 rounded-lg px-3 py-2">
            <p id="mile-preview" class="text-emerald-400 font-semibold text-sm">—</p>
          </div>
        </div>
        <div class="flex gap-3 mt-5">
          <button onclick="saveMilestone()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeMilestoneModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="mile-delete-row" class="hidden mt-2">
          <button onclick="deleteMilestoneFromModal()" class="w-full text-center text-red-400 hover:text-red-300 text-xs py-1.5 rounded hover:bg-slate-700 transition">
            🗑 Supprimer ce jalon
          </button>
        </div>
      </div>
    </div>`;
}

function deleteMilestoneFromModal() {
  if (!_mileEdit) return;
  if (!confirm('Supprimer ce jalon ?')) return;
  saveMilestones(loadMilestones().filter(m => m.id !== _mileEdit));
  closeMilestoneModal();
  setEl('milestone-section', milestoneGauge());
}

const EOY_KEY = 'eoy_forecast';
let _eoy = { rate: null, pmt: 0 };

function _eoyInit() {
  const saved = getUiPref(EOY_KEY, null);
  if (saved) _eoy = { ..._eoy, ...saved };
  if (_eoy.rate === null) _eoy.rate = estimateAnnualReturn().value;
}

function _eoySave() {
  persistUiPref(EOY_KEY, _eoy);
}

function eoyCalc() {
  _eoyInit();
  const { total, totalCharges } = globalStats();
  const pv  = Math.max(0, total - totalCharges);
  const now = new Date();
  const t   = 12 - (now.getMonth() + 1); // mois restants après le mois courant
  const r   = (_eoy.rate || 0) / 100 / 12;
  const pmt = _eoy.pmt || 0;
  const eoy = r === 0
    ? pv + pmt * t
    : pv * Math.pow(1 + r, t) + pmt * (Math.pow(1 + r, t) - 1) / r;
  return { pv, eoy: Math.round(eoy), gain: Math.round(eoy - pv), t };
}

function eoyCard() {
  const { pv, eoy, gain, t } = eoyCalc();
  const gainPct   = pv > 0 ? ((gain / pv) * 100).toFixed(1) : '0.0';
  const gainColor = gain >= 0 ? 'text-emerald-400' : 'text-red-400';
  const pmtLine   = _eoy.pmt > 0 ? ` · +${fmt(_eoy.pmt)}/mois` : '';
  return `
    <div class="bg-slate-800 rounded-xl p-5 cursor-pointer hover:bg-slate-750 transition" onclick="openEoyModal()">
      <div class="flex items-start justify-between">
        <div>
          <p class="text-slate-400 text-xs mb-1">Valeur estimée au 31 déc.</p>
          <p class="text-white text-2xl font-bold">${fmt(eoy)}</p>
          <p class="${gainColor} text-sm mt-1">${gain >= 0 ? '+' : ''}${fmt(gain)} <span class="text-xs">(${gain >= 0 ? '+' : ''}${gainPct}%)</span></p>
        </div>
        <div class="text-right flex-shrink-0 ml-4">
          <p class="text-slate-500 text-xs">${_eoy.rate}%/an${pmtLine}</p>
          <p class="text-slate-600 text-xs mt-0.5">${t} mois restants</p>
        </div>
      </div>
    </div>`;
}

function openEoyModal() {
  _eoyInit();
  document.getElementById('eoy-rate').value = _eoy.rate;
  document.getElementById('eoy-pmt').value  = _eoy.pmt;
  document.getElementById('modal-eoy').classList.remove('hidden');
  refreshEoyPreview();
}

function closeEoyModal() {
  document.getElementById('modal-eoy').classList.add('hidden');
}

function refreshEoyPreview() {
  const rate = parseFloat(document.getElementById('eoy-rate').value) || 0;
  const pmt  = parseFloat(String(document.getElementById('eoy-pmt').value).replace(',', '.')) || 0;
  const { total, totalCharges } = globalStats();
  const pv   = Math.max(0, total - totalCharges);
  const t    = 12 - (new Date().getMonth() + 1);
  const r    = rate / 100 / 12;
  const eoy  = r === 0 ? pv + pmt * t : pv * Math.pow(1 + r, t) + pmt * (Math.pow(1 + r, t) - 1) / r;
  const gain = eoy - pv;
  const el   = document.getElementById('eoy-preview');
  if (el) el.innerHTML = `${fmt(Math.round(eoy))} <span class="${gain >= 0 ? 'text-emerald-400' : 'text-red-400'} text-sm">(${gain >= 0 ? '+' : ''}${fmt(Math.round(gain))})</span>`;
}

function saveEoy() {
  _eoy.rate = parseFloat(document.getElementById('eoy-rate').value) || 0;
  _eoy.pmt  = parseFloat(String(document.getElementById('eoy-pmt').value).replace(',', '.')) || 0;
  _eoySave();
  closeEoyModal();
  setEl('eoy-card-wrapper', eoyCard());
}

function modalEoy() {
  return `
    <div id="modal-eoy" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeEoyModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 class="text-lg font-bold text-white mb-4">📅 Projection fin d'année</h3>
        <div class="space-y-4">
          <div>
            <label class="block text-slate-400 text-sm mb-1">Rendement annuel estimé (%)</label>
            <input id="eoy-rate" type="number" step="0.1" min="0" max="100" oninput="refreshEoyPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-sm mb-1">Versements mensuels jusqu'en décembre (€)</label>
            <input id="eoy-pmt" type="number" step="100" min="0" oninput="refreshEoyPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div class="bg-slate-700/50 rounded-lg p-3">
            <p class="text-slate-400 text-xs mb-1">Projection calculée</p>
            <p id="eoy-preview" class="text-white font-bold text-lg">—</p>
          </div>
        </div>
        <div class="flex gap-3 mt-6">
          <button onclick="saveEoy()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeEoyModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
      </div>
    </div>`;
}

function _fpInit() {
  const { total, totalCharges } = globalStats();
  const capital          = Math.max(0, Math.round(total - totalCharges)); // valeur nette
  const defaultRendement = estimateAnnualReturn().value;

  if (!_fp) {
    const saved = STATE.fire_profile && STATE.fire_profile[0];
    if (saved && saved.rendement != null) {
      // Charger le profil sauvegardé depuis Google Sheets
      _fp = {
        capital,
        rendement:     Number(saved.rendement)     || defaultRendement,
        inflation:     Number(saved.inflation)     || 2,
        duree:         Number(saved.duree)         || 30,
        versement:     Number(saved.versement)     || 500,
        depenses:      Number(saved.depenses)      || 2000,
        swr:           Number(saved.swr)           || 4,
        dwzMode:       saved.dwzMode === true || saved.dwzMode === 'TRUE',
        dureeFire:     Number(saved.dureeFire)     || 30,
        dwzTargetAge:  Number(saved.dwzTargetAge)  || 90,
        reserveFinale: Number(saved.reserveFinale) || 0,
        depart:        Number(saved.depart)        || 0,
        age:           Number(saved.age)           || 39,
      };
    } else {
      // Aucun profil sauvegardé — valeurs par défaut
      _fp = { capital, rendement: defaultRendement, inflation: 2, duree: 30, versement: 500,
              depenses: 2000, swr: 4, dwzMode: false, dureeFire: 30, dwzTargetAge: 90,
              reserveFinale: 0, depart: 0, age: 39 };
    }
  } else {
    _fp.capital = capital; // Synchronise valeur nette depuis le portfolio
  }
}

// ─── SAUVEGARDE DIFFÉRÉE DU PROFIL FIRE ──────────────────────────────────────
// Déclenché à chaque modification d'un paramètre FIRE.
// Debounce 2 s pour éviter de spammer l'API sur chaque glissement de slider.

let _fpSaveTimer = null;

function _scheduleSave() {
  if (!_fp) return;
  if (_fpSaveTimer) clearTimeout(_fpSaveTimer);
  _fpSaveTimer = setTimeout(() => {
    STATE.fire_profile = [{ ..._fp }];
    autoSaveToFile();
  }, 2000);
}

// ─── CARTES FIRE DU DASHBOARD ─────────────────────────────────────────────────
// Affiche deux aperçus rapides (FIRE classique + Die with Zero) sur le dashboard.
// Simule les deux modes à partir du profil courant sans modifier _fp.

function fireDashboardCards() {
  _fpInit(); // s'assure que _fp est initialisé

  const curYear  = new Date().getFullYear();
  const savedDwz = _fp.dwzMode;

  // Simulation FIRE classique
  _fp.dwzMode = false;
  const { data: cData, fireYear: cFireYear } = runFireSimulation();

  // Simulation Die with Zero
  _fp.dwzMode = true;
  const { data: dData, fireYear: dFireYear } = runFireSimulation();

  _fp.dwzMode = savedDwz; // restaurer le mode d'origine

  // Calcul des retraits à l'année FIRE
  const cFire     = cFireYear ? cData.find(d => d.year === cFireYear) : null;
  const cRetAnnuel  = cFire ? Math.round(cFire.yearStart * _fp.swr / 100) : 0;
  const cRetMensuel = Math.round(cRetAnnuel / 12);

  const dFire       = dFireYear ? dData.find(d => d.year === dFireYear) : null;
  const dRetMensuel = dFire ? Math.round(dFire.withdrawal / 12) : 0;

  const classicCard = `
    <a href="#fire" onclick="navigate('#fire');return false;"
      class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer block">
      <div class="flex items-center gap-2 mb-3">
        <span class="text-xl leading-none">🔥</span>
        <p class="text-slate-400 text-xs font-semibold uppercase tracking-wider">FIRE Classique · SWR ${_fp.swr}%</p>
      </div>
      ${cFireYear
        ? `<p class="text-amber-400 text-xl sm:text-2xl font-bold leading-tight break-all">
             ${fmt(cRetMensuel)}<span class="text-slate-500 text-sm font-normal">/mois</span>
           </p>
           <p class="text-slate-400 text-sm mt-1">
             ${fmt(cRetAnnuel)}<span class="text-slate-500">/an</span>
           </p>
           <p class="text-slate-600 text-xs mt-3">
             🔥 ${cFire ? cFire.age + ' ans' : 'An ' + cFireYear} <span class="text-slate-700">(${curYear + cFireYear})</span>
             · Objectif : ${fmt(_fp.depenses)}/mois
           </p>`
        : `<p class="text-slate-400 font-semibold">Non atteint sur ${_fp.duree} ans</p>
           <p class="text-slate-600 text-xs mt-1">↑ versements ou durée de simulation</p>`}
    </a>`;

  const dwzCard = `
    <a href="#fire" onclick="navigate('#fire');return false;"
      class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer block">
      <div class="flex items-center gap-2 mb-3">
        <span class="text-xl leading-none">💀</span>
        <p class="text-slate-400 text-xs font-semibold uppercase tracking-wider">Die with Zero · ${_fp.dureeFire} ans</p>
      </div>
      ${dFireYear
        ? `<p class="text-orange-400 text-xl sm:text-2xl font-bold leading-tight break-all">
             ${fmt(dRetMensuel)}<span class="text-slate-500 text-sm font-normal">/mois</span>
           </p>
           <p class="text-slate-400 text-sm mt-1">
             ${fmt(dRetMensuel * 12)}<span class="text-slate-500">/an</span>
           </p>
           <p class="text-slate-600 text-xs mt-3">
             💀 ${dFire ? dFire.age + ' ans' : 'An ' + dFireYear} <span class="text-slate-700">(${curYear + dFireYear})</span>
             · Objectif : ${fmt(_fp.depenses)}/mois
           </p>`
        : `<p class="text-slate-400 font-semibold">Non atteint sur ${_fp.duree} ans</p>
           <p class="text-slate-600 text-xs mt-1">↑ versements ou durée de simulation</p>`}
    </a>`;

  // Carte VPW — calcul local
  _vpwInit();
  const vpwResult  = vpwCurrentResult();
  const vpwActive  = vpwResult && vpwResult.monthlyWithdrawal > 0;
  const vpwPctDisp = vpwActive ? (vpwResult.vpwFactor * 100).toFixed(2) : null;
  const vpwCard = vpwActive ? `
    <a href="#fire" onclick="navigate('#fire');return false;"
      class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer block">
      <div class="flex items-center gap-2 mb-3">
        <span class="text-xl leading-none">📊</span>
        <p class="text-slate-400 text-xs font-semibold uppercase tracking-wider">VPW · ${vpwPctDisp}%</p>
      </div>
      <p class="text-purple-400 text-xl sm:text-2xl font-bold leading-tight break-all">
        ${fmt(Math.round(vpwResult.monthlyWithdrawal))}<span class="text-slate-500 text-sm font-normal">/mois</span>
      </p>
      <p class="text-slate-400 text-sm mt-1">
        ${fmt(Math.round(vpwResult.annualWithdrawal))}<span class="text-slate-500">/an</span>
      </p>
      <p class="text-slate-600 text-xs mt-3">
        Épuisement à ${_vpwParams.targetAge} ans · rendement ${_vpwParams.rendement}%
        ${vpwResult.totalFutureIncomesPV > 0 ? `· PV revenus : ${fmt(Math.round(vpwResult.totalFutureIncomesPV))}` : ''}
      </p>
    </a>` : '';

  const hasVpw   = !!(vpwCard);
  const gridCols = hasVpw ? 'sm:grid-cols-3' : 'sm:grid-cols-2';
  return `<div class="grid grid-cols-1 ${gridCols} gap-4">${classicCard}${dwzCard}${vpwCard}</div>`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// VPW — Variable Percentage Withdrawal (calcul local)
// ═══════════════════════════════════════════════════════════════════════════════

const VPW_KEY = 'fire_vpw_params';
let _vpwParams = null; // { age, targetAge, rendement, futureIncomes[] }

function _vpwInit() {
  if (_vpwParams) return;
  const saved = getUiPref(VPW_KEY, null);
  _vpwParams = saved || { age: 39, targetAge: 85, rendement: 5, futureIncomes: [] };
}

function _vpwSave() {
  persistUiPref(VPW_KEY, _vpwParams);
  autoSaveToFile();
}

function calculateVPW(portfolioValue, age, targetAge, r, futureIncomes = []) {
  const n = targetAge - age;
  if (n <= 0) return { vpwFactor: 1, annualWithdrawal: portfolioValue, monthlyWithdrawal: portfolioValue / 12, adjustedPortfolio: portfolioValue, totalFutureIncomesPV: 0 };

  // PV des revenus futurs
  const totalPV = futureIncomes.reduce((sum, inc) => {
    const nDebut   = inc.startAge - age;
    const nFin     = (inc.endAge || targetAge) - age;
    const duration = nFin - nDebut;
    if (duration <= 0 || nDebut < 0) return sum;
    const pvAtStart = r === 0 ? inc.annualAmount * duration : inc.annualAmount * (1 - Math.pow(1 + r, -duration)) / r;
    return sum + pvAtStart * Math.pow(1 + r, -nDebut);
  }, 0);

  const adjustedPortfolio = Math.max(0, portfolioValue - totalPV);
  const vpwFactor = r === 0 ? 1 / n : r / (1 - Math.pow(1 + r, -n));
  const annualWithdrawal  = adjustedPortfolio * vpwFactor;

  return { vpwFactor, annualWithdrawal, monthlyWithdrawal: annualWithdrawal / 12, adjustedPortfolio, totalFutureIncomesPV: totalPV };
}

function projectVPW() {
  _vpwInit();
  if (!_fp) return [];
  const age = _fp.age || 30;
  const { targetAge, rendement, futureIncomes } = _vpwParams;
  const r = rendement / 100;
  let portfolio = _fp.capital;
  const rows = [];

  for (let a = age; a < targetAge; a++) {
    const n = targetAge - a;
    const totalPV = futureIncomes.reduce((sum, inc) => {
      if (inc.startAge <= a) return sum;
      const nDebut   = inc.startAge - a;
      const nFin     = (inc.endAge || targetAge) - a;
      const duration = nFin - nDebut;
      if (duration <= 0) return sum;
      const pvAtStart = r === 0 ? inc.annualAmount * duration : inc.annualAmount * (1 - Math.pow(1 + r, -duration)) / r;
      return sum + pvAtStart * Math.pow(1 + r, -nDebut);
    }, 0);

    const adjustedPortfolio = Math.max(0, portfolio - totalPV);
    const vpwFactor = r === 0 ? 1 / n : r / (1 - Math.pow(1 + r, -n));
    let withdrawal  = adjustedPortfolio * vpwFactor;
    withdrawal = Math.min(withdrawal, portfolio);

    const incomeThisYear = futureIncomes.reduce((sum, inc) => {
      if (a >= inc.startAge && a < (inc.endAge || targetAge)) return sum + inc.annualAmount;
      return sum;
    }, 0);

    rows.push({
      age: a,
      year: new Date().getFullYear() + (a - age),
      portfolio:         Math.round(portfolio),
      totalFutureIncomesPV: Math.round(totalPV),
      adjustedPortfolio: Math.round(adjustedPortfolio),
      vpwPct:            +(vpwFactor * 100).toFixed(2),
      withdrawal:        Math.round(withdrawal),
      monthlyWithdrawal: Math.round(withdrawal / 12),
      incomeThisYear:    Math.round(incomeThisYear),
      totalIncome:       Math.round(withdrawal + incomeThisYear),
    });

    portfolio = Math.max(0, (portfolio - withdrawal) * (1 + r));
    if (portfolio <= 0) break;
  }
  return rows;
}

function vpwCurrentResult() {
  _vpwInit();
  if (!_fp) return null;
  const { targetAge, rendement, futureIncomes } = _vpwParams;
  return calculateVPW(_fp.capital, _fp.age || 30, targetAge, rendement / 100, futureIncomes);
}

// ── Panneau paramètres VPW ─────────────────────────────────────────────────────

function fireVpwParamsPanel() {
  _vpwInit();
  const vp = _vpwParams;
  const incomeRows = (vp.futureIncomes || []).map((inc, i) => `
    <div class="flex items-center justify-between py-1 border-b border-slate-700/50 last:border-0">
      <div class="min-w-0">
        <p class="text-slate-300 text-xs font-medium truncate">${esc(inc.label || '—')}</p>
        <p class="text-slate-500 text-xs">${fmt(inc.annualAmount / 12)}/mois · ${inc.startAge}→${inc.endAge || vp.targetAge} ans</p>
      </div>
      <button onclick="_vpwDeleteIncome(${i})" class="text-slate-600 hover:text-red-400 text-xs ml-2 flex-shrink-0">✕</button>
    </div>`).join('');

  const content = `
    <div>
      <label class="label">Âge cible</label>
      <input type="number" id="vpw-target" value="${vp.targetAge}" min="50" max="120" step="1" class="input"
        oninput="_vpwParams.targetAge=+this.value;_vpwSave();refreshVpw()">
      <p class="text-slate-600 text-xs mt-1">Âge actuel défini dans FIRE Classique (${_fp.age} ans)</p>
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Rendement attendu</label>
        <span id="vpw-r-lbl" class="text-purple-400 text-xs font-bold">${vp.rendement}%</span>
      </div>
      <input type="range" value="${vp.rendement}" min="0" max="15" step="0.5"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-purple-500"
        oninput="_vpwParams.rendement=+this.value;document.getElementById('vpw-r-lbl').textContent=this.value+'%';_vpwSave();refreshVpw()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>0%</span><span>15%</span></div>
    </div>
    <div>
      <p class="text-slate-400 text-xs font-medium mb-2">Revenus futurs (retraite, loyers…)</p>
      <div id="vpw-incomes-list" class="mb-2">${incomeRows || '<p class="text-slate-600 text-xs">Aucun revenu futur configuré.</p>'}</div>
      <div class="space-y-2 bg-slate-700/30 rounded-lg p-3">
        <input type="text" id="vpw-inc-label" placeholder="Retraite française, Loyers…" class="input text-xs" />
        <div class="grid grid-cols-2 gap-2">
          <input type="number" id="vpw-inc-amount" placeholder="Montant/mois (€)" min="0" step="50" class="input text-xs" />
          <div class="grid grid-cols-2 gap-1">
            <input type="number" id="vpw-inc-start" placeholder="Âge début" min="0" max="120" step="1" class="input text-xs" />
            <input type="number" id="vpw-inc-end" placeholder="Âge fin" min="0" max="120" step="1" class="input text-xs" />
          </div>
        </div>
        <button onclick="_vpwAddIncome()" class="btn-secondary w-full text-xs py-1.5">+ Ajouter revenu futur</button>
      </div>
    </div>`;

  return _fireSection('vpw', '📊 VPW', 'text-purple-400', false, content);
}

function _vpwAddIncome() {
  _vpwInit();
  const label  = document.getElementById('vpw-inc-label')?.value.trim();
  const amount = parseFloat(document.getElementById('vpw-inc-amount')?.value) || 0;
  const start  = parseInt(document.getElementById('vpw-inc-start')?.value) || 0;
  const end    = parseInt(document.getElementById('vpw-inc-end')?.value) || 0;
  if (!label || !amount || !start) { alert('Remplis au minimum le nom, le montant et l\'âge de début.'); return; }
  _vpwParams.futureIncomes = _vpwParams.futureIncomes || [];
  _vpwParams.futureIncomes.push({ label, annualAmount: amount * 12, startAge: start, endAge: end || _vpwParams.targetAge });
  _vpwSave();
  refreshVpw();
  // Reset champs
  ['vpw-inc-label','vpw-inc-amount','vpw-inc-start','vpw-inc-end'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
}

function _vpwDeleteIncome(idx) {
  _vpwInit();
  _vpwParams.futureIncomes.splice(idx, 1);
  _vpwSave();
  refreshVpw();
}

// ── Carte et tableau résultats VPW ─────────────────────────────────────────────

function fireVpwCard() {
  _vpwInit();
  if (!_fp) return '';
  const v     = vpwCurrentResult();
  if (!v)     return '';
  const cible = _fp.depenses || 0;
  const retOk = cible > 0 && v.monthlyWithdrawal >= cible;
  const rows  = projectVPW();
  const last  = rows[rows.length - 1];

  const tableRows = rows.map(r => `
    <tr class="border-b border-slate-700/40 text-xs">
      <td class="py-1.5 px-3 text-slate-400">${r.age} ans (${r.year})</td>
      <td class="py-1.5 px-3 text-right text-slate-300">${fmt(r.portfolio)}</td>
      <td class="py-1.5 px-3 text-right text-purple-400">${fmt(r.monthlyWithdrawal)}/mois</td>
      <td class="py-1.5 px-3 text-right text-slate-500">${r.vpwPct}%</td>
      ${_vpwParams.futureIncomes.length ? `<td class="py-1.5 px-3 text-right text-emerald-400">${r.incomeThisYear > 0 ? fmt(r.incomeThisYear / 12) + '/mois' : '—'}</td>` : ''}
    </tr>`).join('');

  return `
    <div class="bg-slate-800 rounded-xl p-5 border border-purple-500/20">
      <div class="flex items-center gap-2 mb-4">
        <span class="text-xl leading-none">📊</span>
        <div>
          <p class="text-white text-sm font-semibold">VPW — Variable Percentage Withdrawal</p>
          <p class="text-slate-500 text-xs">De ${_fp.age || 30} à ${_vpwParams.targetAge} ans · rendement ${_vpwParams.rendement}%</p>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div>
          <p class="text-slate-500 text-xs mb-1">Retrait mensuel actuel</p>
          <p class="${retOk ? 'text-emerald-400' : 'text-purple-400'} text-xl font-bold">${fmt(Math.round(v.monthlyWithdrawal))}<span class="text-slate-500 text-xs font-normal">/mois</span></p>
          ${cible > 0 ? `<p class="text-slate-600 text-xs mt-0.5">${retOk ? '✓ Objectif atteint' : fmt(Math.round(cible - v.monthlyWithdrawal)) + ' sous objectif'}</p>` : ''}
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Facteur VPW</p>
          <p class="text-slate-300 text-xl font-bold">${(v.vpwFactor * 100).toFixed(2)}%</p>
          <p class="text-slate-600 text-xs mt-0.5">${_vpwParams.targetAge - (_fp.age || 30)} ans restants</p>
        </div>
        ${v.totalFutureIncomesPV > 0 ? `
        <div>
          <p class="text-slate-500 text-xs mb-1">PV revenus futurs</p>
          <p class="text-emerald-400 text-xl font-bold">${fmt(Math.round(v.totalFutureIncomesPV))}</p>
          <p class="text-slate-600 text-xs mt-0.5">Soustrait du portfolio</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Portfolio ajusté</p>
          <p class="text-slate-300 text-xl font-bold">${fmt(Math.round(v.adjustedPortfolio))}</p>
        </div>` : `
        <div>
          <p class="text-slate-500 text-xs mb-1">Retrait annuel</p>
          <p class="text-slate-300 text-xl font-bold">${fmt(Math.round(v.annualWithdrawal))}</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Portfolio final estimé</p>
          <p class="text-slate-300 text-xl font-bold">${last ? fmt(last.portfolio) : '—'}</p>
          <p class="text-slate-600 text-xs mt-0.5">à ${_vpwParams.targetAge} ans</p>
        </div>`}
      </div>

      <div class="mb-4 overflow-x-auto">${fireVpwSvgChart(rows)}</div>

      <div class="rounded-lg overflow-hidden border border-slate-700/50">
        <div class="max-h-56 overflow-y-auto scrollbar-dark">
          <table class="w-full text-xs">
            <thead class="bg-slate-900 sticky top-0 z-10">
              <tr>
                <th class="py-2 px-3 text-left text-slate-400 font-medium">Âge / Année</th>
                <th class="py-2 px-3 text-right text-slate-400 font-medium">Portfolio</th>
                <th class="py-2 px-3 text-right text-slate-400 font-medium">Retrait VPW</th>
                <th class="py-2 px-3 text-right text-slate-400 font-medium">Facteur</th>
                ${_vpwParams.futureIncomes.length ? '<th class="py-2 px-3 text-right text-slate-400 font-medium">Revenus</th>' : ''}
              </tr>
            </thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}

function refreshVpw() {
  const leftEl = document.getElementById('fire-left-panel');
  if (leftEl) leftEl.innerHTML = fireParamsPanel();
  const resultEl = document.getElementById('fire-vpw-result');
  if (resultEl) resultEl.innerHTML = fireVpwCard();
}

function renderFire(app) {
  _fpInit();
  _vpwInit();
  _vpwSim = null; _vpwSimCapital = null; // Reset pour forcer un nouveau calcul
  _scheduleVpwSim();
  app.innerHTML = `
    ${navbar()}
    <div class="max-w-screen-2xl mx-auto px-4 py-8">
      <div class="flex items-center gap-3 mb-6">
        <span class="text-4xl leading-none">🔥</span>
        <div>
          <h1 class="text-lg sm:text-2xl font-bold text-white">Simulation FIRE</h1>
          <p class="text-slate-400 text-sm">Financial Independence, Retire Early — projections basées sur ton portfolio</p>
        </div>
      </div>
      <div class="flex gap-6 items-start flex-col lg:flex-row">
        <div id="fire-left-panel" class="lg:w-72 w-full shrink-0 space-y-2">
          ${fireParamsPanel()}
        </div>
        <div class="flex-1 min-w-0 w-full space-y-4 overflow-x-hidden" id="fire-results">
          ${fireResults()}
        </div>
      </div>
    </div>`;
}

// ── Helper section collapsable ────────────────────────────────────────────────
function _fireSection(id, title, color, defaultOpen, content) {
  const open = getUiPref('fire_section_' + id, defaultOpen);
  return `
    <div class="bg-slate-800 rounded-xl overflow-hidden">
      <button type="button"
        onclick="(function(){const o=!getUiPref('fire_section_${id}',${defaultOpen});persistUiPref('fire_section_${id}',o);const b=document.getElementById('fire-sec-body-${id}');const arr=document.getElementById('fire-sec-arr-${id}');if(b)b.style.display=o?'':'none';if(arr)arr.style.transform=o?'':'rotate(-90deg)'})()"
        class="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-700/50 transition">
        <span class="text-xs font-semibold uppercase tracking-wider ${color}">${title}</span>
        <svg id="fire-sec-arr-${id}" xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 text-slate-500 transition-transform" style="${open ? '' : 'transform:rotate(-90deg)'}" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
      </button>
      <div id="fire-sec-body-${id}" style="${open ? '' : 'display:none'}" class="px-4 pb-4 space-y-4">
        ${content}
      </div>
    </div>`;
}

function fireParamsPanel() {
  const generalContent = `
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Âge actuel</label>
        <span id="fp-age-lbl" class="text-slate-300 text-xs font-bold">${_fp.age} ans</span>
      </div>
      <input type="range" value="${_fp.age}" min="18" max="70" step="1"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-slate-400"
        oninput="_fp.age=+this.value;document.getElementById('fp-age-lbl').textContent=this.value+' ans';refreshFireResults();refreshVpw()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>18 ans</span><span>70 ans</span></div>
    </div>
    <div>
      <label class="label">Capital initial (€)</label>
      <input type="number" value="${_fp.capital}" min="0" step="1000" class="input"
        oninput="_fp.capital=Math.max(0,+this.value);refreshFireResults()">
      <p class="text-slate-600 text-xs mt-1">Valeur nette du portfolio</p>
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Rendement annuel net</label>
        <span id="fp-r-lbl" class="text-blue-400 text-xs font-bold">${_fp.rendement}%</span>
      </div>
      <input type="range" value="${_fp.rendement}" min="0" max="20" step="0.5"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-blue-500"
        oninput="_fp.rendement=+this.value;document.getElementById('fp-r-lbl').textContent=this.value+'%';refreshFireResults()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>0%</span><span>20%</span></div>
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Inflation</label>
        <span id="fp-i-lbl" class="text-amber-400 text-xs font-bold">${_fp.inflation}%</span>
      </div>
      <input type="range" value="${_fp.inflation}" min="0" max="10" step="0.5"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-amber-500"
        oninput="_fp.inflation=+this.value;document.getElementById('fp-i-lbl').textContent=this.value+'%';refreshFireResults()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>0%</span><span>10%</span></div>
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Durée de simulation</label>
        <span id="fp-d-lbl" class="text-slate-300 text-xs font-bold">${_fp.duree} ans</span>
      </div>
      <input type="range" value="${_fp.duree}" min="5" max="50" step="1"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-slate-400"
        oninput="_fp.duree=+this.value;document.getElementById('fp-d-lbl').textContent=this.value+' ans';refreshFireResults()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>5 ans</span><span>50 ans</span></div>
    </div>
    <div>
      <label class="label">Versement mensuel (€)</label>
      <input type="number" value="${_fp.versement}" min="0" step="50" class="input"
        oninput="_fp.versement=Math.max(0,+this.value);refreshFireResults()">
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">Accumulation min. avant FIRE</label>
        <span id="fp-dep-lbl" class="text-slate-300 text-xs font-bold">${_fp.depart === 0 ? 'auto' : _fp.depart + ' ans'}</span>
      </div>
      <input type="range" value="${_fp.depart}" min="0" max="40" step="1"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-slate-400"
        oninput="_fp.depart=+this.value;document.getElementById('fp-dep-lbl').textContent=this.value==0?'auto':this.value+' ans';refreshFireResults()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>auto</span><span>40 ans</span></div>
    </div>
    <div>
      <div class="flex items-center justify-between mb-1">
        <label class="label !mb-0">Dépenses mensuelles en FIRE (€)</label>
        <button onclick="importExpAvgToFire()" class="text-xs text-emerald-400 hover:text-emerald-300 transition" title="Importer la moyenne des dépenses">📥 moy.</button>
      </div>
      <input id="fp-dep-input" type="number" value="${_fp.depenses}" min="0" step="100" class="input"
        oninput="_fp.depenses=Math.max(0,+this.value);refreshFireResults()">
    </div>
    <div>
      <div class="flex justify-between items-center mb-1.5">
        <label class="text-slate-400 text-xs font-medium">SWR (taux de retrait)</label>
        <span id="fp-s-lbl" class="text-emerald-400 text-xs font-bold">${_fp.swr}%</span>
      </div>
      <input type="range" value="${_fp.swr}" min="1" max="8" step="0.5"
        class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-emerald-500"
        oninput="_fp.swr=+this.value;document.getElementById('fp-s-lbl').textContent=this.value+'%';refreshFireResults()">
      <div class="flex justify-between text-slate-700 text-xs mt-0.5"><span>1%</span><span>8%</span></div>
    </div>`;

  const dwzContent = `
    <div>
      <label class="label">Âge cible</label>
      <input type="number" value="${_fp.dwzTargetAge}" min="50" max="120" step="1" class="input"
        oninput="_fp.dwzTargetAge=Math.max((_fp.age||30)+1,+this.value);_fp.dureeFire=Math.max(1,_fp.dwzTargetAge-(_fp.age||30));refreshFireResults()">
      <p class="text-slate-600 text-xs mt-1">Âge actuel : ${_fp.age || 30} ans · durée : ${Math.max(1, (_fp.dwzTargetAge || 90) - (_fp.age || 30))} ans</p>
    </div>
    <div>
      <label class="label">Réserve finale (€)</label>
      <input type="number" value="${_fp.reserveFinale}" min="0" step="1000" class="input"
        oninput="_fp.reserveFinale=Math.max(0,+this.value);refreshFireResults()">
      <p class="text-slate-600 text-xs mt-1">Capital à laisser en héritage</p>
    </div>
    <p class="text-slate-600 text-xs">Le capital est épuisé sur la durée définie. Les retraits sont plus élevés qu'avec le SWR classique.</p>`;

  return `
    <div class="space-y-2 lg:sticky lg:top-4">
      ${_fireSection('general', '🔥 FIRE Classique', 'text-amber-400', true, generalContent)}
      ${_fireSection('dwz', '💀 Die with Zero', 'text-orange-400', false, dwzContent)}
      ${fireVpwParamsPanel()}
    </div>`;
}

// Helpers pour le toggle DWZ (inline CSS via classes Tailwind)
function _toggleOnCls()  { return 'relative w-10 h-6 rounded-full bg-orange-500 transition-colors cursor-pointer border-0 p-0'; }
function _toggleOffCls() { return 'relative w-10 h-6 rounded-full bg-slate-600 transition-colors cursor-pointer border-0 p-0'; }
function _thumbOnCls()   { return 'absolute top-1 left-5 w-4 h-4 rounded-full bg-white transition-transform'; }
function _thumbOffCls()  { return 'absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform'; }

function refreshFireResults() {
  const el = document.getElementById('fire-results');
  if (el) el.innerHTML = fireResults();
  _scheduleSave();
  // Déclenche la simulation VPW avec debounce (évite de spammer à chaque frappe)
  _scheduleVpwSim();
}

// ─── VPW SIMULATOR (async) ────────────────────────────────────────────────────

let _vpwSim        = null;   // Dernier résultat de simulation VPW
let _vpwSimLoading = false;
let _vpwSimCapital = null;   // Dernier capital simulé (évite les doublons)
let _vpwSimTimer   = null;

function _scheduleVpwSim() {
  // La feuille simulatrice n'existe peut-être pas — on ne fait rien si pas de VPW réel
  if (!STATE.vpw || STATE.vpw.monthlyWithdrawal == null) return;
  clearTimeout(_vpwSimTimer);
  _vpwSimTimer = setTimeout(_doVpwSim, 900); // 900ms debounce
}

async function _doVpwSim() {
  const capital = _fp?.capital;
  if (!capital || capital <= 0) return;
  if (capital === _vpwSimCapital && _vpwSim) return; // même capital, résultat déjà en cache
  _vpwSimCapital = capital;
  _vpwSimLoading = true;
  setEl('fire-vpw-sim', _vpwSimCard());
  try {
    _vpwSimLoading = false;
    setEl('fire-vpw-sim', `
      <div class="bg-slate-800/60 rounded-xl p-4 border border-slate-700/30">
        <p class="text-slate-400 text-xs">Simulation VPW non disponible en mode local.</p>
      </div>`);
  } catch (e) {
    _vpwSimLoading = false;
    console.warn('simulateVpw error:', e.message);
    setEl('fire-vpw-sim', `
      <div class="bg-slate-800/60 rounded-xl p-4 border border-red-500/20">
        <p class="text-red-400 text-xs">⚠ Simulation VPW indisponible — vérifie que la feuille "VPW Retirement Simulator" existe dans Google Sheets.</p>
        <p class="text-slate-600 text-xs mt-1">${e.message}</p>
      </div>`);
  }
}

function _vpwSimCard() {
  if (!STATE.vpw || STATE.vpw.monthlyWithdrawal == null) return '';

  if (_vpwSimLoading) return `
    <div class="bg-slate-800 rounded-xl p-5 border border-purple-500/20 flex items-center gap-3">
      <span class="w-4 h-4 border-2 border-purple-400 border-t-transparent rounded-full animate-spin flex-shrink-0"></span>
      <div>
        <p class="text-slate-300 text-sm font-medium">Simulation VPW en cours…</p>
        <p class="text-slate-500 text-xs">Recalcul de "VPW Retirement Simulator" avec ${fmt(Math.round(_fp?.capital || 0))}</p>
      </div>
    </div>`;

  const v = _vpwSim;
  if (!v || v.monthlyWithdrawal == null) return '';

  const cible  = _fp?.depenses || 0;
  const retOk  = cible > 0 && v.monthlyWithdrawal >= cible;
  const hasStr = v.monthlyAfterLoss != null && v.monthlyAfterLoss > 0;
  // Comparaison avec le VPW réel
  const real   = STATE.vpw;
  const diff   = real?.monthlyWithdrawal ? v.monthlyWithdrawal - real.monthlyWithdrawal : null;

  return `
    <div class="bg-slate-800 rounded-xl p-5 border border-purple-500/25">
      <div class="flex items-start justify-between gap-2 mb-4">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-xl leading-none flex-shrink-0">🔮</span>
          <div class="min-w-0">
            <p class="text-white text-sm font-semibold">VPW — Capital simulé</p>
            <p class="text-slate-500 text-xs truncate">
              Basé sur <span class="text-purple-400">${fmt(Math.round(v.capital))}</span> dans "VPW Retirement Simulator"
              ${diff !== null ? `· <span class="${diff >= 0 ? 'text-emerald-400' : 'text-red-400'}">${diff >= 0 ? '+' : ''}${fmt(Math.round(diff))}/mois vs réel</span>` : ''}
            </p>
          </div>
        </div>
        ${v.vpwPct != null
          ? `<span class="bg-purple-500/15 text-purple-400 text-xs font-bold px-2 py-1 rounded-full flex-shrink-0">${v.vpwPct}%</span>`
          : ''}
      </div>

      <div class="grid grid-cols-2 ${hasStr ? 'lg:grid-cols-4' : ''} gap-3">
        <div class="min-w-0 overflow-hidden">
          <p class="text-slate-500 text-xs mb-1">Retrait mensuel</p>
          <p class="${retOk ? 'text-emerald-400' : 'text-purple-400'} text-lg sm:text-xl font-bold truncate">
            ${fmt(v.monthlyWithdrawal)}<span class="text-slate-500 text-xs font-normal">/mois</span>
          </p>
          ${cible > 0 ? `<p class="text-slate-600 text-xs mt-0.5 truncate">${retOk ? '✓ Objectif atteint' : `${fmt(Math.round(cible - v.monthlyWithdrawal))} sous objectif`}</p>` : ''}
        </div>
        <div class="min-w-0 overflow-hidden">
          <p class="text-slate-500 text-xs mb-1">Retrait annuel</p>
          <p class="text-slate-300 text-lg sm:text-xl font-bold truncate">${fmt(v.annualWithdrawal ?? v.monthlyWithdrawal * 12)}</p>
          ${v.age != null ? `<p class="text-slate-600 text-xs mt-0.5">Âge : ${v.age} ans</p>` : ''}
        </div>
        ${hasStr ? `
        <div class="min-w-0 overflow-hidden">
          <p class="text-slate-500 text-xs mb-1">Après correction</p>
          <p class="text-amber-400 text-lg sm:text-xl font-bold truncate">
            ${fmt(v.monthlyAfterLoss)}<span class="text-slate-500 text-xs font-normal">/mois</span>
          </p>
          ${v.monthlyReduction != null ? `<p class="text-red-400 text-xs mt-0.5 truncate">${fmt(v.monthlyReduction)}/mois</p>` : ''}
        </div>
        <div class="min-w-0 overflow-hidden">
          <p class="text-slate-500 text-xs mb-1">Portfolio après perte</p>
          <p class="text-slate-300 font-semibold truncate">${fmt(v.balanceAfterLoss)}</p>
          ${v.portfolioLoss != null ? `<p class="text-red-400 text-xs mt-0.5 truncate">${fmt(v.portfolioLoss)}</p>` : ''}
        </div>` : ''}
      </div>
    </div>`;
}


function runFireSimulation() {
  const { capital, rendement, inflation, duree, versement, depenses, swr,
          dwzMode, reserveFinale, depart } = _fp;
  const dureeFire = dwzMode
    ? Math.max(1, (_fp.dwzTargetAge || 90) - (_fp.age || 30))
    : _fp.dureeFire;
  const r              = rendement / 100;
  const inf            = inflation / 100;
  const annualExpenses = depenses * 12;

  let portfolio   = capital;
  let cumInvested = capital;
  const data      = [];
  let fireYear    = null;

  // Calcule le retrait annuel DWZ (formule de rente / PMT)
  // On soustrait la valeur ACTUALISÉE de la réserve (pas la valeur brute) :
  //   pvOfReserve = reserveFinale / (1+r)^n  ← ce que vaut la réserve aujourd'hui
  // Ainsi le portfolio atteint exactement reserveFinale à l'échéance.
  const dwzPmt = (pv, remaining) => {
    if (remaining <= 0) return Math.max(0, pv); // sécurité
    const pvOfReserve   = reserveFinale > 0 ? reserveFinale / Math.pow(1 + r, remaining) : 0;
    const toDepleteBase = Math.max(0, pv - pvOfReserve);
    if (r === 0) return toDepleteBase / remaining;
    return toDepleteBase * r / (1 - Math.pow(1 + r, -remaining));
  };

  for (let year = 1; year <= duree; year++) {
    const yearStart = portfolio;

    // ── Détection de l'année FIRE ──────────────────────────────────────────
    // Le paramètre `depart` impose une durée minimum d'accumulation avant FIRE
    const fireCanTrigger = depart === 0 || year >= depart;
    if (fireYear === null && annualExpenses > 0 && fireCanTrigger) {
      if (dwzMode) {
        // DWZ : FIRE quand la rente annuelle couvre les dépenses
        if (dwzPmt(yearStart, dureeFire) >= annualExpenses) fireYear = year;
      } else {
        // Classique SWR
        if (yearStart * (swr / 100) >= annualExpenses) fireYear = year;
      }
    }

    const inFire       = fireYear !== null && year >= fireYear;
    const contribution = inFire ? 0 : versement * 12;

    // ── Calcul du retrait ──────────────────────────────────────────────────
    let withdrawal = 0;
    if (inFire) {
      if (dwzMode) {
        const yearsInFire = year - fireYear;            // 0 à l'année FIRE
        const remaining   = dureeFire - yearsInFire;    // décroît jusqu'à 0
        withdrawal = dwzPmt(yearStart, remaining);
      } else {
        // Classique : dépenses constantes indexées sur l'inflation
        withdrawal = annualExpenses * Math.pow(1 + inf, year - fireYear);
      }
    }

    const gain  = yearStart * r;
    portfolio   = yearStart + gain + contribution - withdrawal;
    cumInvested += contribution;

    if (portfolio < 0) portfolio = 0;

    // ── Capacité de retrait mensuelle (pour le tableau) ────────────────────
    // Avant FIRE : ce qu'on POURRAIT retirer si on prenait sa retraite cette année
    // En FIRE    : le retrait effectif mensuel
    const retMensuel = inFire
      ? Math.round(withdrawal / 12)
      : dwzMode
        ? Math.round(dwzPmt(yearStart, dureeFire) / 12)
        : (swr > 0 ? Math.round(yearStart * swr / 100 / 12) : 0);

    data.push({
      year,
      age:          (_fp.age || 30) + year - 1,
      yearStart:    Math.round(yearStart),
      gain:         Math.round(gain),
      contribution: Math.round(contribution),
      withdrawal:   Math.round(withdrawal),
      portfolio:    Math.round(portfolio),
      invested:     Math.round(cumInvested),
      retMensuel,
      isFireYear:   year === fireYear,
      inFire,
      ruined:       portfolio <= 0 && inFire,
    });

    if (portfolio <= 0) break;
  }

  return { data, fireYear };
}

function fireClassiqueCard(data, fireYear) {
  if (!data.length) return '';
  const last      = data[data.length - 1];
  const curYear   = new Date().getFullYear();
  const fireData  = fireYear ? data.find(d => d.year === fireYear) : null;
  const pfAtFire  = fireData ? fireData.yearStart : _fp.capital;
  const retAnnuel = Math.round(pfAtFire * _fp.swr / 100);
  const retMens   = Math.round(retAnnuel / 12);
  const retOk     = retMens >= _fp.depenses;
  const totalWithdrawn = data.reduce((s, d) => s + d.withdrawal, 0);
  const totalContrib   = data.reduce((s, d) => s + d.contribution, 0);
  const totalGains     = last.portfolio + totalWithdrawn - _fp.capital - totalContrib;

  return `
    <div class="bg-slate-800 rounded-xl p-5 border border-amber-500/20">
      <div class="flex items-center gap-2 mb-4">
        <span class="text-xl leading-none">🔥</span>
        <div>
          <p class="text-white text-sm font-semibold">FIRE Classique</p>
          <p class="text-slate-500 text-xs">SWR ${_fp.swr}% · ${_fp.duree} ans · ${fireData ? 'FIRE à ' + fireData.age + ' ans (' + (curYear + fireYear) + ')' : 'FIRE non atteint'}</p>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div>
          <p class="text-slate-500 text-xs mb-1">Âge FIRE</p>
          ${fireData
            ? `<p class="text-amber-400 text-xl font-bold">${fireData.age} ans</p><p class="text-slate-600 text-xs mt-0.5">en ${curYear + fireYear}</p>`
            : `<p class="text-slate-400 text-sm font-semibold mt-1">Non atteint</p>`}
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Retrait FIRE</p>
          <p class="${retOk ? 'text-emerald-400' : 'text-white'} text-xl font-bold">${fmt(retMens)}<span class="text-slate-500 text-xs font-normal">/mois</span></p>
          <p class="text-slate-600 text-xs mt-0.5">${fmt(retAnnuel)}/an</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Portfolio final</p>
          <p class="${last.ruined ? 'text-red-400' : 'text-white'} text-xl font-bold">${last.ruined ? '⚠ Ruiné' : fmt(last.portfolio)}</p>
          <p class="text-slate-600 text-xs mt-0.5">${last.age} ans</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Gains totaux</p>
          <p class="${totalGains >= 0 ? 'text-emerald-400' : 'text-red-400'} text-xl font-bold">${totalGains >= 0 ? '+' : ''}${fmt(totalGains)}</p>
          <p class="text-slate-600 text-xs mt-0.5">Intérêts composés</p>
        </div>
      </div>

      <div class="mb-4 overflow-x-auto">${fireSvgChart(data, fireYear)}</div>

      <div class="rounded-lg overflow-hidden border border-slate-700/50">
        <div class="max-h-80 overflow-y-auto overflow-x-auto scrollbar-dark">
          <table class="w-full text-xs" style="min-width:520px">
            <thead class="bg-slate-900 sticky top-0 z-10">
              <tr class="text-slate-400 text-left">
                <th class="py-2 px-3 font-medium">Année</th>
                <th class="py-2 px-3 text-right font-medium">Début</th>
                <th class="py-2 px-3 text-right font-medium">Gains rendement</th>
                <th class="py-2 px-3 text-right font-medium">Versements</th>
                <th class="py-2 px-3 text-right font-medium">Retraits</th>
                <th class="py-2 px-3 text-right font-medium">Retrait/mois</th>
                <th class="py-2 px-3 text-right font-medium">Fin</th>
              </tr>
            </thead>
            <tbody>
              ${data.map(d => {
                const rowCls = d.isFireYear
                  ? 'bg-amber-500/10 border-t border-amber-500/30'
                  : d.inFire ? 'bg-slate-800/20 border-t border-slate-700' : 'border-t border-slate-700/50';
                const retOkRow = d.retMensuel >= _fp.depenses;
                const retClose = !retOkRow && _fp.depenses > 0 && d.retMensuel >= _fp.depenses * 0.8;
                const retCls   = retOkRow ? 'text-emerald-400 font-semibold' : retClose ? 'text-amber-400' : 'text-slate-400';
                return `<tr class="${rowCls} hover:bg-slate-700/30 transition-colors">
                  <td class="py-2 px-3 ${d.isFireYear ? 'text-amber-400 font-bold' : 'text-slate-300'}">${d.age} ans${d.isFireYear ? ' 🔥' : ''}</td>
                  <td class="py-2 px-3 text-right text-slate-400">${fmt(d.yearStart)}</td>
                  <td class="py-2 px-3 text-right text-emerald-400">+${fmt(d.gain)}</td>
                  <td class="py-2 px-3 text-right ${d.contribution > 0 ? 'text-blue-400' : 'text-slate-700'}">${d.contribution > 0 ? '+' + fmt(d.contribution) : '—'}</td>
                  <td class="py-2 px-3 text-right ${d.withdrawal > 0 ? 'text-red-400' : 'text-slate-700'}">${d.withdrawal > 0 ? '−' + fmt(d.withdrawal) : '—'}</td>
                  <td class="py-2 px-3 text-right ${retCls}">${fmt(d.retMensuel)}/m</td>
                  <td class="py-2 px-3 text-right font-semibold ${d.ruined ? 'text-red-400' : 'text-white'}">${d.ruined ? '⚠ 0 €' : fmt(d.portfolio)}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

function fireDwzResults(data, fireYear) {
  if (data.length < 2) return '';
  const last     = data[data.length - 1];
  const curYear  = new Date().getFullYear();
  const fireData = fireYear ? data.find(d => d.year === fireYear) : null;
  const retMens  = fireData ? Math.round(fireData.withdrawal / 12) : 0;
  const totalWithdrawn = data.reduce((s, d) => s + d.withdrawal, 0);
  const totalContrib   = data.reduce((s, d) => s + d.contribution, 0);
  const totalGains     = last.portfolio + totalWithdrawn - _fp.capital - totalContrib;

  return `
    <div class="bg-slate-800 rounded-xl p-5 border border-orange-500/20">
      <div class="flex items-center gap-2 mb-4">
        <span class="text-xl leading-none">💀</span>
        <div>
          <p class="text-white text-sm font-semibold">Die with Zero</p>
          <p class="text-slate-500 text-xs">Objectif épuisement à ${_fp.dwzTargetAge || 90} ans · ${fireData ? 'DWZ à ' + fireData.age + ' ans (' + (curYear + fireYear) + ')' : 'Non atteint'}</p>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div>
          <p class="text-slate-500 text-xs mb-1">Âge DWZ</p>
          ${fireData
            ? `<p class="text-orange-400 text-xl font-bold">${fireData.age} ans</p><p class="text-slate-600 text-xs mt-0.5">en ${curYear + fireYear}</p>`
            : `<p class="text-slate-400 text-sm font-semibold mt-1">Non atteint</p>`}
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Retrait DWZ</p>
          <p class="text-orange-400 text-xl font-bold">${fmt(retMens)}<span class="text-slate-500 text-xs font-normal">/mois</span></p>
          <p class="text-slate-600 text-xs mt-0.5">${fmt(retMens * 12)}/an</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Portfolio final</p>
          <p class="${last.ruined ? 'text-red-400' : 'text-white'} text-xl font-bold">${last.ruined ? '⚠ Ruiné' : fmt(last.portfolio)}</p>
          <p class="text-slate-600 text-xs mt-0.5">${last.age} ans</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Gains totaux</p>
          <p class="${totalGains >= 0 ? 'text-emerald-400' : 'text-red-400'} text-xl font-bold">${totalGains >= 0 ? '+' : ''}${fmt(totalGains)}</p>
          <p class="text-slate-600 text-xs mt-0.5">Intérêts composés</p>
        </div>
      </div>

      <div class="mb-4 overflow-x-auto">${fireDwzSvgChart(data, fireYear)}</div>

      <div class="rounded-lg overflow-hidden border border-slate-700/50">
        <div class="max-h-80 overflow-y-auto overflow-x-auto scrollbar-dark">
          <table class="w-full text-xs" style="min-width:520px">
            <thead class="bg-slate-900 sticky top-0 z-10">
              <tr class="text-slate-400 text-left">
                <th class="py-2 px-3 font-medium">Année</th>
                <th class="py-2 px-3 text-right font-medium">Début</th>
                <th class="py-2 px-3 text-right font-medium">Gains rendement</th>
                <th class="py-2 px-3 text-right font-medium">Versements</th>
                <th class="py-2 px-3 text-right font-medium">Retraits</th>
                <th class="py-2 px-3 text-right font-medium">Retrait/mois</th>
                <th class="py-2 px-3 text-right font-medium">Fin</th>
              </tr>
            </thead>
            <tbody>
              ${data.map(d => {
                const rowCls = d.isFireYear
                  ? 'bg-orange-500/10 border-t border-orange-500/30'
                  : d.inFire ? 'bg-slate-800/20 border-t border-slate-700' : 'border-t border-slate-700/50';
                const retMensRow = d.withdrawal > 0 ? Math.round(d.withdrawal / 12) : 0;
                return `<tr class="${rowCls} hover:bg-slate-700/30 transition-colors">
                  <td class="py-2 px-3 ${d.isFireYear ? 'text-orange-400 font-bold' : 'text-slate-300'}">${d.age} ans${d.isFireYear ? ' 💀' : ''}</td>
                  <td class="py-2 px-3 text-right text-slate-400">${fmt(d.yearStart)}</td>
                  <td class="py-2 px-3 text-right text-emerald-400">+${fmt(d.gain)}</td>
                  <td class="py-2 px-3 text-right ${d.contribution > 0 ? 'text-blue-400' : 'text-slate-700'}">${d.contribution > 0 ? '+' + fmt(d.contribution) : '—'}</td>
                  <td class="py-2 px-3 text-right ${d.withdrawal > 0 ? 'text-orange-400 font-semibold' : 'text-slate-700'}">${d.withdrawal > 0 ? '−' + fmt(d.withdrawal) : '—'}</td>
                  <td class="py-2 px-3 text-right ${d.withdrawal > 0 ? 'text-orange-300' : 'text-slate-700'}">${retMensRow > 0 ? fmt(retMensRow) + '/m' : '—'}</td>
                  <td class="py-2 px-3 text-right font-semibold ${d.ruined ? 'text-red-400' : 'text-white'}">${d.ruined ? '⚠ 0 €' : fmt(d.portfolio)}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

function fireVpwSvgChart(rows) {
  if (!rows || rows.length < 2) return '';
  const width = 900, height = 200, padL = 82, padR = 20, padT = 18, padB = 36;
  const cw = width - padL - padR, ch = height - padT - padB;
  const maxV = Math.max(...rows.map(r => r.portfolio));
  const tickStep = niceNumber((maxV || 1) / 5, false);
  const tickMax  = Math.ceil((maxV || 1) / tickStep) * tickStep;
  const yTicks = []; for (let t = 0; t <= tickMax + tickStep * 0.01; t += tickStep) yTicks.push(t);
  const toX = i => padL + (i / Math.max(rows.length - 1, 1)) * cw;
  const toY = v => padT + ch - (v / tickMax) * ch;
  const gridLines = yTicks.map(t => {
    const y = toY(t).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${(padL+cw).toFixed(1)}" y2="${y}" stroke="#334155" stroke-width="1" stroke-dasharray="4,3"/>
      <text x="${(padL-8).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle" fill="#94a3b8" font-size="11" font-family="system-ui,sans-serif">${fmtAxis(t)}</text>`;
  }).join('');
  const maxXLabels = Math.min(9, rows.length);
  const xStep = rows.length <= maxXLabels ? 1 : Math.ceil((rows.length - 1) / (maxXLabels - 1));
  const xSet = new Set([0, rows.length - 1]); for (let i = xStep; i < rows.length - 1; i += xStep) xSet.add(i);
  const xLabels = [...xSet].sort((a,b)=>a-b).map(i =>
    `<text x="${toX(i).toFixed(1)}" y="${(padT+ch+24).toFixed(1)}" text-anchor="middle" fill="#64748b" font-size="10" font-family="system-ui,sans-serif">${rows[i].age} ans</text>`
  ).join('');
  const portPts = rows.map((r,i) => `${toX(i).toFixed(1)},${toY(r.portfolio).toFixed(1)}`).join(' ');
  const baseY   = toY(0).toFixed(1);
  const fillPts = `${toX(0).toFixed(1)},${baseY} ${portPts} ${toX(rows.length-1).toFixed(1)},${baseY}`;
  const wdPts   = rows.map((r,i) => `${toX(i).toFixed(1)},${toY(Math.min(r.withdrawal * 10, maxV)).toFixed(1)}`).join(' ');
  return `
    <svg viewBox="0 0 ${width} ${height}" class="w-full" preserveAspectRatio="xMidYMid meet">
      <defs><linearGradient id="fg-vpw" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#a855f7" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#a855f7" stop-opacity="0.02"/>
      </linearGradient></defs>
      ${gridLines}
      <polygon points="${fillPts}" fill="url(#fg-vpw)"/>
      <polyline points="${portPts}" fill="none" stroke="#a855f7" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
      ${xLabels}
    </svg>`;
}

function fireDwzSvgChart(data, fireYear) {
  if (data.length < 2) return '';
  const width = 900, height = 220, padL = 82, padR = 20, padT = 18, padB = 36;
  const cw = width - padL - padR, ch = height - padT - padB;
  const maxV = Math.max(...data.flatMap(d => [d.portfolio, d.invested]));
  const tickStep = niceNumber((maxV || 1) / 5, false);
  const tickMax  = Math.ceil((maxV || 1) / tickStep) * tickStep;
  const yTicks = []; for (let t = 0; t <= tickMax + tickStep * 0.01; t += tickStep) yTicks.push(t);
  const toX = i => padL + (i / Math.max(data.length - 1, 1)) * cw;
  const toY = v => padT + ch - (v / tickMax) * ch;
  const gridLines = yTicks.map(t => {
    const y = toY(t).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${(padL+cw).toFixed(1)}" y2="${y}" stroke="#334155" stroke-width="1" stroke-dasharray="4,3"/>
      <text x="${(padL-8).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle" fill="#94a3b8" font-size="11" font-family="system-ui,sans-serif">${fmtAxis(t)}</text>`;
  }).join('');
  const maxXLabels = Math.min(9, data.length);
  const xStep = data.length <= maxXLabels ? 1 : Math.ceil((data.length - 1) / (maxXLabels - 1));
  const xSet = new Set([0, data.length - 1]); for (let i = xStep; i < data.length - 1; i += xStep) xSet.add(i);
  const xLabels = [...xSet].sort((a,b)=>a-b).map(i =>
    `<text x="${toX(i).toFixed(1)}" y="${(padT+ch+24).toFixed(1)}" text-anchor="middle" fill="#64748b" font-size="10" font-family="system-ui,sans-serif">${data[i].age ?? data[i].year} ans</text>`
  ).join('');
  let fireMarker = '';
  if (fireYear) {
    const fi = data.findIndex(d => d.year === fireYear);
    if (fi >= 0) {
      const fx = toX(fi).toFixed(1);
      fireMarker = `<line x1="${fx}" y1="${padT}" x2="${fx}" y2="${(padT+ch).toFixed(1)}" stroke="#f97316" stroke-width="1.5" stroke-dasharray="5,4" opacity="0.85"/>
        <rect x="${(+fx+4).toFixed(1)}" y="${(padT+2).toFixed(1)}" width="52" height="16" rx="3" fill="#f97316" opacity="0.18"/>
        <text x="${(+fx+30).toFixed(1)}" y="${(padT+13).toFixed(1)}" text-anchor="middle" fill="#fb923c" font-size="10" font-weight="bold" font-family="system-ui,sans-serif">💀 DWZ</text>`;
    }
  }
  const portPts = data.map((d,i) => `${toX(i).toFixed(1)},${toY(d.portfolio).toFixed(1)}`).join(' ');
  const baseY   = toY(0).toFixed(1);
  const fillPts = `${toX(0).toFixed(1)},${baseY} ${portPts} ${toX(data.length-1).toFixed(1)},${baseY}`;
  const invPts  = data.map((d,i) => `${toX(i).toFixed(1)},${toY(d.invested).toFixed(1)}`).join(' ');
  return `
    <svg viewBox="0 0 ${width} ${height}" class="w-full" preserveAspectRatio="xMidYMid meet">
      <defs><linearGradient id="fg-dwz" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#f97316" stop-opacity="0.25"/>
        <stop offset="100%" stop-color="#f97316" stop-opacity="0.02"/>
      </linearGradient></defs>
      ${gridLines}${fireMarker}
      <polygon points="${fillPts}" fill="url(#fg-dwz)"/>
      <polyline points="${portPts}" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
      <polyline points="${invPts}" fill="none" stroke="#475569" stroke-width="1.5" stroke-dasharray="6,4" stroke-linejoin="round" stroke-linecap="round"/>
      ${xLabels}
    </svg>`;
}

function fireResults() {
  const savedDwz = _fp.dwzMode;

  // Simulation FIRE classique
  _fp.dwzMode = false;
  const { data: cData, fireYear: cFireYear } = runFireSimulation();

  // Simulation Die with Zero
  _fp.dwzMode = true;
  const { data: dData, fireYear: dFireYear } = runFireSimulation();

  _fp.dwzMode = savedDwz;

  if (!cData.length) return `<p class="text-slate-500 text-center py-12">Aucune donnée.</p>`;

  return `
    <div id="fire-vpw-result">${fireVpwCard()}</div>
    ${fireClassiqueCard(cData, cFireYear)}
    ${fireDwzResults(dData, dFireYear)}`;
}

function fireStatsCards(data, fireYear) {
  const last           = data[data.length - 1];
  const totalWithdrawn = data.reduce((s, d) => s + d.withdrawal,   0);
  const totalContrib   = data.reduce((s, d) => s + d.contribution, 0);
  const totalGains     = last.portfolio + totalWithdrawn - _fp.capital - totalContrib;
  const curYear        = new Date().getFullYear();

  // Carte 2 : toujours visible — Retrait FIRE mensuel + annuel
  const fireData    = fireYear ? data.find(d => d.year === fireYear) : null;
  let retAnnuel, retMensuel2;
  if (_fp.dwzMode) {
    retAnnuel  = fireData ? fireData.withdrawal : 0;
    retMensuel2 = Math.round(retAnnuel / 12);
  } else {
    const pfAtFire = fireData ? fireData.yearStart : _fp.capital;
    retAnnuel  = Math.round(pfAtFire * _fp.swr / 100);
    retMensuel2 = Math.round(retAnnuel / 12);
  }
  const targetMensuel = _fp.depenses;
  const retPct        = targetMensuel > 0 ? Math.min(100, retMensuel2 / targetMensuel * 100) : 100;
  const retOk         = retMensuel2 >= targetMensuel;

  const card2 = `
    <div class="bg-slate-800 rounded-xl p-3 sm:p-4">
      <p class="text-slate-400 text-xs mb-1">Retrait FIRE</p>
      <p class="${retOk ? 'text-emerald-400' : 'text-white'} text-lg sm:text-xl font-bold truncate">
        ${fmt(retMensuel2)}<span class="text-slate-500 text-xs font-normal">/mois</span>
      </p>
      <p class="text-slate-400 text-xs mt-0.5 truncate">${fmt(retAnnuel)}/an</p>
      <div class="mt-2 h-1.5 bg-slate-700 rounded-full overflow-hidden">
        <div class="h-full rounded-full transition-all ${retOk ? 'bg-emerald-500' : 'bg-amber-500'}"
          style="width:${retPct.toFixed(1)}%"></div>
      </div>
      <p class="text-slate-500 text-xs mt-1">${retPct.toFixed(0)}% cible</p>
    </div>`;

  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">

      <div class="bg-slate-800 rounded-xl p-3 sm:p-4">
        <p class="text-slate-400 text-xs mb-1">Année FIRE</p>
        ${fireYear
          ? `<p class="text-amber-400 text-lg sm:text-2xl font-bold truncate">An ${fireYear}</p>
             <p class="text-slate-500 text-xs mt-0.5">En ${curYear + fireYear}</p>`
          : `<p class="text-slate-400 text-sm font-semibold leading-tight mt-1">Non atteint</p>
             <p class="text-slate-600 text-xs mt-1">↑ versements ou durée</p>`}
      </div>

      ${card2}

      <div class="bg-slate-800 rounded-xl p-3 sm:p-4">
        <p class="text-slate-400 text-xs mb-1">Fin an ${last.year}</p>
        <p class="${last.ruined ? 'text-red-400' : 'text-white'} text-lg sm:text-xl font-bold truncate">
          ${last.ruined ? '⚠ Ruiné' : fmt(last.portfolio)}
        </p>
        ${last.ruined ? `<p class="text-red-500 text-xs mt-1">Fonds épuisés</p>` : ''}
      </div>

      <div class="bg-slate-800 rounded-xl p-3 sm:p-4">
        <p class="text-slate-400 text-xs mb-1">Gains totaux</p>
        <p class="${totalGains >= 0 ? 'text-emerald-400' : 'text-red-400'} text-lg sm:text-xl font-bold truncate">
          ${totalGains >= 0 ? '+' : ''}${fmt(totalGains)}
        </p>
        <p class="text-slate-500 text-xs mt-1">Intérêts composés</p>
      </div>

    </div>`;
}

function fireSvgChart(data, fireYear) {
  if (data.length < 2) return '';

  const width = 900, height = 260;
  const padL  = 82, padR = 20, padT = 18, padB = 36;
  const cw    = width  - padL - padR;
  const ch    = height - padT - padB;

  const maxV     = Math.max(...data.flatMap(d => [d.portfolio, d.invested]));
  const tickStep = niceNumber((maxV || 1) / 5, false);
  const tickMax  = Math.ceil((maxV || 1) / tickStep) * tickStep;

  const yTicks = [];
  for (let t = 0; t <= tickMax + tickStep * 0.01; t += tickStep) yTicks.push(t);

  const toX = i => padL + (i / Math.max(data.length - 1, 1)) * cw;
  const toY = v => padT + ch - (v / tickMax) * ch;

  // Gridlines + labels axe Y
  const gridLines = yTicks.map(t => {
    const y = toY(t).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${(padL + cw).toFixed(1)}" y2="${y}"
        stroke="#334155" stroke-width="1" stroke-dasharray="4,3"/>
      <text x="${(padL - 8).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle"
        fill="#94a3b8" font-size="11" font-family="system-ui,sans-serif" class="num">${fmtAxis(t)}</text>`;
  }).join('');

  // Labels axe X (années)
  const maxXLabels = Math.min(9, data.length);
  const xStep = data.length <= maxXLabels ? 1 : Math.ceil((data.length - 1) / (maxXLabels - 1));
  const xSet  = new Set([0, data.length - 1]);
  for (let i = xStep; i < data.length - 1; i += xStep) xSet.add(i);
  const xLabels = [...xSet].sort((a, b) => a - b).map(i =>
    `<text x="${toX(i).toFixed(1)}" y="${(padT + ch + 24).toFixed(1)}"
      text-anchor="middle" fill="#64748b" font-size="10"
      font-family="system-ui,sans-serif">${data[i].age ?? data[i].year} ans</text>`
  ).join('');

  // Marqueur vertical "Année FIRE"
  let fireMarker = '';
  if (fireYear) {
    const fi = data.findIndex(d => d.year === fireYear);
    if (fi >= 0) {
      const fx = toX(fi).toFixed(1);
      fireMarker = `
        <line x1="${fx}" y1="${padT}" x2="${fx}" y2="${(padT + ch).toFixed(1)}"
          stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="5,4" opacity="0.85"/>
        <rect x="${(+fx + 4).toFixed(1)}" y="${(padT + 2).toFixed(1)}" width="52" height="16" rx="3"
          fill="#f59e0b" opacity="0.18"/>
        <text x="${(+fx + 30).toFixed(1)}" y="${(padT + 13).toFixed(1)}" text-anchor="middle"
          fill="#fbbf24" font-size="10" font-weight="bold"
          font-family="system-ui,sans-serif">🔥 FIRE</text>`;
    }
  }

  // Courbe portfolio (bleue) + aire de remplissage
  const portPts = data.map((d, i) => `${toX(i).toFixed(1)},${toY(d.portfolio).toFixed(1)}`).join(' ');
  const baseY   = toY(0).toFixed(1);
  const fillPts = `${toX(0).toFixed(1)},${baseY} ${portPts} ${toX(data.length - 1).toFixed(1)},${baseY}`;

  // Courbe capital investi (gris pointillé)
  const invPts = data.map((d, i) => `${toX(i).toFixed(1)},${toY(d.invested).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="w-full" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="fg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stop-color="#3b82f6" stop-opacity="0.3"/>
          <stop offset="100%" stop-color="#3b82f6" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${gridLines}
      ${fireMarker}
      <polygon points="${fillPts}" fill="url(#fg)"/>
      <polyline points="${portPts}" fill="none" stroke="#3b82f6" stroke-width="2.5"
        stroke-linejoin="round" stroke-linecap="round"/>
      <polyline points="${invPts}" fill="none" stroke="#475569" stroke-width="1.5"
        stroke-dasharray="6,4" stroke-linejoin="round" stroke-linecap="round"/>
      ${xLabels}
    </svg>
    <div class="flex flex-wrap gap-4 mt-2.5 text-xs text-slate-500">
      <span class="flex items-center gap-1.5">
        <span class="inline-block w-4 h-0.5 bg-blue-500 rounded-full"></span>
        Valeur portfolio
      </span>
      <span class="flex items-center gap-1.5">
        <svg width="16" height="4" class="inline-block"><line x1="0" y1="2" x2="16" y2="2" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,3"/></svg>
        Capital investi
      </span>
      ${fireYear ? `<span class="flex items-center gap-1.5">
        <svg width="16" height="4" class="inline-block"><line x1="0" y1="2" x2="16" y2="2" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="4,3"/></svg>
        Année FIRE
      </span>` : ''}
    </div>`;
}

function fireTable(data, fireYear) {
  const target = _fp.depenses; // dépenses mensuelles cibles

  const rows = data.map(d => {
    const rowCls = d.isFireYear
      ? 'bg-amber-500/10 border-t border-amber-500/30'
      : d.inFire
        ? 'bg-slate-800/20 border-t border-slate-700'
        : 'border-t border-slate-700';

    // Couleur de la capacité mensuelle : vert si cible atteinte, ambre si proche, gris sinon
    const retOk    = d.retMensuel >= target;
    const retClose = !retOk && target > 0 && d.retMensuel >= target * 0.8;
    const retCls   = retOk    ? 'text-emerald-400 font-semibold'
                   : retClose ? 'text-amber-400'
                   : 'text-slate-400';

    return `
      <tr class="${rowCls} hover:bg-slate-750 transition-colors">
        <td class="py-2.5 px-3 text-sm ${d.isFireYear ? 'text-amber-400 font-bold' : 'text-slate-300'}">
          An ${d.year}${d.isFireYear ? ' 🔥' : ''}
        </td>
        <td class="py-2.5 px-3 text-right text-sm text-slate-400 hidden sm:table-cell">${fmt(d.yearStart)}</td>
        <td class="py-2.5 px-3 text-right text-sm text-emerald-400 hidden sm:table-cell">+${fmt(d.gain)}</td>
        <td class="py-2.5 px-3 text-right text-sm ${d.contribution > 0 ? 'text-blue-400' : 'text-slate-700'} hidden md:table-cell">
          ${d.contribution > 0 ? '+' + fmt(d.contribution) : '—'}
        </td>
        <td class="py-2.5 px-3 text-right text-sm ${d.withdrawal > 0 ? 'text-red-400' : 'text-slate-700'} hidden md:table-cell">
          ${d.withdrawal > 0 ? '−' + fmt(d.withdrawal) : '—'}
        </td>
        <td class="py-2.5 px-3 text-right text-sm ${retCls}">
          ${fmt(d.retMensuel)}/m
        </td>
        <td class="py-2.5 px-3 text-right text-sm font-semibold ${d.ruined ? 'text-red-400' : 'text-white'}">
          ${d.ruined ? '⚠ 0 €' : fmt(d.portfolio)}
        </td>
      </tr>`;
  }).join('');

  return `
    <div class="bg-slate-800">
      <table class="w-full text-sm" style="min-width:480px">
        <thead class="sticky top-0 bg-slate-900/95 backdrop-blur-sm z-10">
          <tr class="text-slate-400 text-left">
            <th class="py-3 px-3 font-medium">Année</th>
            <th class="py-3 px-3 text-right font-medium hidden sm:table-cell">Début</th>
            <th class="py-3 px-3 text-right font-medium hidden sm:table-cell">Rendement</th>
            <th class="py-3 px-3 text-right font-medium hidden md:table-cell">Versements</th>
            <th class="py-3 px-3 text-right font-medium hidden md:table-cell">Retraits</th>
            <th class="py-3 px-3 text-right font-medium">Retrait/mois</th>
            <th class="py-3 px-3 text-right font-medium">Fin</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ─── DÉPENSES MENSUELLES ──────────────────────────────────────────────────────

const EXP_COLORS = {
  slate:   { bg: 'bg-slate-500/20',   text: 'text-slate-300',   dot: 'bg-slate-400'   },
  blue:    { bg: 'bg-blue-500/20',    text: 'text-blue-300',    dot: 'bg-blue-400'    },
  sky:     { bg: 'bg-sky-500/20',     text: 'text-sky-300',     dot: 'bg-sky-400'     },
  cyan:    { bg: 'bg-cyan-500/20',    text: 'text-cyan-300',    dot: 'bg-cyan-400'    },
  teal:    { bg: 'bg-teal-500/20',    text: 'text-teal-300',    dot: 'bg-teal-400'    },
  emerald: { bg: 'bg-emerald-500/20', text: 'text-emerald-300', dot: 'bg-emerald-400' },
  green:   { bg: 'bg-green-500/20',   text: 'text-green-300',   dot: 'bg-green-400'   },
  lime:    { bg: 'bg-lime-500/20',    text: 'text-lime-300',    dot: 'bg-lime-400'    },
  yellow:  { bg: 'bg-yellow-500/20',  text: 'text-yellow-300',  dot: 'bg-yellow-400'  },
  amber:   { bg: 'bg-amber-500/20',   text: 'text-amber-300',   dot: 'bg-amber-400'   },
  orange:  { bg: 'bg-orange-500/20',  text: 'text-orange-300',  dot: 'bg-orange-400'  },
  red:     { bg: 'bg-red-500/20',     text: 'text-red-300',     dot: 'bg-red-400'     },
  rose:    { bg: 'bg-rose-500/20',    text: 'text-rose-300',    dot: 'bg-rose-400'    },
  pink:    { bg: 'bg-pink-500/20',    text: 'text-pink-300',    dot: 'bg-pink-400'    },
  fuchsia: { bg: 'bg-fuchsia-500/20', text: 'text-fuchsia-300', dot: 'bg-fuchsia-400' },
  purple:  { bg: 'bg-purple-500/20',  text: 'text-purple-300',  dot: 'bg-purple-400'  },
  violet:  { bg: 'bg-violet-500/20',  text: 'text-violet-300',  dot: 'bg-violet-400'  },
  indigo:  { bg: 'bg-indigo-500/20',  text: 'text-indigo-300',  dot: 'bg-indigo-400'  },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function setEl(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function expLookup() {
  const catMap   = Object.fromEntries(STATE.expense_categories.map(c => [c.id, c]));
  const itemMap  = Object.fromEntries(STATE.expense_items.map(i => [i.id, i]));
  const entryMap = {};
  const noteMap  = {};
  STATE.expense_entries.forEach(e => {
    const key = `${e.item_id}_${e.annee}_${e.mois}`;
    entryMap[key] = Number(e.montant);
    if (e.note) noteMap[key] = String(e.note);
  });
  return { catMap, itemMap, entryMap, noteMap };
}

function expMonthTotal(year, month) {
  return STATE.expense_entries
    .filter(e => Number(e.annee) === year && Number(e.mois) === month)
    .reduce((s, e) => s + Number(e.montant), 0);
}

function expGlobalMonthlyAvg(year) {
  const entries = STATE.expense_entries.filter(e => Number(e.annee) === year && Number(e.montant) > 0);
  if (!entries.length) return 0;
  const total          = entries.reduce((s, e) => s + Number(e.montant), 0);
  const monthsWithData = new Set(entries.map(e => Number(e.mois))).size;
  return total / monthsWithData;
}

function expTrackedMonthsCount(year) {
  return new Set(
    STATE.expense_entries
      .filter(e => Number(e.annee) === year && Number(e.montant) > 0)
      .map(e => Number(e.mois))
  ).size;
}

function expTypeAvg(year, type) {
  const catIds  = STATE.expense_categories.filter(c => c.type === type).map(c => c.id);
  const itemIds = STATE.expense_items.filter(i => catIds.includes(i.category_id)).map(i => i.id);
  const entries = STATE.expense_entries
    .filter(e => Number(e.annee) === year && itemIds.includes(e.item_id) && Number(e.montant) > 0);
  if (!entries.length) return 0;
  const total         = entries.reduce((s, e) => s + Number(e.montant), 0);
  const trackedMonths = expTrackedMonthsCount(year);
  return trackedMonths > 0 ? total / trackedMonths : 0;
}

function aidMontant(a) {
  if (a.type === 'immo' && a.bien_id) {
    const rr = immoRentabiliteReelle(a.bien_id, new Date().getFullYear());
    return rr ? Math.round(rr.cfProjete / 12) : 0;
  }
  return Number(a.montant) || 0;
}

function expTotalAids() {
  return STATE.expense_aids.reduce((s, a) => s + aidMontant(a), 0);
}

async function moveCat(catId, direction) {
  // Tri courant (même logique que expenseTable)
  const sorted = [...STATE.expense_categories].sort((a, b) => {
    const oa = (a.ordre !== undefined && a.ordre !== '') ? Number(a.ordre) : Infinity;
    const ob = (b.ordre !== undefined && b.ordre !== '') ? Number(b.ordre) : Infinity;
    return oa - ob;
  });
  const idx     = sorted.findIndex(c => c.id === catId);
  const swapIdx = idx + direction;
  if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return;

  // Réassigne des ordres propres 0..n puis échange les deux
  sorted.forEach((c, i) => { c.ordre = i; });
  sorted[idx].ordre     = swapIdx;
  sorted[swapIdx].ordre = idx;

  // Met à jour STATE (les objets sont des références)
  setEl('exp-table', expenseTable(_expYear));

  // Persistance silencieuse
  try {
    autoSaveToFile();
  } catch (err) { console.error('Erreur réordonnancement catégories:', err); }
}

// ── Dashboard card ────────────────────────────────────────────────────────────

function expenseDashboardCard() {
  const year         = new Date().getFullYear();
  const avg          = expGlobalMonthlyAvg(year);
  const vitalAvg     = expTypeAvg(year, 'vital');
  const superAvg     = expTypeAvg(year, 'superflu');
  const currentMonth = new Date().getMonth() + 1;
  const currentTotal = expMonthTotal(year, currentMonth);

  if (!STATE.expense_categories.length) {
    return `
      <div class="bg-slate-800 rounded-xl p-5 text-center cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#expenses')">
        <p class="text-slate-400 text-sm">Aucune dépense enregistrée</p>
        <p class="text-slate-500 text-xs mt-1">Cliquer pour configurer</p>
      </div>`;
  }

  const MONTHS   = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const totalAids = expTotalAids();
  const netAvg    = Math.max(0, avg - totalAids);
  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#expenses')">
        <p class="text-slate-400 text-xs mb-1">${MONTHS[currentMonth - 1]} ${year}</p>
        <p class="text-white font-bold text-lg">${fmt(currentTotal)}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#expenses')">
        <p class="text-slate-400 text-xs mb-1">Moy. brute</p>
        <p class="text-white font-bold text-lg">${fmt(avg)}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#expenses')">
        <p class="text-slate-400 text-xs mb-1">Vital / mois</p>
        <p class="text-emerald-400 font-bold text-lg">${fmt(vitalAvg)}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#expenses')">
        <p class="text-slate-400 text-xs mb-1">Reste à financer${totalAids > 0 ? ' 🔥' : ''}</p>
        <p class="${totalAids > 0 ? 'text-amber-400' : 'text-white'} font-bold text-lg">${fmt(netAvg)}</p>
      </div>
    </div>`;
}

// ── Page principale ───────────────────────────────────────────────────────────

function renderExpenses(app) {
  _fpInit();
  app.innerHTML = `
    ${navbar()}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6" id="exp-page">
      ${expensesContent(_expYear)}
    </div>
    ${modalExpenseCategory()}
    ${modalExpenseItem()}
    ${modalExpenseAid()}
    ${modalExpenseCell()}`;
}

function refreshExpenses(year) {
  _expYear = Number(year);
  setEl('exp-page', expensesContent(_expYear));
}

function expensesContent(year) {
  const years = [...new Set([year, ...STATE.expense_entries.map(e => Number(e.annee))])].sort((a, b) => b - a);

  return `
    <div class="flex items-center justify-between flex-wrap gap-3">
      <h1 class="text-lg sm:text-2xl font-bold text-white">💰 Dépenses</h1>
      <div class="flex items-center gap-2 flex-wrap">
        <select class="input text-sm py-1.5" onchange="refreshExpenses(+this.value)">
          ${years.map(y => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
        <button onclick="openExpenseCategoryModal()" class="btn-secondary text-sm">⚙ Catégories</button>
        <button onclick="openExpenseItemModal()" class="btn-primary text-sm">+ Poste</button>
        <button onclick="openExpenseAidModal()" class="btn-secondary text-sm">💳 Aides</button>
        <button onclick="importExpAvgToFire()" class="btn-secondary text-sm" title="Importer le reste à financer dans la simulation FIRE">🔥 → FIRE</button>
      </div>
    </div>
    <div id="exp-stats">${expenseStatsCards(year)}</div>
    <div id="exp-table">${expenseTable(year)}</div>`;
}

// ── Cartes de stats ───────────────────────────────────────────────────────────

function expenseStatsCards(year) {
  const MONTHS       = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const avg          = expGlobalMonthlyAvg(year);
  const vitalAvg     = expTypeAvg(year, 'vital');
  const superAvg     = expTypeAvg(year, 'superflu');
  const currentMonth = new Date().getMonth() + 1;
  const currentTotal = expMonthTotal(year, currentMonth);
  const totalAids    = expTotalAids();
  const netAvg       = Math.max(0, avg - totalAids);

  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">${MONTHS[currentMonth - 1]} ${year}</p>
        <p class="text-white font-bold text-xl">${fmt(currentTotal)}</p>
        ${totalAids > 0 ? `<p class="text-slate-500 text-xs mt-1">Net : ${fmt(Math.max(0, currentTotal - totalAids))}</p>` : ''}
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Moy. brute ${year}</p>
        <p class="text-white font-bold text-xl">${fmt(avg)}</p>
        <p class="text-slate-500 text-xs mt-1">${fmt(avg * 12)} / an</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4">
        <p class="text-slate-400 text-xs mb-1">Vital / mois</p>
        <p class="text-emerald-400 font-bold text-xl">${fmt(vitalAvg)}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 ${totalAids > 0 ? 'border border-amber-500/30' : ''}">
        <p class="text-slate-400 text-xs mb-1">Reste à financer / mois</p>
        <p class="${totalAids > 0 ? 'text-amber-400' : 'text-white'} font-bold text-xl">${fmt(netAvg)}</p>
        ${totalAids > 0 ? `<p class="text-slate-500 text-xs mt-1">Aides : −${fmt(totalAids)}</p>` : ''}
      </div>
    </div>`;
}

// ── Tableau mensuel ───────────────────────────────────────────────────────────

function expenseTable(year) {
  const { entryMap, noteMap } = expLookup();
  const MONTHS = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const cats   = [...STATE.expense_categories].sort((a, b) => {
    const oa = (a.ordre !== undefined && a.ordre !== '') ? Number(a.ordre) : Infinity;
    const ob = (b.ordre !== undefined && b.ordre !== '') ? Number(b.ordre) : Infinity;
    return oa - ob;
  });
  const items  = STATE.expense_items;

  if (!cats.length) {
    return `
      <div class="bg-slate-800 rounded-xl p-8 text-center">
        <p class="text-slate-400 mb-3">Aucune catégorie de dépense</p>
        <button onclick="openExpenseCategoryModal()" class="btn-primary text-sm">Créer une catégorie</button>
      </div>`;
  }

  // Totaux mensuels globaux + grand total
  const monthTotals       = MONTHS.map((_, mi) => expMonthTotal(year, mi + 1));
  const grandTotal        = monthTotals.reduce((a, b) => a + b, 0);
  const grandMonthsFilled = monthTotals.filter(v => v > 0).length;
  const grandAvg          = grandMonthsFilled > 0 ? grandTotal / grandMonthsFilled : 0;
  // Dénominateur commun pour toutes les moyennes cat/item : mois avec AU MOINS une dépense
  const trackedMonths     = expTrackedMonthsCount(year);

  const bodyRows = cats.map(cat => {
    const colors    = EXP_COLORS[cat.couleur] || EXP_COLORS.slate;
    const catItems  = items.filter(i => i.category_id === cat.id);
    const typeBadge = cat.type === 'vital'
      ? '<span class="px-1.5 py-0.5 rounded text-xs bg-emerald-500/20 text-emerald-400">vital</span>'
      : '<span class="px-1.5 py-0.5 rounded text-xs bg-amber-500/20 text-amber-400">superflux</span>';

    // Totaux mensuels de la catégorie
    const catMonths = MONTHS.map((_, mi) =>
      catItems.reduce((s, item) => s + (entryMap[`${item.id}_${year}_${mi + 1}`] || 0), 0)
    );
    const catTotal = catMonths.reduce((a, b) => a + b, 0);
    const catAvg   = trackedMonths > 0 ? catTotal / trackedMonths : 0;

    // Ligne header catégorie
    const catRow = `
      <tr class="border-t border-slate-600">
        <td class="py-2 px-3 sticky left-0 z-10 bg-slate-900 min-w-[260px] hover:bg-slate-800 transition">
          <div class="flex items-center justify-between gap-1">
            <div class="flex items-center gap-1.5 flex-wrap min-w-0 cursor-pointer" onclick="openExpenseCategoryModal('${cat.id}')">
              <span class="w-2.5 h-2.5 rounded-full ${colors.dot} flex-shrink-0"></span>
              <span class="font-semibold ${colors.text} text-sm">${esc(cat.nom)}</span>
              ${typeBadge}
            </div>
            <div class="flex flex-col flex-shrink-0 gap-0">
              <button onclick="event.stopPropagation();moveCat('${cat.id}',-1)" class="text-slate-600 hover:text-slate-300 transition leading-none px-1 py-0" title="Monter">▲</button>
              <button onclick="event.stopPropagation();moveCat('${cat.id}',1)"  class="text-slate-600 hover:text-slate-300 transition leading-none px-1 py-0" title="Descendre">▼</button>
            </div>
          </div>
        </td>
        <td class="py-2 px-3 text-right text-xs font-semibold border-r border-slate-600 ${colors.text}">${catAvg > 0 ? fmt(catAvg) : '—'}</td>
        ${catMonths.map(v => `<td class="py-2 px-2 text-right text-xs text-slate-400 font-medium">${v > 0 ? fmt(v) : ''}</td>`).join('')}
      </tr>`;

    // Lignes items
    const itemRows = catItems.map(item => {
      const cells = MONTHS.map((_, mi) => {
        const month   = mi + 1;
        const key     = `${item.id}_${year}_${month}`;
        const val     = entryMap[key] || 0;
        const note    = noteMap[key] || '';
        const dotHtml = note ? `<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-sky-400/80 pointer-events-none"></span>` : '';
        const titleAttr = note ? ` title="${note.replace(/"/g, '&quot;').replace(/\n/g, ' ')}"` : '';
        return `<td class="py-1.5 px-2 text-right text-xs text-slate-300 cursor-pointer hover:bg-slate-700 transition select-none relative"
          onclick="openExpenseCellModal('${item.id}',${year},${month})"
          id="ecell-${item.id}-${year}-${month}"${titleAttr}>${val > 0 ? fmt(val) : ''}${dotHtml}</td>`;
      });
      const itemTotal = MONTHS.reduce((s, _, mi) => s + (entryMap[`${item.id}_${year}_${mi + 1}`] || 0), 0);
      const itemAvg   = trackedMonths > 0 ? itemTotal / trackedMonths : 0;

      return `
        <tr class="border-t border-slate-700/50 hover:bg-slate-800/40 transition">
          <td class="py-1.5 px-3 sticky left-0 bg-slate-900 cursor-pointer hover:bg-slate-800 transition"
            onclick="openExpenseItemModal('${item.id}')">
            <div class="pl-4">
              <span class="text-sm text-slate-300">${esc(item.nom)}</span>
            </div>
          </td>
          <td class="py-1.5 px-3 text-right text-xs font-medium border-r border-slate-600 text-slate-400">${itemAvg > 0 ? fmt(itemAvg) : '—'}</td>
          ${cells.join('')}
        </tr>`;
    }).join('');

    return catRow + itemRows;
  }).join('');

  // Ligne "Dont vital"
  const vitalCatIds    = STATE.expense_categories.filter(c => c.type === 'vital').map(c => c.id);
  const vitalItemIds   = STATE.expense_items.filter(i => vitalCatIds.includes(i.category_id)).map(i => i.id);
  const vitalMonths    = MONTHS.map((_, mi) =>
    STATE.expense_entries
      .filter(e => Number(e.annee) === year && Number(e.mois) === mi + 1 && vitalItemIds.includes(e.item_id))
      .reduce((s, e) => s + Number(e.montant), 0)
  );
  const vitalTotal        = vitalMonths.reduce((a, b) => a + b, 0);
  const vitalMonthsFilled = vitalMonths.filter(v => v > 0).length;
  const vitalAvgRow       = vitalMonthsFilled > 0 ? vitalTotal / vitalMonthsFilled : 0;

  // Aides
  const totalAids = expTotalAids();

  const totalRow = `
    <tr class="border-t-2 border-slate-500 bg-slate-800/60">
      <td class="py-2.5 px-3 sticky left-0 bg-slate-800 font-bold text-white text-sm">Total brut</td>
      <td class="py-2.5 px-3 text-right text-sm font-bold border-r border-slate-600 text-white">${fmt(grandAvg)}</td>
      ${monthTotals.map(v => `<td class="py-2.5 px-2 text-right text-xs font-bold text-white">${v > 0 ? fmt(v) : '—'}</td>`).join('')}
    </tr>
    <tr class="bg-slate-800/40">
      <td class="py-2 px-3 sticky left-0 bg-slate-800/40 text-emerald-400 text-xs pl-6">↳ dont vital</td>
      <td class="py-2 px-3 text-right text-xs border-r border-slate-600 text-emerald-400">${vitalAvgRow > 0 ? fmt(vitalAvgRow) : '—'}</td>
      ${vitalMonths.map(v => `<td class="py-2 px-2 text-right text-xs text-emerald-400/70">${v > 0 ? fmt(v) : ''}</td>`).join('')}
    </tr>
    ${totalAids > 0 ? `
    <tr class="bg-slate-800/30 border-t border-slate-700/50">
      <td class="py-2 px-3 sticky left-0 bg-slate-800/30 text-blue-400 text-xs font-medium cursor-pointer hover:bg-slate-700/40 transition"
        onclick="openExpenseAidModal()">
        Aides mensuelles
      </td>
      <td class="py-2 px-3 text-right text-xs font-medium border-r border-slate-600 text-blue-400">−${fmt(totalAids)}</td>
      ${MONTHS.map(() => `<td class="py-2 px-2 text-right text-xs text-blue-400">−${fmt(totalAids)}</td>`).join('')}
    </tr>
    <tr class="bg-amber-500/8 border-t border-amber-500/20">
      <td class="py-2.5 px-3 sticky left-0 bg-amber-500/8 font-bold text-amber-400 text-sm">Reste à financer</td>
      <td class="py-2.5 px-3 text-right text-sm font-bold border-r border-slate-600 text-amber-400">${fmt(Math.max(0, grandAvg - totalAids))}</td>
      ${monthTotals.map(v => {
        const net = v - totalAids;
        return `<td class="py-2.5 px-2 text-right text-xs font-bold ${net > 0 ? 'text-amber-400' : 'text-emerald-400'}">${v > 0 || totalAids > 0 ? fmt(Math.max(0, net)) : '—'}</td>`;
      }).join('')}
    </tr>
    <tr class="bg-amber-500/5">
      <td class="py-2 px-3 sticky left-0 bg-amber-500/5 text-amber-300/70 text-xs pl-6">↳ dont vital</td>
      <td class="py-2 px-3 text-right text-xs border-r border-slate-600 text-amber-300/70">${Math.max(0, vitalAvgRow - totalAids) > 0 ? fmt(Math.max(0, vitalAvgRow - totalAids)) : '—'}</td>
      ${vitalMonths.map(v => { const net = Math.max(0, v - totalAids); return `<td class="py-2 px-2 text-right text-xs text-amber-300/50">${net > 0 ? fmt(net) : ''}</td>`; }).join('')}
    </tr>` : ''}`;

  return `
    <div class="bg-slate-900 rounded-xl overflow-hidden">
      <div class="overflow-x-auto">
        <table class="text-sm" style="min-width:1320px;width:100%">
          <thead class="bg-slate-900 sticky top-0 z-20">
            <tr class="text-slate-400 text-xs border-b border-slate-700">
              <th class="py-3 px-3 text-left sticky left-0 bg-slate-900 font-medium min-w-[260px]">Poste</th>
              <th class="py-3 px-3 text-right font-medium whitespace-nowrap border-r border-slate-600">Moy./mois</th>
              ${MONTHS.map(m => `<th class="py-3 px-2 text-right font-medium w-20">${m}</th>`).join('')}
            </tr>
          </thead>
          <tbody>${bodyRows}${totalRow}</tbody>
        </table>
      </div>
    </div>`;
}

// ── Modal saisie dépense ──────────────────────────────────────────────────────

let _cellEdit = { itemId: null, year: null, month: null, currentVal: 0, currentNote: '', mode: 'add' };

const MONTH_NAMES_LONG = ['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre'];

function openExpenseCellModal(itemId, year, month) {
  const entry = STATE.expense_entries.find(
    e => e.item_id === itemId && Number(e.annee) === year && Number(e.mois) === month
  );
  _cellEdit = {
    itemId, year, month,
    currentVal:  entry ? Number(entry.montant) : 0,
    currentNote: entry ? (entry.note || '') : '',
    mode: 'add',
  };
  const item = STATE.expense_items.find(i => i.id === itemId);
  document.getElementById('ecell-modal-title').textContent =
    `${item ? item.nom : '?'} — ${MONTH_NAMES_LONG[month - 1]} ${year}`;
  document.getElementById('ecell-current').textContent =
    _cellEdit.currentVal > 0 ? fmt(_cellEdit.currentVal) : '—';
  document.getElementById('ecell-amount').value = '';
  document.getElementById('ecell-note').value   = _cellEdit.currentNote;
  setEcellMode('add');
  document.getElementById('modal-expense-cell').classList.remove('hidden');
  setTimeout(() => document.getElementById('ecell-amount').focus(), 50);
}

function closeExpenseCellModal() {
  document.getElementById('modal-expense-cell').classList.add('hidden');
}

function setEcellMode(mode) {
  _cellEdit.mode = mode;
  document.getElementById('ecell-mode-add').className =
    `btn-${mode === 'add' ? 'primary' : 'secondary'} text-sm flex-1`;
  document.getElementById('ecell-mode-set').className =
    `btn-${mode === 'set' ? 'primary' : 'secondary'} text-sm flex-1`;
  refreshCellPreview();
}

function refreshCellPreview() {
  const added = parseFloat(String(document.getElementById('ecell-amount').value).replace(',', '.')) || 0;
  const total = _cellEdit.mode === 'add' ? _cellEdit.currentVal + added : added;
  const el    = document.getElementById('ecell-preview');
  if (el) el.innerHTML = fmt(Math.max(0, total));
}

async function saveExpenseCell() {
  const added = parseFloat(String(document.getElementById('ecell-amount').value).replace(',', '.')) || 0;
  const val   = Math.max(0, _cellEdit.mode === 'add' ? _cellEdit.currentVal + added : added);
  const note  = document.getElementById('ecell-note').value.trim();
  const { itemId, year, month } = _cellEdit;
  closeExpenseCellModal();

  // Mise à jour optimiste
  const idx = STATE.expense_entries.findIndex(
    e => e.item_id === itemId && Number(e.annee) === year && Number(e.mois) === month
  );
  if (val === 0 && !note) {
    if (idx !== -1) STATE.expense_entries.splice(idx, 1);
  } else if (idx !== -1) {
    STATE.expense_entries[idx].montant = val;
    STATE.expense_entries[idx].note    = note;
  } else {
    STATE.expense_entries.push({ id: `ee_${Date.now()}`, item_id: itemId, annee: year, mois: month, montant: val, note });
  }
  setEl('exp-stats', expenseStatsCards(year));
  setEl('exp-table', expenseTable(year));

  // Persistance
  try {
    if (val === 0 && !note) {
    } else {
    }
    autoSaveToFile();
  } catch (err) { console.error('Erreur sauvegarde dépense:', err); }
}

async function clearExpenseCell() {
  const { itemId, year, month } = _cellEdit;
  closeExpenseCellModal();
  const idx = STATE.expense_entries.findIndex(
    e => e.item_id === itemId && Number(e.annee) === year && Number(e.mois) === month
  );
  if (idx !== -1) STATE.expense_entries.splice(idx, 1);
  setEl('exp-stats', expenseStatsCards(year));
  setEl('exp-table', expenseTable(year));
  autoSaveToFile();
}

function modalExpenseCell() {
  return `
    <div id="modal-expense-cell" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeExpenseCellModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 id="ecell-modal-title" class="text-base font-bold text-white mb-1">—</h3>
        <p class="text-slate-400 text-sm mb-4">Montant actuel : <span id="ecell-current" class="text-white font-semibold">—</span></p>

        <div class="flex gap-2 mb-3">
          <button id="ecell-mode-add" onclick="setEcellMode('add')" class="btn-primary text-sm flex-1">+ Ajouter</button>
          <button id="ecell-mode-set" onclick="setEcellMode('set')" class="btn-secondary text-sm flex-1">= Définir</button>
        </div>

        <input id="ecell-amount" type="number" min="0" step="1" placeholder="Montant (€)"
          oninput="refreshCellPreview()"
          onkeydown="if(event.key==='Enter'){event.preventDefault();saveExpenseCell();}"
          class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 mb-3">

        <div class="bg-slate-700/40 rounded-lg px-3 py-2 mb-3 flex items-center justify-between">
          <span class="text-slate-400 text-xs">Total résultant</span>
          <span id="ecell-preview" class="text-white font-bold text-sm">—</span>
        </div>

        <textarea id="ecell-note" rows="2" placeholder="Note (optionnelle)…"
          class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none mb-4"></textarea>

        <div class="flex gap-2">
          <button onclick="saveExpenseCell()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="clearExpenseCell()" class="btn-secondary text-red-400 flex-1">Effacer</button>
          <button onclick="closeExpenseCellModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
      </div>
    </div>`;
}

// ── Import moyenne → FIRE ─────────────────────────────────────────────────────

function importExpAvgToFire() {
  const grossAvg  = expGlobalMonthlyAvg(_expYear);
  const totalAids = expTotalAids();
  const netAvg    = Math.max(0, grossAvg - totalAids);
  if (!grossAvg && !totalAids) { alert('Aucune dépense enregistrée pour cette année.'); return; }
  _fpInit();
  _fp.depenses = Math.round(netAvg);
  const inp = document.getElementById('fp-dep-input');
  if (inp) inp.value = _fp.depenses;
  refreshFireResults();
  navigate('#fire');
}

// ── Modal Catégories ──────────────────────────────────────────────────────────

function _expColorDots(selected = 'slate') {
  return Object.entries(EXP_COLORS).map(([key, col]) => {
    const isSelected = key === selected;
    return `<button type="button" title="${key}"
      onclick="selectExpColor('${key}')"
      id="exp-color-dot-${key}"
      class="w-6 h-6 rounded-full ${col.dot} transition-all ${isSelected ? 'ring-2 ring-offset-2 ring-offset-slate-800 ring-white scale-110' : 'opacity-60 hover:opacity-100 hover:scale-105'}">
    </button>`;
  }).join('');
}

function selectExpColor(key) {
  document.getElementById('exp-cat-couleur').value = key;
  // Reset all dots then highlight selected
  Object.keys(EXP_COLORS).forEach(k => {
    const btn = document.getElementById(`exp-color-dot-${k}`);
    if (!btn) return;
    const col = EXP_COLORS[k];
    if (k === key) {
      btn.className = `w-6 h-6 rounded-full ${col.dot} transition-all ring-2 ring-offset-2 ring-offset-slate-800 ring-white scale-110`;
    } else {
      btn.className = `w-6 h-6 rounded-full ${col.dot} transition-all opacity-60 hover:opacity-100 hover:scale-105`;
    }
  });
}

function modalExpenseCategory() {
  return `
    <div id="modal-expense-cat" class="modal-backdrop hidden">
      <div class="modal-box">
        <h3 class="text-lg font-bold text-white mb-4" id="exp-cat-modal-title">Nouvelle catégorie</h3>
        <div class="space-y-3">
          <div>
            <label class="label">Nom</label>
            <input type="text" id="exp-cat-nom" class="input" placeholder="Loyer, Courses, Loisirs…" />
          </div>
          <div>
            <label class="label">Type</label>
            <select id="exp-cat-type" class="input">
              <option value="vital">Vital (minimum vital)</option>
              <option value="superflu">Superflux</option>
            </select>
          </div>
          <div>
            <label class="label">Couleur</label>
            <div id="exp-color-picker" class="flex flex-wrap gap-2 mt-1">
              ${_expColorDots('slate')}
            </div>
            <input type="hidden" id="exp-cat-couleur" value="slate" />
          </div>
          <input type="hidden" id="exp-cat-id" value="" />
        </div>
        <div class="flex gap-2 mt-5">
          <button onclick="saveExpenseCategory()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeModal('expense-cat')" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="exp-cat-list" class="mt-5 space-y-1 max-h-64 overflow-y-auto pr-1"></div>
      </div>
    </div>`;
}

function openExpenseCategoryModal(editId) {
  document.getElementById('exp-cat-id').value = editId || '';
  let selectedColor = 'slate';
  if (editId) {
    const cat = STATE.expense_categories.find(c => c.id === editId);
    if (cat) {
      document.getElementById('exp-cat-modal-title').textContent = 'Modifier catégorie';
      document.getElementById('exp-cat-nom').value  = cat.nom;
      document.getElementById('exp-cat-type').value = cat.type;
      selectedColor = cat.couleur || 'slate';
    }
  } else {
    document.getElementById('exp-cat-modal-title').textContent = 'Nouvelle catégorie';
    document.getElementById('exp-cat-nom').value  = '';
    document.getElementById('exp-cat-type').value = 'vital';
  }
  // Re-render color picker avec la bonne sélection
  const picker = document.getElementById('exp-color-picker');
  if (picker) picker.innerHTML = _expColorDots(selectedColor);
  document.getElementById('exp-cat-couleur').value = selectedColor;
  // Liste des catégories existantes
  const listEl = document.getElementById('exp-cat-list');
  if (listEl) {
    listEl.innerHTML = STATE.expense_categories.length ? `
      <h4 class="text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Catégories existantes</h4>
      ${STATE.expense_categories.map(c => {
        const col = EXP_COLORS[c.couleur] || EXP_COLORS.slate;
        return `<div class="flex items-center justify-between py-1.5 px-2 rounded hover:bg-slate-700 transition cursor-pointer"
          onclick="openExpenseCategoryModal('${c.id}')">
          <span class="flex items-center gap-2 text-sm">
            <span class="w-2 h-2 rounded-full ${col.dot}"></span>
            <span class="${col.text}">${esc(c.nom)}</span>
            <span class="text-slate-600 text-xs">${c.type}</span>
          </span>
          <button onclick="event.stopPropagation();confirmDeleteExpenseCat('${c.id}')" class="text-slate-500 hover:text-red-400 text-xs">✕</button>
        </div>`;
      }).join('')}` : '';
  }
  document.getElementById('modal-expense-cat').classList.remove('hidden');
}

async function saveExpenseCategory() {
  const id      = document.getElementById('exp-cat-id').value;
  const nom     = document.getElementById('exp-cat-nom').value.trim();
  const type    = document.getElementById('exp-cat-type').value;
  const couleur = document.getElementById('exp-cat-couleur').value;
  if (!nom) return;
  try {
    if (id) {
      STATE.expense_categories = STATE.expense_categories.map(c => c.id === id ? { ...c, nom, type, couleur } : c);
    } else {
      STATE.expense_categories.push({ id: newId('cat'), nom, type, couleur });
    }
    autoSaveToFile();
    closeModal('expense-cat');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

async function confirmDeleteExpenseCat(id) {
  if (!confirm('Supprimer cette catégorie et tous ses postes ?')) return;
  try {
    // Cascade côté front
    const itemIds = STATE.expense_items.filter(i => i.category_id === id).map(i => i.id);
    STATE.expense_categories = STATE.expense_categories.filter(c => c.id !== id);
    STATE.expense_items      = STATE.expense_items.filter(i => i.category_id !== id);
    STATE.expense_entries    = STATE.expense_entries.filter(e => !itemIds.includes(e.item_id));
    autoSaveToFile();
    closeModal('expense-cat');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

// ── Modal Postes de dépense ───────────────────────────────────────────────────

function modalExpenseItem() {
  return `
    <div id="modal-expense-item" class="modal-backdrop hidden">
      <div class="modal-box">
        <h3 class="text-lg font-bold text-white mb-4" id="exp-item-modal-title">Nouveau poste</h3>
        <div class="space-y-3">
          <div>
            <label class="label">Nom du poste</label>
            <input type="text" id="exp-item-nom" class="input" placeholder="Électricité, Netflix, Courses…" />
          </div>
          <div>
            <label class="label">Catégorie</label>
            <select id="exp-item-cat" class="input"></select>
          </div>
          <input type="hidden" id="exp-item-id" value="" />
        </div>
        <div class="flex gap-2 mt-5">
          <button onclick="saveExpenseItem()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeModal('expense-item')" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="exp-item-list" class="mt-5 space-y-1 max-h-64 overflow-y-auto pr-1"></div>
      </div>
    </div>`;
}

function openExpenseItemModal(editId) {
  // Rebuild options
  const sel = document.getElementById('exp-item-cat');
  if (sel) sel.innerHTML = STATE.expense_categories
    .map(c => `<option value="${c.id}">${esc(c.nom)}</option>`).join('');

  document.getElementById('exp-item-id').value = editId || '';
  if (editId) {
    const item = STATE.expense_items.find(i => i.id === editId);
    if (item) {
      document.getElementById('exp-item-modal-title').textContent = 'Modifier poste';
      document.getElementById('exp-item-nom').value = item.nom;
      if (sel) sel.value = item.category_id;
    }
  } else {
    document.getElementById('exp-item-modal-title').textContent = 'Nouveau poste';
    document.getElementById('exp-item-nom').value = '';
  }

  // Liste des postes existants
  const listEl = document.getElementById('exp-item-list');
  if (listEl) {
    listEl.innerHTML = STATE.expense_items.length ? `
      <h4 class="text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Postes existants</h4>
      ${STATE.expense_items.map(item => {
        const cat = STATE.expense_categories.find(c => c.id === item.category_id);
        const col = EXP_COLORS[cat?.couleur] || EXP_COLORS.slate;
        return `<div class="flex items-center justify-between py-1.5 px-2 rounded hover:bg-slate-700 transition cursor-pointer"
          onclick="openExpenseItemModal('${item.id}')">
          <span class="text-sm text-slate-300">${esc(item.nom)}
            <span class="text-xs ${col.text} ml-1">${cat ? esc(cat.nom) : ''}</span>
          </span>
          <button onclick="event.stopPropagation();confirmDeleteExpenseItem('${item.id}')" class="text-slate-500 hover:text-red-400 text-xs">✕</button>
        </div>`;
      }).join('')}` : '';
  }
  document.getElementById('modal-expense-item').classList.remove('hidden');
}

async function saveExpenseItem() {
  const id          = document.getElementById('exp-item-id').value;
  const nom         = document.getElementById('exp-item-nom').value.trim();
  const category_id = document.getElementById('exp-item-cat').value;
  if (!nom || !category_id) return;
  try {
    if (id) {
      STATE.expense_items = STATE.expense_items.map(i => i.id === id ? { ...i, nom, category_id } : i);
    } else {
      STATE.expense_items.push({ id: newId('item'), nom, category_id });
    }
    autoSaveToFile();
    closeModal('expense-item');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

async function confirmDeleteExpenseItem(id) {
  if (!confirm('Supprimer ce poste et toutes ses entrées ?')) return;
  try {
    STATE.expense_items   = STATE.expense_items.filter(i => i.id !== id);
    STATE.expense_entries = STATE.expense_entries.filter(e => e.item_id !== id);
    autoSaveToFile();
    closeModal('expense-item');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

// ── Modal Aides mensuelles ────────────────────────────────────────────────────

function modalExpenseAid() {
  return `
    <div id="modal-expense-aid" class="modal-backdrop hidden">
      <div class="modal-box">
        <h3 class="text-lg font-bold text-white mb-1">Aides mensuelles</h3>
        <p class="text-slate-400 text-xs mb-4">Revenus récurrents qui réduisent ton besoin FIRE (contribution conjoint, rente, etc.).</p>
        <div class="space-y-3">
          <div>
            <label class="label">Nom</label>
            <input type="text" id="exp-aid-nom" class="input" placeholder="Contribution épouse, Rente…" />
          </div>
          <div>
            <label class="label">Montant mensuel (€)</label>
            <input type="number" id="exp-aid-montant" class="input" min="0" step="50" placeholder="500" />
          </div>
          <input type="hidden" id="exp-aid-id" value="" />
        </div>
        <div id="exp-aid-immo-section"></div>
        <div class="flex gap-2 mt-5">
          <button onclick="saveExpenseAid()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeModal('expense-aid')" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="exp-aid-list" class="mt-5 space-y-1 max-h-64 overflow-y-auto pr-1"></div>
      </div>
    </div>`;
}

function openExpenseAidModal(editId) {
  document.getElementById('exp-aid-id').value      = editId || '';
  document.getElementById('exp-aid-nom').value     = '';
  document.getElementById('exp-aid-montant').value = '';
  if (editId) {
    const aid = STATE.expense_aids.find(a => a.id === editId);
    if (aid) {
      document.getElementById('exp-aid-nom').value     = aid.nom;
      document.getElementById('exp-aid-montant').value = aid.montant;
    }
  }
  // Liste des aides existantes
  const listEl = document.getElementById('exp-aid-list');
  if (listEl) {
    const total = expTotalAids();
    listEl.innerHTML = STATE.expense_aids.length ? `
      <h4 class="text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Aides enregistrées</h4>
      ${STATE.expense_aids.map(a => {
        const montantDyn = aidMontant(a);
        const isImmo = a.type === 'immo';
        return `
        <div class="flex items-center justify-between py-1.5 px-2 rounded ${isImmo ? '' : 'hover:bg-slate-700 cursor-pointer'} transition"
          ${isImmo ? '' : `onclick="openExpenseAidModal('${a.id}')"`}>
          <span class="text-sm text-slate-300 flex items-center gap-1.5">
            ${isImmo ? '<span class="text-xs text-amber-400/70" title="Valeur calculée dynamiquement depuis le CF immo projeté">⟳</span>' : ''}
            ${esc(a.nom)}
          </span>
          <span class="flex items-center gap-3">
            <span class="text-blue-400 text-sm font-medium">${montantDyn >= 0 ? '+' : ''}${fmt(montantDyn)}/mois</span>
            <button onclick="event.stopPropagation();confirmDeleteExpenseAid('${a.id}')" class="text-slate-500 hover:text-red-400 text-xs">✕</button>
          </span>
        </div>`;
      }).join('')}
      <div class="mt-2 pt-2 border-t border-slate-700 flex justify-between text-xs">
        <span class="text-slate-500">Total aides</span>
        <span class="text-blue-400 font-semibold">${fmt(total)}/mois</span>
      </div>` : '<p class="text-slate-600 text-xs">Aucune aide enregistrée.</p>';
  }
  // Section import CF immo
  const immoEl = document.getElementById('exp-aid-immo-section');
  if (immoEl && STATE.biens_immo.length) {
    const year = new Date().getFullYear();
    const biens = STATE.biens_immo.map(b => {
      const rr = immoRentabiliteReelle(b.id, year);
      return { b, cfMois: rr ? Math.round(rr.cfProjete / 12) : 0 };
    }).filter(x => x.cfMois !== 0);

    if (biens.length) {
      immoEl.innerHTML = `
        <div class="mt-4 pt-4 border-t border-slate-700">
          <p class="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">Importer depuis l'immobilier</p>
          <div class="space-y-1">
            ${biens.map(({ b, cfMois }) => {
              const alreadyLinked = STATE.expense_aids.some(a => a.type === 'immo' && a.bien_id === b.id);
              return `
              <button type="button"
                onclick="prefillAidFromImmo('${b.id}', '${esc(b.nom)}')"
                ${alreadyLinked ? 'disabled' : ''}
                class="w-full flex items-center justify-between px-3 py-2 rounded-lg transition text-sm ${alreadyLinked ? 'bg-slate-800/30 opacity-50 cursor-not-allowed' : 'bg-slate-700/50 hover:bg-slate-700 cursor-pointer'}">
                <span class="text-slate-300">${esc(b.nom)}</span>
                <span class="font-medium ${cfMois >= 0 ? 'text-emerald-400' : 'text-red-400'}">
                  ${alreadyLinked ? '✓ lié · ' : ''}${cfMois >= 0 ? '+' : ''}${fmt(cfMois)}/mois
                </span>
              </button>`;
            }).join('')}
          </div>
        </div>`;
    } else {
      immoEl.innerHTML = '';
    }
  } else if (immoEl) {
    immoEl.innerHTML = '';
  }

  document.getElementById('modal-expense-aid').classList.remove('hidden');
}

function prefillAidFromImmo(bienId, nom) {
  const existing = STATE.expense_aids.find(a => a.type === 'immo' && a.bien_id === bienId);
  if (existing) { alert(`"${nom}" est déjà lié aux aides.`); return; }
  const rr = immoRentabiliteReelle(bienId, new Date().getFullYear());
  const cfMois = rr ? Math.round(rr.cfProjete / 12) : 0;
  STATE.expense_aids.push({ id: newId('aid'), type: 'immo', bien_id: bienId, nom: `CF immo — ${nom}`, montant: cfMois });
  autoSaveToFile();
  openExpenseAidModal(); // raffraîchit la liste
}

async function saveExpenseAid() {
  const id      = document.getElementById('exp-aid-id').value;
  const nom     = document.getElementById('exp-aid-nom').value.trim();
  const montant = parseFloat(document.getElementById('exp-aid-montant').value) || 0;
  if (!nom || !montant) return;
  try {
    if (id) {
      STATE.expense_aids = STATE.expense_aids.map(a => a.id === id ? { ...a, nom, montant } : a);
    } else {
      STATE.expense_aids.push({ id: newId('aid'), nom, montant: Number(montant)||0 });
    }
    autoSaveToFile();
    closeModal('expense-aid');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

async function confirmDeleteExpenseAid(id) {
  if (!confirm('Supprimer cette aide ?')) return;
  try {
    STATE.expense_aids = STATE.expense_aids.filter(a => a.id !== id);
    autoSaveToFile();
    closeModal('expense-aid');
    refreshExpenses(_expYear);
  } catch (err) { alert('Erreur : ' + err.message); }
}

// ═══════════════════════════════════════════════════════════════════════════════
// INVESTISSEMENTS FINANCIERS — ANALYSE
// ═══════════════════════════════════════════════════════════════════════════════

// ── Catégorisation heuristique des ETF/positions ──────────────────────────────

// Catégories dans l'ordre de priorité de matching
const INVEST_CATEGORIES = [
  // USA avant Monde pour éviter "S&P 500 World" → Monde
  { key: 'USA',
    color: '#48bb78',
    keywords: ['s&p 500','s&p500','sp500','s p 500','sp 500','s&p us 500','500 us','s&p us',
               'nasdaq','russell','dow jones','us equity','us stock','united states','american'] },
  // Monde
  { key: 'Monde',
    color: '#4299e1',
    keywords: ['world','msci world','global','all country','all-country','acwi','ftse all world',
               'total world','all cap','world index','monde','global market','market world',
               'developed world','developed markets'] },
  // Europe (avant émergents pour éviter "Europe Emerging")
  { key: 'Europe',
    color: '#9f7aea',
    keywords: ['europe','european','stoxx','euro stoxx','eurostoxx','cac 40','cac40','dax',
               'euronext','ftse 100','ftse100','msci europe','stoxx 600','stoxx600','pan europe',
               'eurozone','euro zone','zone euro'] },
  // Pays émergents
  { key: 'Pays émergents',
    color: '#38b2ac',
    keywords: ['emerging','émergent','émergents','emergent','emergents','bric','msci em',
               'developing','em market','em index','em etf','china','chine','india','inde',
               'asie','asia pacific','pac ex','ex-japan','pacific ex'] },
  // Obligataire
  { key: 'Obligataire',
    color: '#ed8936',
    keywords: ['oblig','bond','bonds','aggregate','treasury','trésor','tresor','gilts',
               'fixed income','fixed-income','credit','sovereign','souverain','government',
               'corporate','high yield','duration','euro agg','global agg','debt',
               'income','maturity'] },
  // Monétaire & Divers — catch-all, testé en dernier (ne pas y mettre des noms de marque)
  { key: 'Monétaire & Divers',
    color: '#a0aec0',
    keywords: ['monét','monetaire','money market','liquidity','liquidit','eonia','ester',
               'overnight','short term','court term','cash','pcm ','scpi'] },
  // Crypto — détecté via type d'enveloppe, pas les keywords
  { key: 'Crypto',      color: '#f687b3', keywords: [] },
  { key: 'Liquidités',  color: '#68d391', keywords: [] },
];

function inferEtfCategory(pos, envType) {
  if (pos.identifiant === 'LIQUIDITES') return 'Liquidités';
  if (envType === 'crypto') return 'Crypto';

  // Priorité 1 : catégorie manuelle sur la position
  if (pos.categorie && String(pos.categorie).trim()) return String(pos.categorie).trim();

  const price = STATE.prices.find(p => p.isin === pos.identifiant);

  // Priorité 2 : colonne "categorie" renseignée dans la sheet prices
  if (price?.categorie && String(price.categorie).trim()) {
    return String(price.categorie).trim();
  }

  // Priorité 3 : matching par mots-clés sur le nom (pos.nom + nom JustETF depuis prices)
  const priceName = price?.nom || '';
  const search = ((pos.nom || '') + ' ' + priceName).toLowerCase().trim()
              || (pos.identifiant || '').toLowerCase();
  for (const cat of INVEST_CATEGORIES) {
    if (cat.keywords.length && cat.keywords.some(kw => search.includes(kw))) return cat.key;
  }

  return 'Monétaire & Divers'; // catch-all
}

function investAnalysisData() {
  // Toutes les positions valorisées (hors épargne)
  const allPositions = [];
  STATE.envelopes.forEach(env => {
    if (env.type === 'épargne') return;
    STATE.positions.filter(p => p.envelope_id === env.id).forEach(pos => {
      const prix = currentPrice(pos.identifiant, env.type);
      const qty  = Number(pos.quantite) || 0;
      const pa   = Number(pos.prix_achat) || 0;
      const val  = prix * qty;
      const cost = pa * qty;
      if (val <= 0 && cost <= 0) return;
      const pf = STATE.portfolios.find(p => p.id === env.portfolio_id);
      allPositions.push({
        pos, env, pf,
        prix, val: Math.round(val), cost: Math.round(cost),
        pnl: Math.round(val - cost),
        pnlPct: cost > 0 ? (val - cost) / cost * 100 : 0,
        cat: inferEtfCategory(pos, env.type),
      });
    });
  });

  // Regroupement par catégorie
  const byCat = {};
  allPositions.forEach(({ cat, val }) => {
    byCat[cat] = (byCat[cat] || 0) + val;
  });

  const catEntries = INVEST_CATEGORIES
    .filter(c => byCat[c.key] > 0)
    .map(c => ({ ...c, val: byCat[c.key] }))
    .sort((a, b) => b.val - a.val);

  // Regroupement par enveloppe
  const byEnv = {};
  allPositions.forEach(({ env, val }) => {
    if (!byEnv[env.id]) byEnv[env.id] = { env, val: 0 };
    byEnv[env.id].val += val;
  });

  // Top positions (hors crypto)
  const topPositions = [...allPositions]
    .filter(p => p.env.type !== 'crypto' || p.val > 0)
    .sort((a, b) => b.val - a.val)
    .slice(0, 15);

  return { allPositions, catEntries, byEnv, topPositions };
}

// ── Graphique barres horizontales ─────────────────────────────────────────────

function svgHorizBars(entries, title) {
  if (!entries.length) return '';
  const maxVal = entries[0].val;
  const total  = entries.reduce((s, e) => s + e.val, 0);
  const W = 700, padL = 160, padR = 90, padT = 10, padB = 30;
  const barH = 6, barGap = 4;
  const chartW = W - padL - padR;
  const H = padT + entries.length * (barH + barGap) + padB;
  const toX  = v => padL + (v / maxVal) * chartW;

  // Ticks axe X
  const niceMax = (() => {
    const mag = Math.pow(10, Math.floor(Math.log10(maxVal)));
    return Math.ceil(maxVal / mag) * mag;
  })();
  const tickCount = 5;
  const tickStep  = niceMax / tickCount;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => i * tickStep);

  const fmtTick = v => v >= 1e6 ? (v/1e6).toFixed(1)+'M' : v >= 1e3 ? Math.round(v/1e3)+'k' : v;

  const gridLines = ticks.map(t => {
    const x = toX(Math.min(t, maxVal));
    return `<line x1="${x.toFixed(0)}" y1="${padT}" x2="${x.toFixed(0)}" y2="${H - padB}"
      stroke="#334155" stroke-width="1" stroke-dasharray="4,3"/>
    <text x="${x.toFixed(0)}" y="${H - padB + 16}" text-anchor="middle"
      fill="#64748b" font-size="8" font-family="inherit" class="num">${fmtTick(t)}</text>`;
  }).join('');

  const bars = entries.map((e, i) => {
    const y   = padT + i * (barH + barGap);
    const w   = Math.max(2, (e.val / maxVal) * chartW);
    const pct = (e.val / total * 100).toFixed(1);
    return `
      <rect x="${padL}" y="${y}" width="${w.toFixed(1)}" height="${barH}" fill="${e.color}" rx="2" opacity="0.9"/>
      <text x="${(padL - 8).toFixed(0)}" y="${(y + barH/2 + 1).toFixed(0)}" text-anchor="end"
        dominant-baseline="middle" fill="#94a3b8" font-size="8" font-family="inherit">${e.key}</text>
      <text x="${(padL + w + 6).toFixed(0)}" y="${(y + barH/2).toFixed(0)}" dominant-baseline="middle"
        fill="#e2e8f0" font-size="8" font-family="inherit" class="num">
        ${new Intl.NumberFormat('fr-FR',{maximumFractionDigits:0}).format(e.val)} € <tspan fill="#64748b">(${pct}%)</tspan>
      </text>`;
  }).join('');

  // Légende
  const legend = entries.map(e =>
    `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;font-size:11px;color:#94a3b8">
      <span style="width:10px;height:10px;border-radius:2px;background:${e.color};display:inline-block;flex-shrink:0"></span>${e.key}
    </span>`
  ).join('');

  return `
    <div>
      <div style="margin-bottom:8px;display:flex;flex-wrap:wrap;gap:4px">${legend}</div>
      <div style="overflow-x:auto">
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:500px;font-family:inherit" preserveAspectRatio="xMidYMid meet">
          ${gridLines}
          ${bars}
        </svg>
      </div>
    </div>`;
}

// ── Page Investissements ──────────────────────────────────────────────────────

function renderInvestissements(app) {
  // ── Tout calculer AVANT le template literal ──────────────────────────────
  const gs       = globalStats();
  const pv       = gs.total - gs.invested;
  const pvPct    = gs.invested > 0 ? (pv / gs.invested * 100).toFixed(2) : '0.00';
  const pvCol    = pv >= 0 ? 'text-emerald-400' : 'text-red-400';
  const pfNet    = Math.max(0, gs.total - gs.totalCharges);
  const annRetObj = estimateAnnualReturn();
  const annRetVal = annRetObj?.value ?? null;
  const annRetStr = annRetVal !== null ? (annRetVal >= 0 ? '+' : '') + annRetVal.toFixed(2) + '%' + (annRetObj.estimated ? '*' : '') : '—';
  const annRetCol = annRetVal !== null && annRetVal >= 0 ? 'text-emerald-400' : 'text-red-400';

  const { catEntries, byEnv, topPositions, allPositions } = investAnalysisData();
  const totalInvest = Object.values(byEnv).reduce((s, e) => s + e.val, 0);

  // Blocs enveloppes
  const envRows = Object.values(byEnv)
    .sort((a, b) => b.val - a.val)
    .map(({ env, val }) => {
      const pf   = STATE.portfolios.find(p => p.id === env.portfolio_id);
      const pct  = totalInvest > 0 ? (val / totalInvest * 100).toFixed(1) : '0';
      const TYPE_COLOR = { bourse: 'text-blue-400', crypto: 'text-pink-400', 'épargne': 'text-emerald-400' };
      return `
        <tr class="border-b border-slate-700/40 hover:bg-slate-700/20 transition cursor-pointer"
            onclick="navigate('#envelope/${env.id}')">
          <td class="py-2.5 px-4 text-sm">
            <span class="text-white font-medium">${esc(env.nom)}</span>
            <span class="text-slate-500 text-xs ml-1.5">${esc(pf?.nom || '')}</span>
          </td>
          <td class="py-2.5 px-4 text-xs ${TYPE_COLOR[env.type] || 'text-slate-400'}">${env.type}</td>
          <td class="py-2.5 px-4 text-right text-white font-semibold text-sm">${fmt(Math.round(val))}</td>
          <td class="py-2.5 px-4 text-right text-slate-500 text-xs">${pct}%</td>
          <td class="py-2.5 px-4 text-right">
            <div class="w-24 bg-slate-700 rounded-full h-1.5 inline-block align-middle">
              <div class="bg-blue-500 h-1.5 rounded-full" style="width:${pct}%"></div>
            </div>
          </td>
        </tr>`;
    }).join('');

  // Top positions
  const topRows = topPositions.map(({ pos, env, val, cost, pnl, pnlPct, cat }) => {
    const pf = STATE.portfolios.find(p => p.id === env.portfolio_id);
    const catDef = INVEST_CATEGORIES.find(c => c.key === cat);
    return `
      <tr class="border-b border-slate-700/40 hover:bg-slate-700/20 transition">
        <td class="py-2.5 px-4">
          <p class="text-white text-sm font-medium">${esc(pos.nom || pos.identifiant)}</p>
          <p class="text-slate-500 text-xs">${pos.identifiant} · ${esc(env.nom)}</p>
        </td>
        <td class="py-2.5 px-4 text-xs" style="color:${catDef?.color || '#94a3b8'}">${cat}</td>
        <td class="py-2.5 px-4 text-right text-white font-semibold">${fmt(val)}</td>
        <td class="py-2.5 px-4 text-right ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'} text-sm">
          ${pnl >= 0 ? '+' : ''}${fmt(pnl)}
        </td>
        <td class="py-2.5 px-4 text-right ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'} text-xs">
          ${pnl >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%
        </td>
      </tr>`;
  }).join('');

  // ── Graphiques pré-calculés ──────────────────────────────────────────────
  const bourseEntries = catEntries.filter(e => e.key !== 'Crypto');
  const bourseTotal   = bourseEntries.reduce((s, e) => s + e.val, 0);
  const bourseChart   = bourseEntries.length ? svgHorizBars(bourseEntries, 'ETF Bourse') : '';

  // Crypto : regrouper par token individuel
  const byCryptoMap = {};
  const CRYPTO_COLORS = ['#f687b3','#b794f4','#76e4f7','#fbd38d','#9ae6b4','#fc8181'];
  STATE.envelopes.filter(e => e.type === 'crypto').forEach(env => {
    STATE.positions.filter(p => p.envelope_id === env.id).forEach(pos => {
      const val = Math.round(currentPrice(pos.identifiant, 'crypto') * Number(pos.quantite || 0));
      if (val > 0) {
        const label = pos.nom || pos.identifiant;
        byCryptoMap[label] = (byCryptoMap[label] || 0) + val;
      }
    });
  });
  const cryptoChartEntries = Object.entries(byCryptoMap)
    .sort((a, b) => b[1] - a[1])
    .map(([key, val], i) => ({ key, val, color: CRYPTO_COLORS[i % CRYPTO_COLORS.length] }));
  const cryptoTotal = cryptoChartEntries.reduce((s, e) => s + e.val, 0);
  const cryptoChart = cryptoChartEntries.length ? svgHorizBars(cryptoChartEntries, 'Crypto') : '';

  app.innerHTML = `
    ${navbar()}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">

      <div class="space-y-1">
        <div class="flex items-center justify-between gap-2">
          <h1 class="text-lg sm:text-2xl font-bold text-white truncate">📊 Investissements financiers</h1>
          <a href="#hist-global" onclick="navigate('#hist-global');return false;" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2 flex-shrink-0">
            <span class="sm:hidden">📈</span><span class="hidden sm:inline">📈 Historique</span>
          </a>
        </div>
        <p class="text-slate-400 text-sm">Analyse de ton patrimoine financier · ${allPositions.length} positions</p>
      </div>

      <!-- Stats globales -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="bg-slate-800 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Valeur totale</p>
          <p class="text-white font-bold text-xl">${fmt(Math.round(gs.total))}</p>
          <p class="text-slate-500 text-xs mt-0.5">Patrimoine financier</p>
        </div>
        <div class="bg-slate-800 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Valeur nette</p>
          <p class="text-emerald-400 font-bold text-xl">${fmt(Math.round(pfNet))}</p>
          <p class="text-slate-500 text-xs mt-0.5">${gs.totalCharges > 0 ? 'Après charges −' + fmt(gs.totalCharges) : 'Hors charges'}</p>
        </div>
        <div class="bg-slate-800 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Plus-value totale</p>
          <p class="${pvCol} font-bold text-xl">${pv >= 0 ? '+' : ''}${fmt(Math.round(pv))}</p>
          <p class="${pvCol} text-xs mt-0.5 opacity-70">${pv >= 0 ? '+' : ''}${pvPct}%</p>
        </div>
        <div class="bg-slate-800 rounded-xl p-4">
          <p class="text-slate-400 text-xs mb-1">Rendement annualisé</p>
          <p class="${annRetCol} font-bold text-xl">${annRetStr}</p>
          <p class="text-slate-500 text-xs mt-0.5">Estimé sur l'historique</p>
        </div>
      </div>

      <!-- Allocation globale -->
      ${allocBar(gs.alloc, 'Allocation du patrimoine financier', 'md', null, gs.total)}

      <!-- Portfolios -->
      <div class="flex items-center justify-between">
        <h2 class="text-lg font-semibold text-white">Portfolios</h2>
        <button onclick="openModal('portfolio')" class="btn-primary text-sm">+ Nouveau</button>
      </div>
      ${envelopeTypeAllocBar(STATE.envelopes)}
      <div class="grid gap-4 sm:grid-cols-2">
        ${STATE.portfolios.map(p => portfolioCard(p)).join('') || empty('Aucun portfolio — crée-en un.')}
      </div>

      <!-- Diversification ETF bourse -->
      ${bourseChart ? `
      <div class="bg-slate-800 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-1">Analyse Bourse — Diversification ETF</h2>
        <p class="text-slate-500 text-xs mb-4">${fmt(Math.round(bourseTotal))} · Catégorisation automatique par nom de position</p>
        ${bourseChart}
      </div>` : ''}

      <!-- Crypto si présent -->
      ${cryptoChart ? `
      <div class="bg-slate-800 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-1">Crypto</h2>
        <p class="text-slate-500 text-xs mb-4">${fmt(Math.round(cryptoTotal))}</p>
        ${cryptoChart}
      </div>` : ''}

      <!-- Répartition par enveloppe -->
      <div class="bg-slate-800 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-4">Répartition par enveloppe</h2>
        <div class="bg-slate-900 rounded-lg overflow-hidden">
          <table class="w-full text-sm">
            <thead class="bg-slate-800 text-slate-500 text-xs">
              <tr>
                <th class="py-2.5 px-4 text-left">Enveloppe</th>
                <th class="py-2.5 px-4 text-left">Type</th>
                <th class="py-2.5 px-4 text-right">Valeur</th>
                <th class="py-2.5 px-4 text-right">%</th>
                <th class="py-2.5 px-4 text-right w-32"></th>
              </tr>
            </thead>
            <tbody>${envRows}</tbody>
          </table>
        </div>
      </div>

      <!-- Top positions -->
      ${topPositions.length ? `
      <div class="bg-slate-800 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-4">
          Top positions <span class="text-slate-600 font-normal">(hors épargne)</span>
        </h2>
        <div class="bg-slate-900 rounded-lg overflow-x-auto">
          <table class="w-full text-sm" style="min-width:600px">
            <thead class="bg-slate-800 text-slate-500 text-xs">
              <tr>
                <th class="py-2.5 px-4 text-left">Position</th>
                <th class="py-2.5 px-4 text-left">Catégorie</th>
                <th class="py-2.5 px-4 text-right">Valeur</th>
                <th class="py-2.5 px-4 text-right">+/− €</th>
                <th class="py-2.5 px-4 text-right">+/− %</th>
              </tr>
            </thead>
            <tbody>${topRows}</tbody>
          </table>
        </div>
      </div>` : ''}

    </div>
    ${modalPortfolio()}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// RÉSIDENCES (principale / secondaire)
// ═══════════════════════════════════════════════════════════════════════════════

let _editingResidId = null;
let _residValeurId  = null;

// ── Calculs financiers ────────────────────────────────────────────────────────

function residMensualite(res) {
  const C  = Number(res.montant_credit || 0);
  const tm = Number(res.taux_credit    || 0) / 12;
  const n  = Number(res.duree_credit_mois || 0);
  if (!C || !n) return 0;
  if (tm === 0) return C / n;
  return (C * tm) / (1 - Math.pow(1 + tm, -n));
}

function residCapitalRestantDu(res, now = new Date()) {
  // Si l'utilisateur indique avoir déjà remboursé sa part → 0 restant
  if (res.credit_part_soldee == 1 || res.credit_part_soldee === true || res.credit_part_soldee === 'true') return 0;
  const C = Number(res.montant_credit || 0);
  const n = Number(res.duree_credit_mois || 0);
  if (!C || !n || !res.date_debut_credit) return C;
  const tm    = Number(res.taux_credit || 0) / 12;
  const start = new Date(res.date_debut_credit);
  const k     = Math.min(Math.max(0, (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth()), n);
  if (tm === 0) return C * (1 - k / n);
  return C * (Math.pow(1 + tm, n) - Math.pow(1 + tm, k)) / (Math.pow(1 + tm, n) - 1);
}

function residCapitalRembourse(res, now = new Date()) {
  const C = Number(res.montant_credit || 0);
  if (!C) return 0;
  // Si part soldée → 100% remboursé
  if (res.credit_part_soldee == 1 || res.credit_part_soldee === true || res.credit_part_soldee === 'true') return C;
  return Math.max(0, C - residCapitalRestantDu(res, now));
}

function residValeurRef(res) {
  // Valeur totale du bien (estimée ou prix d'achat par défaut)
  return Number(res.valeur_estimee || res.prix_achat || 0);
}

function residQP(res) {
  // Quote-part de détention (0–1), défaut 1 (100%)
  return Math.min(1, Math.max(0, Number(res.quote_part_pct ?? 100) / 100));
}

function residValeurPart(res) {
  // Valeur de l'actif correspondant à la part de l'utilisateur
  return residValeurRef(res) * residQP(res);
}

function residPrixAchatPart(res) {
  return Number(res.prix_achat || 0) * residQP(res);
}

function residPatrimoineNet(res, now = new Date()) {
  // Patrimoine net = valeur (part utilisateur) − capital restant dû (son propre crédit)
  return Math.max(0, residValeurPart(res) - residCapitalRestantDu(res, now));
}

function residPlusValue(res) {
  return residValeurPart(res) - residPrixAchatPart(res);
}

// ── Dashboard card ────────────────────────────────────────────────────────────

function residDashboardCard() {
  if (!STATE.residences?.length) return `
    <div class="bg-slate-800 rounded-xl p-5 text-center cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#residences')">
      <p class="text-slate-400 text-sm">Aucune résidence enregistrée</p>
      <p class="text-slate-500 text-xs mt-1">Cliquer pour ajouter</p>
    </div>`;
  const now = new Date();
  let valEstimee = 0, dette = 0, remb = 0;
  STATE.residences.forEach(r => {
    valEstimee += residValeurPart(r);          // part utilisateur
    dette      += residCapitalRestantDu(r, now); // son propre crédit
    remb       += residCapitalRembourse(r, now);
  });
  const patriNet = valEstimee - dette;
  const principale = STATE.residences.find(r => r.type === 'principale');
  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#residences')">
        <p class="text-slate-400 text-xs mb-1">Valeur estimée</p>
        <p class="text-white font-bold text-lg">${fmt(Math.round(valEstimee))}</p>
        <p class="text-slate-500 text-xs">${STATE.residences.length} bien${STATE.residences.length > 1 ? 's' : ''}${principale ? ' · ' + esc(principale.nom) : ''}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#residences')">
        <p class="text-slate-400 text-xs mb-1">Patrimoine net</p>
        <p class="text-emerald-400 font-bold text-lg">${fmt(Math.round(patriNet))}</p>
        <p class="text-slate-500 text-xs">Estimé − dette</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#residences')">
        <p class="text-slate-400 text-xs mb-1">Capital remboursé</p>
        <p class="text-blue-400 font-bold text-lg">${fmt(Math.round(remb))}</p>
        <p class="text-slate-500 text-xs">Equity constituée</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#residences')">
        <p class="text-slate-400 text-xs mb-1">Dette restante</p>
        <p class="${dette > 0 ? 'text-amber-400' : 'text-slate-400'} font-bold text-lg">${fmt(Math.round(dette))}</p>
        <p class="text-slate-500 text-xs">Capital restant dû</p>
      </div>
    </div>`;
}

// ── Vue liste ─────────────────────────────────────────────────────────────────

function renderResidences(app) {
  app.innerHTML = `
    ${navbar()}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-lg sm:text-2xl font-bold text-white">🏡 Mes Résidences</h1>
        <button onclick="openResidenceModal()" class="btn-primary text-xs sm:text-sm px-2 py-1 sm:px-3 sm:py-1.5 flex-shrink-0">+ Ajouter</button>
      </div>
      ${STATE.residences?.length ? `
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          ${STATE.residences.map(r => residenceCard(r)).join('')}
        </div>` : `
        <div class="bg-slate-800 rounded-xl p-12 text-center">
          <p class="text-4xl mb-4">🏡</p>
          <p class="text-slate-300 text-lg font-medium mb-2">Aucune résidence</p>
          <p class="text-slate-500 text-sm mb-6">Ajoutez votre résidence principale ou secondaire pour suivre votre patrimoine immobilier personnel</p>
          <button onclick="openResidenceModal()" class="btn-primary">+ Ajouter une résidence</button>
        </div>`}
    </div>
    ${modalResidence()}
    ${modalResidenceValeur()}`;
}

function residenceCard(res) {
  const now    = new Date();
  const qp     = residQP(res);
  const val    = residValeurPart(res);           // part utilisateur
  const crd    = residCapitalRestantDu(res, now);
  const remb   = residCapitalRembourse(res, now);
  const net    = residPatrimoineNet(res, now);
  const pv     = residPlusValue(res);
  const hasCr  = Number(res.montant_credit || 0) > 0;
  const badge  = res.type === 'principale'
    ? '<span class="bg-violet-500/20 text-violet-300 text-xs font-semibold px-2 py-0.5 rounded-full">PRINCIPALE</span>'
    : '<span class="bg-slate-600/60 text-slate-300 text-xs font-semibold px-2 py-0.5 rounded-full">SECONDAIRE</span>';
  const qpBadge = qp < 1
    ? `<span class="bg-amber-500/20 text-amber-300 text-xs font-semibold px-2 py-0.5 rounded-full">${Math.round(qp * 100)}%</span>`
    : '';
  const pvColor = pv >= 0 ? 'text-emerald-400' : 'text-red-400';
  return `
    <div class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer" onclick="navigate('#residences/${res.id}')">
      <div class="flex items-start justify-between mb-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2 mb-1">${badge}${qpBadge}</div>
          <h3 class="text-white font-semibold truncate">${esc(res.nom)}</h3>
          <p class="text-slate-400 text-xs mt-0.5">${res.surface_m2 ? res.surface_m2 + ' m²' : ''}${res.surface_m2 && res.prix_achat ? ' · ' : ''}${res.prix_achat ? fmt(Number(res.prix_achat)) + ' achat total' : ''}</p>
        </div>
        <span class="text-blue-400 text-xs ml-2 flex-shrink-0">Voir →</span>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <p class="text-slate-500 text-xs">Valeur ma part${qp < 1 ? ' (' + Math.round(qp * 100) + '%)' : ''}</p>
          <p class="text-white font-bold text-sm">${fmt(Math.round(val))}</p>
          ${res.date_valeur_estimee ? `<p class="text-slate-600 text-xs">MAJ ${fmtDate(res.date_valeur_estimee)}</p>` : ''}
        </div>
        <div>
          <p class="text-slate-500 text-xs">Patrimoine net</p>
          <p class="text-emerald-400 font-bold text-sm">${fmt(Math.round(net))}</p>
          ${!hasCr ? '<p class="text-slate-600 text-xs">Crédit soldé ✓</p>' : ''}
        </div>
        ${hasCr ? `
        <div>
          <p class="text-slate-500 text-xs">Capital remboursé</p>
          <p class="text-blue-400 font-bold text-sm">${fmt(Math.round(remb))}</p>
        </div>` : ''}
        <div>
          <p class="text-slate-500 text-xs">Plus-value latente</p>
          <p class="${pvColor} font-bold text-sm">${pv >= 0 ? '+' : ''}${fmt(Math.round(pv))}</p>
        </div>
      </div>
    </div>`;
}

// ── Vue détail ────────────────────────────────────────────────────────────────

function renderResidenceDetail(app, id) {
  const res = STATE.residences?.find(r => r.id === id);
  if (!res) { navigate('#residences'); return; }
  const hasCr = Number(res.montant_credit || 0) > 0;
  app.innerHTML = `
    ${navbar(`<a href="#residences" onclick="navigate('#residences');return false;" class="text-slate-400 hover:text-white text-sm">← Mes résidences</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            ${res.type === 'principale'
              ? '<span class="bg-violet-500/20 text-violet-300 text-xs font-semibold px-2 py-0.5 rounded-full flex-shrink-0">PRINCIPALE</span>'
              : '<span class="bg-slate-600/60 text-slate-300 text-xs font-semibold px-2 py-0.5 rounded-full flex-shrink-0">SECONDAIRE</span>'}
            <h1 class="text-lg sm:text-2xl font-bold text-white truncate">${esc(res.nom)}</h1>
          </div>
          <div class="flex gap-1.5 flex-shrink-0">
            <button onclick="openResidValeurModal('${id}')" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Valeur estimée">
              <span class="sm:hidden">📍</span><span class="hidden sm:inline">📍 Valeur estimée</span>
            </button>
            <button onclick="openResidenceModal('${id}')" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2" title="Modifier">
              <span class="sm:hidden">✏</span><span class="hidden sm:inline">✏ Modifier</span>
            </button>
            <button onclick="confirmDeleteResidence('${id}')" class="btn-secondary text-xs sm:text-sm px-2 sm:px-3 py-1 sm:py-2 text-red-400" title="Supprimer">✕</button>
          </div>
        </div>
        <p class="text-slate-400 text-xs sm:text-sm">${res.surface_m2 ? res.surface_m2 + ' m²' : ''} · Acheté ${fmt(Number(res.prix_achat || 0))}</p>
      </div>
      ${residBloc1(res)}
      <div class="grid gap-6 lg:grid-cols-2">
        ${residBloc2(res)}
        ${hasCr ? residBloc3(res) : ''}
      </div>
    </div>
    ${modalResidence()}
    ${modalResidenceValeur()}`;
}

function residBloc1(res) {
  const mens  = residMensualite(res);
  const assur = Number(res.mensualite_assurance || 0);
  const hasCr = Number(res.montant_credit || 0) > 0;
  const qp    = residQP(res);
  const row   = (label, val) => `<div><p class="text-slate-500 text-xs">${label}</p><p class="text-white font-medium text-sm">${val}</p></div>`;
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Caractéristiques</h2>
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        ${row('Surface', res.surface_m2 ? res.surface_m2 + ' m²' : '—')}
        ${row('Ma quote-part', `<span class="${qp < 1 ? 'text-amber-400' : 'text-slate-300'} font-bold">${Math.round(qp * 100)}%</span>`)}
        ${row("Prix d'achat total", fmt(Number(res.prix_achat || 0)))}
        ${qp < 1 ? row("Prix d'achat ma part", fmt(Math.round(residPrixAchatPart(res)))) : ''}
        ${row('Valeur estimée totale', '<span class="text-emerald-400">' + fmt(Math.round(residValeurRef(res))) + '</span>')}
        ${qp < 1 ? row('Valeur estimée ma part', '<span class="text-emerald-400 font-bold">' + fmt(Math.round(residValeurPart(res))) + '</span>') : ''}
        ${row('Date estimation', res.date_valeur_estimee ? fmtDate(res.date_valeur_estimee) : '—')}
        ${hasCr ? `
        ${row('Mon crédit', fmt(Number(res.montant_credit)))}
        ${row('Durée crédit', res.duree_credit_mois + ' mois')}
        ${row('Taux annuel', (Number(res.taux_credit) * 100).toFixed(2) + '%')}
        ${row('Mensualité crédit', '<span class="text-amber-400">' + fmt(Math.round(mens)) + '/mois</span>')}
        ${assur > 0 ? row('Assurance crédit', fmt(assur) + '/mois') : ''}
        ${row('Mensualité totale', '<span class="text-amber-400 font-bold">' + fmt(Math.round(mens + assur)) + '/mois</span>')}
        ${res.numero_pret ? row('N° prêt', `<span class="num">${esc(res.numero_pret)}</span>`) : ''}
        ${res.date_debut_credit ? row('Début crédit', res.date_debut_credit) : ''}
        ${residCapitalRestantDu(res) === 0 ? row('Ma part', '<span class="text-emerald-400 font-bold">✓ Remboursée</span>') : ''}
        ` : `${row('Crédit', '<span class="text-emerald-400 font-bold">Soldé ✓</span>')}`}
      </div>
    </div>`;
}

function residBloc2(res) {
  const now    = new Date();
  const qp     = residQP(res);
  const valTot = residValeurRef(res);
  const valPart= residValeurPart(res);
  const pxPart = residPrixAchatPart(res);
  const crd    = residCapitalRestantDu(res, now);
  const remb   = residCapitalRembourse(res, now);
  const net    = residPatrimoineNet(res, now);
  const pv     = residPlusValue(res);
  const C      = Number(res.montant_credit || 0);
  const hasCr  = C > 0;
  const pct    = hasCr ? Math.round(remb / C * 100) : 100;
  const pvCol  = pv >= 0 ? 'text-emerald-400' : 'text-red-400';
  const row    = (label, val, cls = 'text-white') =>
    `<tr class="border-b border-slate-700/40"><td class="py-2.5 text-slate-300 text-sm">${label}</td><td class="py-2.5 text-right font-semibold ${cls}">${val}</td></tr>`;
  const isPartial = qp < 1;
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider">Patrimoine</h2>
        ${isPartial ? `<span class="bg-amber-500/20 text-amber-300 text-xs font-semibold px-2 py-0.5 rounded-full">Ma part : ${Math.round(qp * 100)}%</span>` : ''}
      </div>
      <table class="w-full">
        <tbody>
          ${isPartial ? `
          ${row("Prix d'achat total", fmt(Number(res.prix_achat || 0)), 'text-slate-400')}
          ${row("Prix d'achat ma part", fmt(Math.round(pxPart)))}
          ${row('Valeur estimée totale', fmt(Math.round(valTot)), 'text-slate-400')}
          ${row('Valeur estimée ma part', fmt(Math.round(valPart)), 'text-emerald-400')}
          ` : `
          ${row("Prix d'achat", fmt(Number(res.prix_achat || 0)))}
          ${row('Valeur estimée', fmt(Math.round(valPart)), 'text-emerald-400')}
          `}
          ${row('Plus-value latente', (pv >= 0 ? '+' : '') + fmt(Math.round(pv)), pvCol)}
          ${hasCr ? `
          ${row('Mon crédit', fmt(C))}
          ${row('Capital remboursé', fmt(Math.round(remb)), 'text-blue-400')}
          ${row('Capital restant dû', fmt(Math.round(crd)), crd > 0 ? 'text-amber-400' : 'text-emerald-400')}
          ` : `${row('Crédit', '<span class="text-emerald-400">Soldé ✓</span>', 'text-emerald-400')}`}
          <tr class="border-t-2 border-slate-600">
            <td class="py-3 text-white font-semibold">Patrimoine net</td>
            <td class="py-3 text-right text-emerald-400 font-bold text-lg">${fmt(Math.round(net))}</td>
          </tr>
        </tbody>
      </table>
      <div class="mt-3">
        <div class="w-full bg-slate-700 rounded-full h-2.5">
          <div class="bg-blue-500 h-2.5 rounded-full transition-all" style="width:${pct}%"></div>
        </div>
        <p class="text-slate-500 text-xs mt-1.5 text-right">${hasCr ? pct + '% de mon crédit remboursé' : '100% — crédit soldé ✓'}</p>
      </div>
    </div>`;
}

function residBloc3(res) {
  const now   = new Date();
  const C     = Number(res.montant_credit || 0);
  const n     = Number(res.duree_credit_mois || 0);
  if (!C || !n) return '';
  const start = res.date_debut_credit ? new Date(res.date_debut_credit) : null;
  const k     = start ? Math.min(Math.max(0,
    (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth()), n) : 0;
  const restant = Math.max(0, n - k);
  let dateFin = null;
  if (start) {
    dateFin = new Date(start);
    dateFin.setMonth(dateFin.getMonth() + n);
  }
  const MOIS_FR = ['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'];
  const fmtDateFin = dateFin
    ? `${MOIS_FR[dateFin.getMonth()]} ${dateFin.getFullYear()}`
    : '—';
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Crédit</h2>
      <div class="grid grid-cols-2 gap-4">
        ${res.numero_pret ? `<div><p class="text-slate-500 text-xs">N° prêt</p><p class="text-white text-sm font-medium"><span class="num">${esc(res.numero_pret)}</span></p></div>` : ''}
        <div><p class="text-slate-500 text-xs">Début</p><p class="text-white text-sm font-medium">${res.date_debut_credit || '—'}</p></div>
        <div><p class="text-slate-500 text-xs">Durée totale</p><p class="text-white text-sm font-medium">${n} mois (${Math.round(n / 12 * 10) / 10} ans)</p></div>
        <div><p class="text-slate-500 text-xs">Fin théorique</p><p class="text-white text-sm font-medium">${fmtDateFin}</p></div>
        <div><p class="text-slate-500 text-xs">Mensualités écoulées</p><p class="text-blue-400 text-sm font-bold">${k} / ${n}</p></div>
        <div><p class="text-slate-500 text-xs">Mensualités restantes</p><p class="${restant > 0 ? 'text-amber-400' : 'text-emerald-400'} text-sm font-bold">${restant}</p></div>
      </div>
      ${restant === 0 ? `
      <div class="mt-4 bg-emerald-900/30 border border-emerald-500/30 rounded-lg p-3 text-center">
        <p class="text-emerald-400 font-semibold text-sm">🎉 Crédit soldé !</p>
      </div>` : ''}
    </div>`;
}

// ── Modals ────────────────────────────────────────────────────────────────────

function modalResidence() {
  return `
    <div id="modal-residence" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeResidenceModal()">
      <div class="modal-box w-full max-w-lg overflow-y-auto" style="max-height:90vh">
        <h3 id="resid-modal-title" class="text-lg font-bold text-white mb-5">Nouvelle résidence</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Nom *</label>
            <input id="res-nom" type="text" placeholder="Ex : Appartement Paris 11e"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Type *</label>
              <select id="res-type" class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="principale">Résidence principale</option>
                <option value="secondaire">Résidence secondaire</option>
              </select>
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Ma quote-part (%)</label>
              <div class="flex items-center gap-2">
                <input id="res-qp" type="number" min="1" max="100" step="1" value="100"
                  oninput="document.getElementById('res-qp-lbl').textContent=this.value+'%'"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                <span id="res-qp-lbl" class="text-amber-400 text-xs font-bold w-10 text-right flex-shrink-0">100%</span>
              </div>
              <p class="text-slate-600 text-xs mt-1">Si copropriété (ex : 50%)</p>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Surface (m²)</label>
              <input id="res-surface" type="number" min="0" step="1"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Prix d'achat (€) *</label>
              <input id="res-prix" type="number" min="0" step="1000"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Valeur estimée (€)</label>
              <input id="res-valeur" type="number" min="0" step="1000"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Date estimation</label>
              <input id="res-date-valeur" type="date"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>
          <hr class="border-slate-700">
          <p class="text-slate-500 text-xs font-medium uppercase tracking-wider">Crédit immobilier (optionnel)</p>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Montant emprunté (€)</label>
              <input id="res-credit" type="number" min="0" step="1000" oninput="previewResidMens()"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Durée (mois)</label>
              <input id="res-duree" type="number" min="0" step="12" oninput="previewResidMens()"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Taux annuel (%)</label>
              <input id="res-taux" type="number" min="0" max="20" step="0.01" oninput="previewResidMens()"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Assurance crédit (€/mois)</label>
              <input id="res-assur" type="number" min="0" step="1"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>
          <div id="res-mens-preview" class="hidden bg-slate-700/50 rounded-lg p-3 flex items-center justify-between">
            <span class="text-slate-400 text-xs">Mensualité crédit calculée</span>
            <span id="res-mens-val" class="text-amber-400 font-semibold text-sm">—</span>
          </div>
          <label class="flex items-center gap-3 cursor-pointer bg-emerald-900/20 border border-emerald-500/25 rounded-lg px-3 py-2.5 hover:bg-emerald-900/30 transition">
            <input id="res-credit-solde" type="checkbox"
              class="w-4 h-4 rounded accent-emerald-500 cursor-pointer">
            <div>
              <p class="text-emerald-400 text-sm font-medium">J'ai déjà remboursé ma part du crédit</p>
              <p class="text-slate-500 text-xs">Capital restant dû = 0 · Barre de progression 100%</p>
            </div>
          </label>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-slate-400 text-xs mb-1">Numéro de prêt</label>
              <input id="res-numpret" type="text" placeholder="Ex : 12345678"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Date 1ère échéance</label>
              <input id="res-datecredit" type="date"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>
        </div>
        <div class="flex gap-2 mt-5">
          <button onclick="saveResidence()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeResidenceModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
        <div id="res-delete-row" class="hidden mt-2">
          <button onclick="confirmDeleteResidenceFromModal()" class="w-full text-center text-red-400 hover:text-red-300 text-xs py-1.5 rounded hover:bg-slate-700 transition">
            🗑 Supprimer cette résidence
          </button>
        </div>
      </div>
    </div>`;
}

function modalResidenceValeur() {
  return `
    <div id="modal-resid-valeur" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeResidValeurModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 id="resval-title" class="text-base font-bold text-white mb-4">📍 Mettre à jour la valeur estimée</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Valeur estimée du marché (€) *</label>
            <input id="resval-montant" type="number" min="0" step="1000"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Date d'estimation</label>
            <input id="resval-date" type="date"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
        </div>
        <div class="flex gap-3 mt-5">
          <button onclick="saveResidValeur()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeResidValeurModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
      </div>
    </div>`;
}

// ── CRUD ──────────────────────────────────────────────────────────────────────

function openResidenceModal(id = null) {
  _editingResidId = id;
  const res = id ? STATE.residences?.find(r => r.id === id) : null;
  document.getElementById('resid-modal-title').textContent = res ? 'Modifier — ' + res.nom : 'Nouvelle résidence';
  const set = (elId, val) => { const el = document.getElementById(elId); if (el) el.value = (val ?? ''); };
  set('res-nom',        res?.nom || '');
  set('res-type',       res?.type || 'principale');
  const qpVal = Math.round(Number(res?.quote_part_pct ?? 100));
  set('res-qp', qpVal);
  const qpLbl = document.getElementById('res-qp-lbl');
  if (qpLbl) qpLbl.textContent = qpVal + '%';
  set('res-surface',    res?.surface_m2 || '');
  set('res-prix',       res?.prix_achat || '');
  set('res-valeur',     res?.valeur_estimee || '');
  set('res-date-valeur',res?.date_valeur_estimee || '');
  set('res-credit',     res?.montant_credit || '');
  set('res-duree',      res?.duree_credit_mois || '');
  set('res-taux',       res ? (Number(res.taux_credit || 0) * 100).toFixed(2) : '');
  set('res-assur',      res?.mensualite_assurance || '');
  set('res-numpret',    res?.numero_pret || '');
  set('res-datecredit', res?.date_debut_credit || '');
  const soldEl = document.getElementById('res-credit-solde');
  if (soldEl) soldEl.checked = !!(res?.credit_part_soldee == 1 || res?.credit_part_soldee === true || res?.credit_part_soldee === 'true');
  document.getElementById('res-delete-row')?.classList.toggle('hidden', !id);
  previewResidMens();
  document.getElementById('modal-residence').classList.remove('hidden');
  setTimeout(() => document.getElementById('res-nom')?.focus(), 50);
}

function closeResidenceModal() {
  document.getElementById('modal-residence').classList.add('hidden');
  _editingResidId = null;
}

function previewResidMens() {
  const C  = parseFloat(document.getElementById('res-credit')?.value) || 0;
  const n  = parseFloat(document.getElementById('res-duree')?.value) || 0;
  const ta = parseFloat(document.getElementById('res-taux')?.value) || 0;
  const tm = ta / 100 / 12;
  const m  = C > 0 && n > 0 ? (tm === 0 ? C / n : (C * tm) / (1 - Math.pow(1 + tm, -n))) : 0;
  const prev = document.getElementById('res-mens-preview');
  const val  = document.getElementById('res-mens-val');
  if (prev && val) {
    if (C > 0 && n > 0) { prev.classList.remove('hidden'); val.innerHTML = fmt(Math.round(m)) + '/mois'; }
    else prev.classList.add('hidden');
  }
}

async function saveResidence() {
  const nom = document.getElementById('res-nom')?.value?.trim();
  if (!nom) { alert('Le nom est obligatoire.'); return; }
  const ta   = parseFloat(document.getElementById('res-taux')?.value) || 0;
  const data = {
    nom,
    type:                 document.getElementById('res-type')?.value || 'principale',
    quote_part_pct:       Math.min(100, Math.max(1, parseFloat(document.getElementById('res-qp')?.value) || 100)),
    surface_m2:           parseFloat(document.getElementById('res-surface')?.value) || 0,
    prix_achat:           parseFloat(document.getElementById('res-prix')?.value) || 0,
    valeur_estimee:       parseFloat(document.getElementById('res-valeur')?.value) || 0,
    date_valeur_estimee:  document.getElementById('res-date-valeur')?.value || '',
    montant_credit:       parseFloat(document.getElementById('res-credit')?.value) || 0,
    duree_credit_mois:    parseFloat(document.getElementById('res-duree')?.value) || 0,
    taux_credit:          ta / 100,
    mensualite_assurance: parseFloat(document.getElementById('res-assur')?.value) || 0,
    numero_pret:          document.getElementById('res-numpret')?.value?.trim() || '',
    date_debut_credit:    document.getElementById('res-datecredit')?.value || '',
    credit_part_soldee:   document.getElementById('res-credit-solde')?.checked ? 1 : 0,
  };
  // Capturer l'id AVANT closeResidenceModal qui le remet à null
  const editId = _editingResidId;

  // Avertissement si 2e résidence principale
  if (data.type === 'principale' && !editId) {
    const existing = STATE.residences?.find(r => r.type === 'principale');
    if (existing) {
      if (!confirm('⚠ Vous avez déjà une résidence principale (' + existing.nom + '). Continuer quand même ?')) return;
    }
  }
  closeResidenceModal();
  setGlobalLoader(true, editId ? 'Mise à jour…' : 'Enregistrement…');
  try {
    if (editId) {
      const idx = STATE.residences.findIndex(r => r.id === editId);
      if (idx !== -1) STATE.residences[idx] = { ...STATE.residences[idx], ...data };
    } else {
      if (!STATE.residences) STATE.residences = [];
      STATE.residences.push({ id: newId('res'), ...data });
      history.replaceState(null, '', '#residences');
    }
    autoSaveToFile();
    render();
  } catch (err) { alert('Erreur : ' + (err.message || err)); }
  finally { setGlobalLoader(false); }
}

async function confirmDeleteResidenceFromModal() {
  if (!_editingResidId) return;
  const res = STATE.residences?.find(r => r.id === _editingResidId);
  if (!confirm('Supprimer "' + (res?.nom || '') + '" ?')) return;
  const id = _editingResidId;
  closeResidenceModal();
  await _deleteResidenceById(id);
}

async function confirmDeleteResidence(id) {
  const res = STATE.residences?.find(r => r.id === id);
  if (!confirm('Supprimer "' + (res?.nom || '') + '" ?')) return;
  await _deleteResidenceById(id);
}

async function _deleteResidenceById(id) {
  setGlobalLoader(true, 'Suppression…');
  try {
    STATE.residences = STATE.residences.filter(r => r.id !== id);
    history.replaceState(null, '', '#residences');
    autoSaveToFile();
    render();
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}

function openResidValeurModal(id) {
  _residValeurId = id;
  const res = STATE.residences?.find(r => r.id === id);
  if (!res) return;
  document.getElementById('resval-title').textContent = '📍 ' + esc(res.nom) + ' — Valeur estimée';
  document.getElementById('resval-montant').value = res.valeur_estimee || res.prix_achat || '';
  document.getElementById('resval-date').value    = new Date().toISOString().split('T')[0];
  document.getElementById('modal-resid-valeur').classList.remove('hidden');
  setTimeout(() => document.getElementById('resval-montant')?.focus(), 50);
}

function closeResidValeurModal() {
  document.getElementById('modal-resid-valeur').classList.add('hidden');
  _residValeurId = null;
}

async function saveResidValeur() {
  const montant = parseFloat(document.getElementById('resval-montant')?.value) || 0;
  const date    = document.getElementById('resval-date')?.value || '';
  if (!montant) { alert('La valeur estimée est obligatoire.'); return; }
  const id  = _residValeurId;
  const res = STATE.residences?.find(r => r.id === id);
  if (!res) return;
  closeResidValeurModal();
  setGlobalLoader(true, 'Mise à jour…');
  try {
    const updated = { ...res, valeur_estimee: montant, date_valeur_estimee: date };
    const idx = STATE.residences.findIndex(r => r.id === id);
    if (idx !== -1) STATE.residences[idx] = updated;
    autoSaveToFile();
    render();
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}

// ═══════════════════════════════════════════════════════════════════════════════
// IMMOBILIER LOCATIF
// ═══════════════════════════════════════════════════════════════════════════════

let _immoFilter      = { year: new Date().getFullYear(), type: '' };
let _immoGlobalYear  = new Date().getFullYear();
let _tvaFilter       = { year: new Date().getFullYear() };
let _loyerFreq       = 'mensuel'; // 'mensuel' | 'trimestriel' | 'personnalise'
let _periodicite     = 'mensuelle'; // 'mensuelle' | 'annuelle'
let _editingBienId   = null;
let _editingDepId    = null;
let _depBienId       = null;
let _editingTvaId    = null;

// ── Calculs financiers ────────────────────────────────────────────────────────

function immoMensualite(bien) {
  const C  = Number(bien.montant_credit || 0);
  const tm = Number(bien.taux_credit || 0) / 12;
  const n  = Number(bien.duree_credit_mois || 0);
  if (!C || !n) return 0;
  if (tm === 0) return C / n;
  return (C * tm) / (1 - Math.pow(1 + tm, -n));
}

function immoCapitalRestantDu(bien, now = new Date()) {
  const C = Number(bien.montant_credit || 0);
  const n = Number(bien.duree_credit_mois || 0);
  if (!C || !n || !bien.date_debut_credit) return C;
  const tm    = Number(bien.taux_credit || 0) / 12;
  const start = new Date(bien.date_debut_credit);
  const k     = Math.min(Math.max(0, (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth()), n);
  if (tm === 0) return C * (1 - k / n);
  return C * (Math.pow(1 + tm, n) - Math.pow(1 + tm, k)) / (Math.pow(1 + tm, n) - 1);
}

function immoCapitalRembourse(bien, now = new Date()) {
  const C = Number(bien.montant_credit || 0);
  return C > 0 ? Math.max(0, C - immoCapitalRestantDu(bien, now)) : 0;
}

function immoRentabilite(bien) {
  const mens    = immoMensualite(bien);
  const assur   = Number(bien.mensualite_assurance || 0);
  const assurPno = Number(bien.mensualite_assurance_pno || 0);
  const loyer   = Number(bien.loyer_annuel_ht || 0);
  const taxe    = Number(bien.taxe_fonciere || 0);
  const charges = Number(bien.charges_annuelles || 0);
  const prix    = Number(bien.prix_achat || 0);
  const creditAn  = (mens + assur) * 12;
  const cfAnnCred = loyer - taxe - charges - creditAn - assurPno * 12;
  const cfAnnPost = loyer - taxe - charges - assurPno * 12;
  return {
    mensCredit: mens, creditAn,
    rendBrut:       prix > 0 ? loyer / prix * 100 : 0,
    cfAnnCredit:    cfAnnCred,  cfMensCredit: cfAnnCred / 12,
    rendNetCredit:  prix > 0 ? cfAnnCred / prix * 100 : 0,
    cfAnnPost,      cfMensPost: cfAnnPost / 12,
    rendNetPost:    prix > 0 ? cfAnnPost / prix * 100 : 0,
  };
}

function immoLoyersHtYtd(bienId, year) {
  const yStart = new Date(year, 0, 1);
  const yEnd   = new Date(year, 11, 31, 23, 59, 59);
  // parseLocalDate : évite le décalage UTC en parsant yyyy-MM-dd comme date locale
  const parseLocalDate = s => { const p = String(s).split('T')[0].split('-'); return new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2])); };
  return STATE.depenses_immo
    .filter(d => d.bien_id === bienId && d.type === 'loyer' && d.periode_debut && d.periode_fin)
    .reduce((sum, d) => {
      const s = parseLocalDate(d.periode_debut), e = parseLocalDate(d.periode_fin);
      if (e < yStart || s > yEnd) return sum;
      const oS = s < yStart ? yStart : s, oE = e > yEnd ? yEnd : e;
      const tot = (e - s) / 86400000 + 1, ov = (oE - oS) / 86400000 + 1;
      return sum + Number(d.montant_ht || 0) * (ov / tot);
    }, 0);
}

function immoDepensesYtd(bienId, year) {
  return STATE.depenses_immo
    .filter(d => d.bien_id === bienId && d.type !== 'loyer' && d.date && new Date(d.date).getFullYear() === year)
    .reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
}

// Mois avec au moins 1 loyer reçu (basé sur la période couverte, pas la date de paiement)
function immoLoyerTrackedMonths(bienId, year) {
  const months = new Set();
  const parseLD = s => { const p = String(s).split('T')[0].split('-'); return new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2])); };
  const yStart = new Date(year, 0, 1), yEnd = new Date(year, 11, 31, 23, 59, 59);
  STATE.depenses_immo
    .filter(d => d.bien_id === bienId && d.type === 'loyer' && d.periode_debut && d.periode_fin)
    .forEach(d => {
      const s = parseLD(d.periode_debut), e = parseLD(d.periode_fin);
      if (e < yStart || s > yEnd) return;
      // Compter chaque mois calendaire de l'année couvert par ce loyer
      let cur = new Date(Math.max(s, yStart));
      cur = new Date(cur.getFullYear(), cur.getMonth(), 1);
      const fin = new Date(Math.min(e, yEnd));
      while (cur <= fin) {
        if (cur.getFullYear() === year) months.add(cur.getMonth());
        cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
      }
    });
  return months.size;
}

// Mois avec au moins 1 charge/échéance/assurance payée
function immoChargesTrackedMonths(bienId, year) {
  const months = new Set();
  STATE.depenses_immo
    .filter(d => d.bien_id === bienId && d.type !== 'loyer' && d.date)
    .forEach(d => {
      if (new Date(d.date).getFullYear() === year) months.add(new Date(d.date).getMonth());
    });
  return months.size;
}

function immoRentabiliteReelle(bienId, year) {
  const bien = STATE.biens_immo.find(b => b.id === bienId);
  if (!bien) return null;
  const loyersHt = immoLoyersHtYtd(bienId, year);
  const prix     = Number(bien.prix_achat || 0);
  const moisLoyers = immoLoyerTrackedMonths(bienId, year);
  // Pour les dépenses mensuelles : mois écoulés dans l'année (pas nb de mois avec transactions)
  const now = new Date();
  const moisEcoules = year < now.getFullYear() ? 12 : (year === now.getFullYear() ? now.getMonth() + 1 : 0);

  // Toutes dépenses non-loyer de l'année (par date de paiement)
  const nonLoyerDeps = STATE.depenses_immo.filter(
    d => d.bien_id === bienId && d.type !== 'loyer' && d.date && new Date(d.date).getFullYear() === year
  );
  const depenses = nonLoyerDeps.reduce((s, d) => s + Number(d.montant_ttc || 0), 0);

  // Taxe foncière : fallback sur champ statique si aucune transaction de ce type
  const hasTaxeTx = nonLoyerDeps.some(d => d.type === 'taxe_fonciere');
  const taxe      = hasTaxeTx ? 0 : Number(bien.taxe_fonciere || 0);

  const cfReel = loyersHt - depenses; // réel = uniquement transactions saisies, pas de taxe statique

  // Projection : chaque type annualisé par SES PROPRES mois
  const DEP_TYPES = ['echeance_pret', 'assurance', 'assurance_pno', 'taxe_fonciere', 'charge'];
  const depDetail = {}; // { type: { ytd, projAn, mois } }
  let depAnn = 0;
  DEP_TYPES.forEach(t => {
    const tDeps = nonLoyerDeps.filter(d => d.type === t);
    const ann   = tDeps.filter(d => d.periodicite === 'annuelle').reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
    const mens  = tDeps.filter(d => d.periodicite !== 'annuelle');
    const mensYtd = mens.reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
    // Diviser par mois écoulés (pas par nb de mois avec transactions)
    const mensAnn = moisEcoules > 0 ? (mensYtd / moisEcoules) * 12 : 0;
    const projAn = ann + mensAnn;
    depDetail[t] = { ytd: ann + mensYtd, projAn, mois: moisEcoules };
    depAnn += projAn;
  });
  // Taxe foncière statique si pas de transactions → ytd: 0 (pas réel), projAn: taxe
  if (!hasTaxeTx && taxe > 0) {
    depDetail['taxe_fonciere'] = { ytd: 0, projAn: taxe, mois: 0, fallback: true };
    depAnn += taxe;
  }

  let loyersAnn = 0, cfProjete = 0, rendProjete = 0;
  if (moisLoyers > 0) loyersAnn = (loyersHt / moisLoyers) * 12;
  if (moisLoyers > 0 || depenses > 0) {
    cfProjete   = loyersAnn - depAnn;
    rendProjete = prix > 0 ? cfProjete / prix * 100 : 0;
  }

  // moisCharges = max des mois mensuels (pour compatibilité affichage)
  const moisCharges = Math.max(0, ...DEP_TYPES.map(t => depDetail[t]?.mois || 0));

  return { loyersHt, depenses, taxe, cfReel, moisLoyers, moisCharges, loyersAnn, depAnn, depDetail, cfProjete, rendProjete };
}

// ── Dépenses générales (CFE, comptable, etc.) ─────────────────────────────────

const GEN_DEP_TYPES = {
  cfe:         'CFE',
  comptable:   'Comptable / Expert',
  logiciel:    'Logiciel / Abonnement',
  assurance:   'Assurance globale',
  frais_divers:'Frais divers',
};

function immoDepGeneralesYtd(year) {
  return STATE.depenses_immo
    .filter(d => d.bien_id === '__general__' && d.date && new Date(d.date).getFullYear() === year)
    .reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
}

function immoDepGeneralesForYear(year) {
  return STATE.depenses_immo
    .filter(d => d.bien_id === '__general__' && d.date && new Date(d.date).getFullYear() === year)
    .sort((a, b) => b.date.localeCompare(a.date));
}

// ── Dashboard card ────────────────────────────────────────────────────────────

// ── Vue globale consolidée ────────────────────────────────────────────────────

function immoGlobalStats(year) {
  const now = new Date();
  const parseLD = s => { const p = String(s).split('T')[0].split('-'); return new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2])); };

  // Patrimoine
  let brut = 0, crd = 0, loyerAnnHtTot = 0, taxeTot = 0;
  let cfAnnCredit = 0, cfAnnPost = 0;
  STATE.biens_immo.forEach(b => {
    brut          += Number(b.prix_achat || 0);
    crd           += immoCapitalRestantDu(b, now);
    loyerAnnHtTot += Number(b.loyer_annuel_ht || 0);
    taxeTot       += Number(b.taxe_fonciere || 0);
    const r = immoRentabilite(b);
    cfAnnCredit += r.cfAnnCredit;
    cfAnnPost   += r.cfAnnPost;
  });
  const equity        = brut - crd;
  const rendBrut      = brut > 0 ? loyerAnnHtTot / brut * 100 : 0;
  const rendNetCredit = brut > 0 ? cfAnnCredit / brut * 100 : 0;
  const rendNetPost   = brut > 0 ? cfAnnPost   / brut * 100 : 0;
  const pctRemb       = brut > 0 ? Math.round(equity / brut * 100) : 0; // equity = capital remboursé uniquement si brut = montant crédit

  // Réel global — on somme les cfReel individuels (qui gèrent la TF correctement)
  let loyersHtTot = 0, depTot = 0, cfReelTot = 0;
  STATE.biens_immo.forEach(b => {
    const rr = immoRentabiliteReelle(b.id, year);
    if (!rr) return;
    loyersHtTot += rr.loyersHt;
    depTot      += rr.depenses + rr.taxe; // taxe = réelle saisie ou 0 si fallback
    cfReelTot   += rr.cfReel;
  });
  // Dépenses générales (CFE, comptable…) déduites du CF global
  const depGeneralesTot = immoDepGeneralesYtd(year);
  depTot    += depGeneralesTot;
  cfReelTot -= depGeneralesTot;

  // Mois loyers globaux (union des mois couverts par n'importe quel bien)
  const moisLoyerSet = new Set();
  const yStart = new Date(year, 0, 1), yEnd = new Date(year, 11, 31, 23, 59, 59);
  STATE.depenses_immo
    .filter(d => d.type === 'loyer' && d.bien_id !== '__tva__' && d.bien_id !== '__general__' && d.periode_debut && d.periode_fin)
    .forEach(d => {
      const s = parseLD(d.periode_debut), e = parseLD(d.periode_fin);
      if (e < yStart || s > yEnd) return;
      let cur = new Date(Math.max(s, yStart));
      cur = new Date(cur.getFullYear(), cur.getMonth(), 1);
      const fin = new Date(Math.min(e, yEnd));
      while (cur <= fin) { if (cur.getFullYear() === year) moisLoyerSet.add(cur.getMonth()); cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1); }
    });
  const moisLoyers = moisLoyerSet.size;

  // Mois charges globaux
  const moisChargeSet = new Set();
  STATE.depenses_immo
    .filter(d => d.type !== 'loyer' && d.bien_id !== '__tva__' && d.bien_id !== '__general__' && d.date)
    .forEach(d => { if (new Date(d.date).getFullYear() === year) moisChargeSet.add(new Date(d.date).getMonth()); });
  const moisCharges = moisChargeSet.size;

  // Somme des cfProjete individuels — chaque bien utilise ses propres mois déclarés
  let loyersAnn = 0, depAnn = 0, cfProjete = 0;
  STATE.biens_immo.forEach(b => {
    const rr = immoRentabiliteReelle(b.id, year);
    if (!rr) return;
    loyersAnn += rr.loyersAnn;
    depAnn    += rr.depAnn;
    cfProjete += rr.cfProjete;
  });
  const rendProjete = brut > 0 ? cfProjete / brut * 100 : 0;

  return {
    brut, crd, equity, pctRemb,
    rendBrut, rendNetCredit, rendNetPost, cfAnnCredit, cfAnnPost,
    loyersHtTot, depTot, taxeTot, cfReelTot, depGeneralesTot,
    moisLoyers, moisCharges, loyersAnn, depAnn, cfProjete, rendProjete,
    nbBiens: STATE.biens_immo.length,
  };
}

function immoGlobalBloc() {
  if (!STATE.biens_immo.length) return '';
  const year = _immoGlobalYear;
  const g    = immoGlobalStats(year);
  const cc   = v => v >= 0 ? 'text-emerald-400' : 'text-red-400';
  const fmtC = v => (v >= 0 ? '+' : '') + fmt(Math.round(v));
  const fmtP = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  const yBtns = [year - 1, year, year + 1].map(y =>
    `<button onclick="_immoGlobalYear=${y};setEl('immo-global-bloc',immoGlobalBloc())"
      class="px-2 py-1 rounded text-xs ${y === year ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}">${y}</button>`).join('');
  const hasCr = g.crd > 0;

  return `
  <div id="immo-global-bloc" class="space-y-4">

    <!-- Patrimoine -->
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">🏦 Patrimoine immobilier · ${g.nbBiens} bien${g.nbBiens > 1 ? 's' : ''}</h2>
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div>
          <p class="text-slate-500 text-xs mb-1">Valeur brute</p>
          <p class="text-white font-bold text-lg">${fmt(g.brut)}</p>
          <p class="text-slate-600 text-xs">Prix d'achat total</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Capital remboursé</p>
          <p class="text-emerald-400 font-bold text-lg">${fmt(Math.round(g.equity))}</p>
          <p class="text-slate-600 text-xs">Equity constituée</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Capital restant dû</p>
          <p class="${hasCr ? 'text-amber-400' : 'text-slate-400'} font-bold text-lg">${fmt(Math.round(g.crd))}</p>
          <p class="text-slate-600 text-xs">Engagement crédit</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs mb-1">Valeur nette</p>
          <p class="text-white font-bold text-lg">${fmt(Math.round(g.brut - g.crd))}</p>
          <p class="text-slate-600 text-xs">Brut − restant dû</p>
        </div>
      </div>
      ${hasCr ? `
      <div class="w-full bg-slate-700 rounded-full h-2">
        <div class="bg-emerald-500 h-2 rounded-full transition-all" style="width:${Math.min(g.pctRemb, 100)}%"></div>
      </div>
      <p class="text-slate-500 text-xs mt-1.5 text-right">${g.pctRemb}% du capital remboursé</p>` : ''}
    </div>

    <!-- Rentabilité théorique + réelle côte à côte -->
    <div class="grid gap-4 lg:grid-cols-2">

      <!-- Théorique -->
      <div class="bg-slate-800 rounded-xl p-5">
        <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">📈 Rentabilité théorique</h2>
        <table class="w-full text-sm">
          <thead class="text-slate-500 text-xs border-b border-slate-700">
            <tr>
              <th class="text-left py-2 font-medium">Indicateur</th>
              ${hasCr ? '<th class="text-right py-2 font-medium">Pendant crédit</th>' : ''}
              <th class="text-right py-2 font-medium">Post crédit</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-700/40">
            <tr>
              <td class="py-2.5 text-slate-300">Rendement brut</td>
              ${hasCr ? `<td class="py-2.5 text-right text-emerald-400">${g.rendBrut.toFixed(2)}%</td>` : ''}
              <td class="py-2.5 text-right text-emerald-400">${g.rendBrut.toFixed(2)}%</td>
            </tr>
            <tr>
              <td class="py-2.5 text-slate-300">Rendement net</td>
              ${hasCr ? `<td class="py-2.5 text-right font-semibold ${cc(g.rendNetCredit)}">${fmtP(g.rendNetCredit)}</td>` : ''}
              <td class="py-2.5 text-right font-semibold ${cc(g.rendNetPost)}">${fmtP(g.rendNetPost)}</td>
            </tr>
            <tr>
              <td class="py-2.5 text-slate-300">Cashflow annuel</td>
              ${hasCr ? `<td class="py-2.5 text-right ${cc(g.cfAnnCredit)}">${fmtC(g.cfAnnCredit)}</td>` : ''}
              <td class="py-2.5 text-right ${cc(g.cfAnnPost)}">${fmtC(g.cfAnnPost)}</td>
            </tr>
            <tr>
              <td class="py-2.5 text-slate-300">Cashflow mensuel</td>
              ${hasCr ? `<td class="py-2.5 text-right font-semibold ${cc(g.cfAnnCredit / 12)}">${fmtC(g.cfAnnCredit / 12)}/mois</td>` : ''}
              <td class="py-2.5 text-right font-semibold ${cc(g.cfAnnPost / 12)}">${fmtC(g.cfAnnPost / 12)}/mois</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Réel -->
      <div class="bg-slate-800 rounded-xl p-5">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider">📊 Réel ${year}</h2>
          <div class="flex gap-1">${yBtns}</div>
        </div>
        ${(g.moisLoyers === 0 && g.moisCharges === 0) ? `
          <p class="text-slate-500 text-sm py-6 text-center">Aucune donnée saisie pour ${year}</p>` : `
        <div class="grid grid-cols-2 gap-3">
          <div class="bg-slate-700/40 rounded-lg p-3">
            <p class="text-slate-400 text-xs mb-1">Loyers HT perçus</p>
            <p class="text-emerald-400 font-bold">${fmt(Math.round(g.loyersHtTot))}</p>
            <p class="text-slate-600 text-xs">${g.moisLoyers} loyer${g.moisLoyers > 1 ? 's' : ''} saisi${g.moisLoyers > 1 ? 's' : ''}</p>
          </div>
          <div class="bg-slate-700/40 rounded-lg p-3">
            <p class="text-slate-400 text-xs mb-1">Dépenses réelles</p>
            <p class="text-red-400 font-bold">−${fmt(Math.round(g.depTot))}</p>
            <p class="text-slate-600 text-xs">${g.moisCharges} mois</p>
          </div>
          <div class="bg-slate-700/40 rounded-lg p-3">
            <p class="text-slate-400 text-xs mb-1">Cashflow réel YTD</p>
            <p class="${cc(g.cfReelTot)} font-bold">${fmtC(Math.round(g.cfReelTot))}</p>
            <p class="text-slate-500 text-xs mt-0.5">${g.moisLoyers > 0 && g.moisCharges > 0 ? fmtC(Math.round(g.cfReelTot / Math.max(g.moisLoyers, g.moisCharges))) + '/mois moy.' : 'données partielles'}</p>
          </div>
          <div class="bg-slate-700/40 rounded-lg p-3 ${g.moisLoyers !== g.moisCharges ? 'border border-blue-500/30' : ''}">
            <p class="text-slate-400 text-xs mb-1">Cashflow projeté</p>
            <p class="${cc(g.cfProjete)} font-bold">${fmtC(Math.round(g.cfProjete / 12))}/mois</p>
            <p class="text-slate-500 text-xs mt-0.5">${fmtC(Math.round(g.cfProjete))}/an · ${g.rendProjete.toFixed(2)}%</p>
            ${g.moisLoyers !== g.moisCharges ? `
            <div class="mt-1.5 pt-1.5 border-t border-slate-600/50 space-y-0.5">
              <p class="text-slate-600 text-xs">↑ ${fmtC(Math.round(g.loyersAnn / 12))}/mois loyers (${g.moisLoyers}m)</p>
              <p class="text-slate-600 text-xs">↓ ${fmt(Math.round(g.depAnn / 12))}/mois charges (${g.moisCharges}m)</p>
            </div>` : ''}
          </div>
        </div>`}
      </div>
    </div>

    <!-- Charges générales -->
    <div class="bg-slate-800 rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider">🧾 Charges générales ${year}</h2>
        <button onclick="openDepGeneraleModal()" class="btn-primary text-xs px-2 py-1">+ Ajouter</button>
      </div>
      <div id="immo-dep-generales-list">${immoDepGeneralesList(year)}</div>
    </div>

  </div>`;
}

function immoDepGeneralesList(year) {
  const deps = immoDepGeneralesForYear(year);
  const cc   = v => v >= 0 ? 'text-emerald-400' : 'text-red-400';
  if (!deps.length) return `<p class="text-slate-500 text-sm text-center py-4">Aucune charge générale saisie pour ${year} · CFE, comptable, logiciel…</p>`;
  const total = deps.reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
  return `
    <div class="space-y-2">
      ${deps.map(d => `
        <div class="flex items-center justify-between bg-slate-700/40 rounded-lg px-3 py-2">
          <div class="flex items-center gap-3 min-w-0">
            <span class="text-slate-400 text-xs flex-shrink-0">${d.date?.slice(0,10) || ''}</span>
            <span class="text-white text-sm truncate">${GEN_DEP_TYPES[d.type] || d.type}</span>
            ${d.note ? `<span class="text-slate-500 text-xs truncate">${esc(d.note)}</span>` : ''}
          </div>
          <div class="flex items-center gap-3 flex-shrink-0">
            <span class="text-red-400 font-medium text-sm">−${fmt(Math.round(Number(d.montant_ttc || 0)))}</span>
            <button onclick="openDepGeneraleModal('${d.id}')" class="text-slate-400 hover:text-blue-400 text-xs" title="Modifier">✏</button>
            <button onclick="confirmDeleteDepGenerale('${d.id}')" class="text-slate-500 hover:text-red-400 text-xs" title="Supprimer">✕</button>
          </div>
        </div>`).join('')}
      <div class="flex justify-between items-center pt-2 border-t border-slate-700">
        <span class="text-slate-400 text-sm">Total charges générales</span>
        <span class="text-red-400 font-bold">−${fmt(Math.round(total))}</span>
      </div>
    </div>`;
}

function immoDashboardCard() {
  if (!STATE.biens_immo.length) return `
    <div class="bg-slate-800 rounded-xl p-5 text-center cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#immo')">
      <p class="text-slate-400 text-sm">Aucun bien immobilier enregistré</p>
      <p class="text-slate-500 text-xs mt-1">Cliquer pour ajouter</p>
    </div>`;
  const now = new Date();
  let brute = 0, crd = 0, cf = 0;
  STATE.biens_immo.forEach(b => {
    brute += Number(b.prix_achat || 0);
    crd   += immoCapitalRestantDu(b, now);
    cf    += immoRentabilite(b).cfMensCredit;
  });
  const equity = brute - crd;
  const cfCol  = cf >= 0 ? 'text-emerald-400' : 'text-red-400';
  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#immo')">
        <p class="text-slate-400 text-xs mb-1">Valeur brute</p>
        <p class="text-white font-bold text-lg">${fmt(brute)}</p>
        <p class="text-slate-500 text-xs">${STATE.biens_immo.length} bien${STATE.biens_immo.length > 1 ? 's' : ''}</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#immo')">
        <p class="text-slate-400 text-xs mb-1">Equity</p>
        <p class="text-emerald-400 font-bold text-lg">${fmt(equity)}</p>
        <p class="text-slate-500 text-xs">Capital remboursé</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#immo')">
        <p class="text-slate-400 text-xs mb-1">Engagement crédit</p>
        <p class="text-amber-400 font-bold text-lg">${fmt(crd)}</p>
        <p class="text-slate-500 text-xs">Restant dû total</p>
      </div>
      <div class="bg-slate-800 rounded-xl p-4 cursor-pointer hover:bg-slate-750 transition" onclick="navigate('#immo')">
        <p class="text-slate-400 text-xs mb-1">Cashflow / mois</p>
        <p class="${cfCol} font-bold text-lg">${cf >= 0 ? '+' : ''}${fmt(cf)}</p>
        <p class="text-slate-500 text-xs">Théorique (crédit)</p>
      </div>
    </div>`;
}

// ── Vue liste ─────────────────────────────────────────────────────────────────

function renderImmo(app) {
  app.innerHTML = `
    ${navbar()}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-lg sm:text-2xl font-bold text-white">🏠 Immobilier Locatif</h1>
        <button onclick="openBienImmoModal()" class="btn-primary text-xs sm:text-sm px-2 py-1 sm:px-3 sm:py-1.5 flex-shrink-0">+ Ajouter</button>
      </div>

      ${STATE.biens_immo.length ? `
        ${immoGlobalBloc()}

        <div>
          <h2 class="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-3">Mes biens</h2>
          <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            ${STATE.biens_immo.map(b => bienImmoCard(b)).join('')}
          </div>
        </div>` : `
        <div class="bg-slate-800 rounded-xl p-12 text-center">
          <p class="text-4xl mb-4">🏠</p>
          <p class="text-slate-300 text-lg font-medium mb-2">Aucun bien immobilier</p>
          <p class="text-slate-500 text-sm mb-6">Ajoutez votre premier bien pour démarrer le suivi de rentabilité</p>
          <button onclick="openBienImmoModal()" class="btn-primary">+ Ajouter un bien</button>
        </div>`}

      <div id="immo-tva-bloc">${immoTvaBloc()}</div>
    </div>
    ${modalBienImmo()}
    ${modalTvaVersement()}
    ${modalDepGenerale()}`;
}

function bienImmoCard(bien) {
  const r    = immoRentabilite(bien);
  const rr   = immoRentabiliteReelle(bien.id, new Date().getFullYear());
  const cap  = immoCapitalRembourse(bien);
  const prix = Number(bien.prix_achat || 0);
  const surf = Number(bien.surface_m2 || 0);
  const hasCr = Number(bien.montant_credit || 0) > 0;
  const hasReel = rr.moisLoyers > 0 || rr.moisCharges > 0;
  const cfVal  = hasReel ? rr.cfReel : r.cfMensCredit * 12;
  const cfCol  = cfVal >= 0 ? 'text-emerald-400' : 'text-red-400';
  const rdCol  = r.rendNetCredit >= 0 ? 'text-emerald-400' : 'text-red-400';
  const cfLabel = hasReel ? 'CF réel YTD' : 'CF théo. annuel';
  const cfText  = hasReel
    ? `${cfVal >= 0 ? '+' : ''}${fmt(Math.round(cfVal))}`
    : `${cfVal >= 0 ? '+' : ''}${fmt(Math.round(cfVal))} <span class="text-slate-600 font-normal text-xs">est.</span>`;
  return `
    <div class="bg-slate-800 rounded-xl p-5 hover:bg-slate-750 transition cursor-pointer" onclick="navigate('#immo/${bien.id}')">
      <div class="flex items-start justify-between mb-4">
        <div class="min-w-0">
          <h3 class="text-white font-semibold text-base truncate">${esc(bien.nom)}</h3>
          <p class="text-slate-400 text-xs mt-0.5">
            ${surf ? surf + ' m²' : ''}${surf && prix ? ' · ' : ''}${prix ? fmt(prix) : ''}
            ${surf && prix ? ' <span class="text-slate-600">· ' + Math.round(prix / surf) + '€/m²</span>' : ''}
          </p>
        </div>
        <span class="text-blue-400 text-xs ml-2 flex-shrink-0">Voir →</span>
      </div>
      <div class="grid grid-cols-3 gap-3">
        <div>
          <p class="text-slate-500 text-xs">${cfLabel}</p>
          <p class="${cfCol} font-bold text-sm">${cfText}</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs">Rdt net</p>
          <p class="${rdCol} font-bold text-sm">${r.rendNetCredit.toFixed(2)}%</p>
        </div>
        <div>
          <p class="text-slate-500 text-xs">Capital remb.</p>
          <p class="text-white font-bold text-sm">${hasCr ? fmt(cap) : '—'}</p>
        </div>
      </div>
    </div>`;
}

// ── Vue détail ────────────────────────────────────────────────────────────────

function renderImmoDetail(app, bienId) {
  const bien = STATE.biens_immo.find(b => b.id === bienId);
  if (!bien) { navigate('#immo'); return; }
  _immoFilter.type = '';
  const hasCr = Number(bien.montant_credit || 0) > 0;
  app.innerHTML = `
    ${navbar(`<a href="#immo" onclick="navigate('#immo');return false;" class="text-slate-400 hover:text-white text-sm">← Mes biens</a>`)}
    <div class="max-w-screen-2xl mx-auto px-4 py-8 space-y-6">
      <div class="flex items-start justify-between gap-4">
        <div>
          <h1 class="text-lg sm:text-2xl font-bold text-white truncate">${esc(bien.nom)}</h1>
          <p class="text-slate-400 text-sm mt-0.5">${bien.surface_m2 ? bien.surface_m2 + ' m²' : ''} · Acheté ${fmt(Number(bien.prix_achat))}</p>
        </div>
        <div class="flex gap-2 flex-shrink-0">
          <button onclick="openBienImmoModal('${bienId}')" class="btn-secondary text-sm">✏ Modifier</button>
          <button onclick="confirmDeleteBienImmo('${bienId}')" class="btn-secondary text-sm text-red-400">✕</button>
        </div>
      </div>
      ${immoBloc1(bien)}
      <div class="grid gap-6 lg:grid-cols-2">
        ${immoBloc2(bien)}
        <div id="immo-reel">${immoBloc3(bienId)}</div>
      </div>
      ${hasCr ? immoBloc4(bien) : ''}
      ${hasCr ? immoEcheancesBloc(bien) : ''}
      <div>
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-lg font-semibold text-white">📋 Dépenses & Loyers</h2>
          <button onclick="openDepenseImmoModal('${bienId}')" class="btn-primary text-sm">+ Ajouter</button>
        </div>
        <div id="immo-dep-table">${immoDepensesTable(bienId)}</div>
      </div>
    </div>
    ${modalBienImmo()}
    ${modalDepenseImmo()}
    ${modalTvaVersement()}`;
}

function immoBloc1(bien) {
  const mens  = immoMensualite(bien);
  const hasCr = Number(bien.montant_credit || 0) > 0;
  const row   = (label, val) => `<div><p class="text-slate-500 text-xs">${label}</p><p class="text-white font-medium text-sm">${val}</p></div>`;
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Caractéristiques</h2>
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        ${row('Surface', bien.surface_m2 ? bien.surface_m2 + ' m²' : '—')}
        ${row("Prix d'achat", fmt(Number(bien.prix_achat || 0)))}
        ${row('Loyer HT / mois', '<span class="text-emerald-400">' + fmt(Number(bien.loyer_annuel_ht || 0) / 12) + '</span>')}
        ${row('Loyer annuel HT', fmt(Number(bien.loyer_annuel_ht || 0)))}
        ${row('Taxe foncière', fmt(Number(bien.taxe_fonciere || 0)) + '/an')}
        ${row('Charges prévis.', fmt(Number(bien.charges_annuelles || 0)) + '/an')}
        ${hasCr ? `
        ${row('Montant emprunté', fmt(Number(bien.montant_credit)))}
        ${row('Durée crédit', bien.duree_credit_mois + ' mois')}
        ${row('Taux annuel', (Number(bien.taux_credit) * 100).toFixed(2) + '%')}
        ${row('Mensualité crédit', '<span class="text-amber-400">' + fmt(mens) + '/mois</span>')}
        ${row('Assurance crédit', fmt(Number(bien.mensualite_assurance || 0)) + '/mois')}
        ${Number(bien.mensualite_assurance_pno || 0) > 0 ? row('Assurance PNO', fmt(Number(bien.mensualite_assurance_pno)) + '/mois') : ''}
        ${bien.numero_pret ? row('N° prêt', `<span class="num">${esc(bien.numero_pret)}</span>`) : ''}
        ${bien.date_debut_credit ? row('Début crédit', bien.date_debut_credit) : ''}
        ${bien.numero_contrat_assurance ? row('N° contrat assurance', `<span class="num">${esc(bien.numero_contrat_assurance)}</span>`) : ''}
        ` : ''}
      </div>
    </div>`;
}

function immoBloc2(bien) {
  const r     = immoRentabilite(bien);
  const hasCr = Number(bien.montant_credit || 0) > 0;
  const cc    = v => v >= 0 ? 'text-emerald-400' : 'text-red-400';
  const fmtCf = v => (v >= 0 ? '+' : '') + fmt(v);
  const fmtPct = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Rentabilité théorique</h2>
      <table class="w-full text-sm">
        <thead class="text-slate-400 text-xs border-b border-slate-700">
          <tr>
            <th class="text-left py-2 font-medium">Indicateur</th>
            ${hasCr ? '<th class="text-right py-2 font-medium">Pendant crédit</th>' : ''}
            <th class="text-right py-2 font-medium">Post crédit</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-700/40">
          <tr>
            <td class="py-2.5 text-slate-300">Rendement brut</td>
            ${hasCr ? '<td class="py-2.5 text-right text-emerald-400">' + r.rendBrut.toFixed(2) + '%</td>' : ''}
            <td class="py-2.5 text-right text-emerald-400">${r.rendBrut.toFixed(2)}%</td>
          </tr>
          <tr>
            <td class="py-2.5 text-slate-300">Rendement net</td>
            ${hasCr ? '<td class="py-2.5 text-right font-semibold ' + cc(r.rendNetCredit) + '">' + fmtPct(r.rendNetCredit) + '</td>' : ''}
            <td class="py-2.5 text-right font-semibold ${cc(r.rendNetPost)}">${fmtPct(r.rendNetPost)}</td>
          </tr>
          <tr>
            <td class="py-2.5 text-slate-300">Cashflow annuel</td>
            ${hasCr ? '<td class="py-2.5 text-right ' + cc(r.cfAnnCredit) + '">' + fmtCf(r.cfAnnCredit) + '</td>' : ''}
            <td class="py-2.5 text-right ${cc(r.cfAnnPost)}">${fmtCf(r.cfAnnPost)}</td>
          </tr>
          <tr>
            <td class="py-2.5 text-slate-300">Cashflow mensuel</td>
            ${hasCr ? '<td class="py-2.5 text-right font-semibold ' + cc(r.cfMensCredit) + '">' + fmtCf(r.cfMensCredit) + '/mois</td>' : ''}
            <td class="py-2.5 text-right font-semibold ${cc(r.cfMensPost)}">${fmtCf(r.cfMensPost)}/mois</td>
          </tr>
        </tbody>
      </table>
    </div>`;
}

function immoBloc3(bienId) {
  const year = _immoFilter.year;
  const r    = immoRentabiliteReelle(bienId, year);
  if (!r) return '';
  const cc    = v => v >= 0 ? 'text-emerald-400' : 'text-red-400';
  const fmtCf = v => (v >= 0 ? '+' : '') + fmt(v);
  const yBtns = [year - 1, year, year + 1].map(y =>
    `<button onclick="_immoFilter.year=${y};setEl('immo-reel',immoBloc3('${bienId}'))"
      class="px-2 py-1 rounded text-xs ${y === year ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}">${y}</button>`).join('');
  return `
    <div class="bg-slate-800 rounded-xl p-5 h-full">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider">Réel ${year}</h2>
        <div class="flex gap-1">${yBtns}</div>
      </div>
      ${(r.moisLoyers === 0 && r.moisCharges === 0) ? `<p class="text-slate-500 text-sm py-6 text-center">Aucune dépense saisie pour ${year}</p>` : `
      <div class="grid grid-cols-2 gap-3">
        <div class="bg-slate-700/40 rounded-lg p-3">
          <p class="text-slate-400 text-xs mb-1">Loyers HT perçus</p>
          <p class="text-emerald-400 font-bold">${fmt(Math.round(r.loyersHt))}</p>
          <p class="text-slate-600 text-xs">${r.moisLoyers} loyer${r.moisLoyers > 1 ? 's' : ''} saisi${r.moisLoyers > 1 ? 's' : ''}</p>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3">
          <p class="text-slate-400 text-xs mb-1">Dépenses réelles YTD</p>
          <p class="text-red-400 font-bold">−${fmt(Math.round(r.depenses))}</p>
          <p class="text-slate-600 text-xs">${r.moisLoyers} mois de loyers · ${r.moisCharges} mois écoulés</p>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3 col-span-2">
          <p class="text-slate-400 text-xs mb-2">Cashflow réel YTD</p>
          <div class="space-y-1 mb-2">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Loyers HT perçus</span>
              <span class="text-emerald-400 font-medium">+${fmt(Math.round(r.loyersHt))}</span>
            </div>
            ${['echeance_pret','assurance','assurance_pno','taxe_fonciere','charge'].map(t => {
              const d = r.depDetail?.[t];
              if (!d || d.ytd === 0) return '';
              const LABELS = { echeance_pret: 'Échéance prêt', assurance: 'Assurance crédit', assurance_pno: 'Assurance PNO', taxe_fonciere: 'Taxe Foncière', charge: 'Charge' };
              return `<div class="flex justify-between text-xs">
                <span class="text-slate-400">${LABELS[t]}</span>
                <span class="text-red-400">−${fmt(Math.round(d.ytd))}</span>
              </div>`;
            }).join('')}
          </div>
          <div class="border-t border-slate-600 pt-2 flex justify-between items-baseline">
            <span class="text-slate-300 text-xs font-medium">= CF réel YTD</span>
            <div class="text-right">
              <span class="${cc(r.cfReel)} font-bold text-base">${fmtCf(Math.round(r.cfReel))}</span>
              ${r.moisLoyers > 0 ? `<p class="text-slate-500 text-xs">${fmtCf(Math.round(r.cfReel / r.moisLoyers))}/mois moy.</p>` : ''}
            </div>
          </div>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3 col-span-2">
          <p class="text-slate-400 text-xs mb-2">Cashflow projeté</p>
          <div class="space-y-1 mb-2">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Loyer (${r.moisLoyers} mois)</span>
              <span class="text-emerald-400 font-medium">+${fmt(Math.round(r.loyersAnn / 12))}/mois</span>
            </div>
            ${['echeance_pret','assurance','assurance_pno','taxe_fonciere','charge'].map(t => {
              const d = r.depDetail?.[t];
              if (!d || d.projAn === 0) return '';
              const LABELS = { echeance_pret: 'Échéance prêt', assurance: 'Assurance crédit', assurance_pno: 'Assurance PNO', taxe_fonciere: 'Taxe Foncière', charge: 'Charge' };
              const detail = d.fallback ? 'statique' : d.mois > 0 ? `${d.mois} mois` : 'annuelle';
              return `<div class="flex justify-between text-xs">
                <span class="text-slate-400">${LABELS[t]} (${detail})</span>
                <span class="text-red-400">−${fmt(Math.round(d.projAn / 12))}/mois</span>
              </div>`;
            }).join('')}
          </div>
          <div class="border-t border-slate-600 pt-2 flex justify-between items-baseline">
            <span class="text-slate-300 text-xs font-medium">= CF projeté</span>
            <div class="text-right">
              <span class="${cc(r.cfProjete)} font-bold text-base">${fmtCf(Math.round(r.cfProjete / 12))}/mois</span>
              <p class="text-slate-500 text-xs">${fmtCf(Math.round(r.cfProjete))}/an · ${r.rendProjete.toFixed(2)}%</p>
            </div>
          </div>
        </div>
      </div>`}
    </div>`;
}

function immoBloc4(bien) {
  const C    = Number(bien.montant_credit || 0);
  const rdu  = immoCapitalRestantDu(bien);
  const remb = Math.max(0, C - rdu);
  const pct  = C > 0 ? Math.round(remb / C * 100) : 0;
  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Capital crédit</h2>
      <div class="grid grid-cols-3 gap-4 text-center mb-4">
        <div><p class="text-slate-500 text-xs">Emprunté</p><p class="text-white font-bold text-base">${fmt(C)}</p></div>
        <div><p class="text-slate-500 text-xs">Remboursé</p><p class="text-emerald-400 font-bold text-base">${fmt(remb)}</p></div>
        <div><p class="text-slate-500 text-xs">Restant dû</p><p class="text-amber-400 font-bold text-base">${fmt(rdu)}</p></div>
      </div>
      <div class="w-full bg-slate-700 rounded-full h-2.5">
        <div class="bg-emerald-500 h-2.5 rounded-full" style="width:${pct}%"></div>
      </div>
      <p class="text-slate-500 text-xs mt-1.5 text-right">${pct}% remboursé</p>
    </div>`;
}

// ── Suivi des échéances de prêt ───────────────────────────────────────────────

function immoEcheancesBloc(bien, year = new Date().getFullYear()) {
  if (!Number(bien.montant_credit || 0)) return '';
  const MOIS = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const mensualite = immoMensualite(bien);
  const now = new Date();
  const thisYear = now.getFullYear();
  const thisMonth = now.getMonth() + 1;

  // Pour chaque mois, chercher une entrée echeance_pret dont la date tombe dans ce mois
  const echeances = STATE.depenses_immo.filter(d =>
    d.bien_id === bien.id && d.type === 'echeance_pret' && d.date &&
    new Date(d.date).getFullYear() === year
  );

  const yBtns = [year - 1, year, year + 1].map(y =>
    `<button onclick="setEl('immo-echeances-bloc',immoEcheancesBloc(STATE.biens_immo.find(b=>b.id==='${bien.id}'),${y}))"
      class="px-2 py-1 rounded text-xs ${y === year ? 'bg-slate-600 text-white' : 'text-slate-400 hover:text-white'}">${y}</button>`
  ).join('');

  const months = Array.from({ length: 12 }, (_, i) => {
    const m = i + 1;
    const entry = echeances.find(d => new Date(d.date).getMonth() + 1 === m);
    const isFuture = year > thisYear || (year === thisYear && m > thisMonth);
    const isCurrentMonth = year === thisYear && m === thisMonth;

    let badge, action;
    if (entry) {
      const dateLabel = fmtDate(entry.date);
      badge = `<span class="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
        <svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
        Virée
      </span>
      <span class="text-slate-500 text-xs block mt-0.5">${dateLabel}</span>
      <button onclick="confirmDeleteDepenseImmo('${entry.id}','${bien.id}')" class="text-slate-600 hover:text-red-400 text-xs mt-1 transition">annuler</button>`;
    } else if (isFuture) {
      badge = `<span class="text-slate-600 text-xs italic">À venir</span>`;
    } else {
      badge = `<button onclick="openEcheanceQuick('${bien.id}',${year},${m})"
        class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-amber-500/15 text-amber-400 hover:bg-amber-500/30 transition">
        ↑ Marquer virée
      </button>`;
    }

    const borderCls = isCurrentMonth ? 'border border-blue-500/50' : 'border border-slate-700/50';
    const bgCls     = entry ? 'bg-slate-800/60' : isFuture ? 'bg-slate-800/20' : 'bg-slate-800/60';

    return `
      <div class="${bgCls} ${borderCls} rounded-xl p-3 flex flex-col gap-1.5">
        <div class="flex items-center justify-between">
          <span class="text-slate-300 text-xs font-semibold">${MOIS[i]}${isCurrentMonth ? ' <span class="text-blue-400">·</span>' : ''}</span>
          <span class="text-slate-400 text-xs">${fmt(mensualite)}</span>
        </div>
        <div>${badge}</div>
      </div>`;
  });

  const virées = echeances.length;
  const restantes = Math.max(0, (year < thisYear ? 12 : thisMonth) - virées);

  return `
    <div id="immo-echeances-bloc">
      <div class="flex items-center justify-between mb-4">
        <div>
          <h2 class="text-lg font-semibold text-white">💳 Suivi des échéances prêt</h2>
          <p class="text-slate-500 text-xs mt-0.5">${virées}/12 virées en ${year}${restantes > 0 ? ` · <span class="text-amber-400">${restantes} en attente</span>` : ''}</p>
        </div>
        <div class="flex gap-1">${yBtns}</div>
      </div>
      <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
        ${months.join('')}
      </div>
    </div>`;
}

function openEcheanceQuick(bienId, year, month) {
  const bien = STATE.biens_immo.find(b => b.id === bienId);
  if (!bien) return;
  const mensualite = immoMensualite(bien);
  // Construire une date au 1er du mois visé (ou aujourd'hui si mois en cours)
  const now = new Date();
  const isCurrent = now.getFullYear() === year && now.getMonth() + 1 === month;
  const dateStr = isCurrent
    ? now.toISOString().slice(0, 10)
    : `${year}-${String(month).padStart(2, '0')}-01`;

  openDepenseImmoModal(bienId);

  // Forcer les valeurs après ouverture du modal
  requestAnimationFrame(() => {
    document.getElementById('dep-type').value    = 'echeance_pret';
    document.getElementById('dep-date').value    = dateStr;
    document.getElementById('dep-montant').value = mensualite.toFixed(2);
    document.getElementById('dep-note').value    = `Échéance ${['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'][month-1]} ${year}`;
    toggleTvaFields();
    refreshDepPreview();
  });
}

// ── TVA globale immobilier ────────────────────────────────────────────────────

function immoTvaCollectee(year) {
  const yStart = new Date(year, 0, 1);
  const yEnd   = new Date(year, 11, 31, 23, 59, 59);
  const parseLocalDate = s => { const p = String(s).split('T')[0].split('-'); return new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2])); };
  return STATE.depenses_immo
    .filter(d => d.type === 'loyer' && d.tva_rate && Number(d.tva_rate) > 0 && d.periode_debut && d.periode_fin)
    .reduce((sum, d) => {
      const s = parseLocalDate(d.periode_debut), e = parseLocalDate(d.periode_fin);
      if (e < yStart || s > yEnd) return sum;
      const oS = s < yStart ? yStart : s, oE = e > yEnd ? yEnd : e;
      const tot = (e - s) / 86400000 + 1, ov = (oE - oS) / 86400000 + 1;
      const tva = Number(d.montant_ttc || 0) - Number(d.montant_ht || 0);
      return sum + tva * (ov / tot);
    }, 0);
}

function immoTvaVersee(year) {
  return STATE.depenses_immo
    .filter(d => d.bien_id === '__tva__' && d.type === 'tva_reversee' && d.date && new Date(d.date).getFullYear() === year)
    .reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
}

function immoTvaVersements(year) {
  return STATE.depenses_immo
    .filter(d => d.bien_id === '__tva__' && d.type === 'tva_reversee' && d.date && new Date(d.date).getFullYear() === year)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
}

function immoTvaTrackedMonths(year) {
  const months = new Set();
  STATE.depenses_immo
    .filter(d => d.type === 'loyer' && d.tva_rate && Number(d.tva_rate) > 0)
    .forEach(d => {
      const ref = d.periode_debut || d.date;
      if (ref && new Date(ref).getFullYear() === year) months.add(new Date(ref).getMonth());
    });
  return months.size;
}

function immoTvaBloc() {
  const year    = _tvaFilter.year;
  const collectee = immoTvaCollectee(year);
  const versee    = immoTvaVersee(year);
  const solde     = collectee - versee;
  const mois      = immoTvaTrackedMonths(year);
  const projete   = mois > 0 ? (collectee / mois) * 12 : 0;
  const versements = immoTvaVersements(year);
  const cc = v => v > 0 ? 'text-amber-400' : (v < 0 ? 'text-emerald-400' : 'text-slate-300');
  const yBtns = [year - 1, year, year + 1].map(y =>
    `<button onclick="_tvaFilter.year=${y};setEl('immo-tva-bloc',immoTvaBloc())"
      class="px-2 py-1 rounded text-xs ${y === year ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}">${y}</button>`).join('');

  // Détail TVA par bien
  const loyersAvecTva = STATE.depenses_immo.filter(d =>
    d.type === 'loyer' && d.tva_rate && Number(d.tva_rate) > 0 && d.periode_debut && d.periode_fin
  );
  const bienIds = [...new Set(loyersAvecTva.map(d => d.bien_id))];
  const detailRows = bienIds.map(bid => {
    const bien = STATE.biens_immo.find(b => b.id === bid);
    const yStart = new Date(year, 0, 1), yEnd = new Date(year, 11, 31, 23, 59, 59);
    let tvaHt = 0, tvaTtc = 0;
    loyersAvecTva.filter(d => d.bien_id === bid).forEach(d => {
      const s = new Date(d.periode_debut), e = new Date(d.periode_fin);
      if (e < yStart || s > yEnd) return;
      const oS = s < yStart ? yStart : s, oE = e > yEnd ? yEnd : e;
      const tot = (e - s) / 86400000 + 1, ov = (oE - oS) / 86400000 + 1;
      const ratio = ov / tot;
      tvaTtc += Number(d.montant_ttc || 0) * ratio;
      tvaHt  += Number(d.montant_ht  || 0) * ratio;
    });
    const tvaMontant = tvaTtc - tvaHt;
    return tvaMontant > 0 ? `
      <tr class="border-b border-slate-800">
        <td class="py-2 px-3 text-slate-300 text-xs">${esc(bien?.nom || bid)}</td>
        <td class="py-2 px-3 text-right text-slate-300 text-xs">${fmt(Math.round(tvaHt))}</td>
        <td class="py-2 px-3 text-right text-white text-xs font-medium">${fmt(Math.round(tvaTtc))}</td>
        <td class="py-2 px-3 text-right text-amber-400 text-xs font-semibold">${fmt(Math.round(tvaMontant))}</td>
      </tr>` : '';
  }).join('');

  return `
    <div class="bg-slate-800 rounded-xl p-5">
      <div class="flex items-center justify-between mb-4">
        <div class="flex items-center gap-2">
          <h2 class="text-xs font-semibold text-slate-400 uppercase tracking-wider">🧾 TVA Immobilier</h2>
          <span class="text-slate-600 text-xs">· Global tous biens</span>
        </div>
        <div class="flex items-center gap-3">
          <div class="flex gap-1">${yBtns}</div>
          <button onclick="openTvaVersementModal()" class="btn-secondary text-xs py-1 px-2">+ Verser TVA</button>
        </div>
      </div>

      <!-- Cartes résumé -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <div class="bg-slate-700/40 rounded-lg p-3">
          <p class="text-slate-400 text-xs mb-1">TVA collectée</p>
          <p class="text-white font-bold">${fmt(Math.round(collectee))}</p>
          <p class="text-slate-500 text-xs mt-0.5">${mois} mois de données</p>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3">
          <p class="text-slate-400 text-xs mb-1">Prévisionnel annuel</p>
          <p class="text-blue-400 font-bold">${mois > 0 ? fmt(Math.round(projete)) : '—'}</p>
          <p class="text-slate-500 text-xs mt-0.5">Extrapolé sur 12 mois</p>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3">
          <p class="text-slate-400 text-xs mb-1">TVA versée à l'état</p>
          <p class="text-emerald-400 font-bold">${fmt(Math.round(versee))}</p>
          <p class="text-slate-500 text-xs mt-0.5">${versements.length} versement${versements.length > 1 ? 's' : ''}</p>
        </div>
        <div class="bg-slate-700/40 rounded-lg p-3 ${solde > 0 ? 'border border-amber-500/30' : ''}">
          <p class="text-slate-400 text-xs mb-1">Solde à reverser</p>
          <p class="${cc(solde)} font-bold text-lg">${fmt(Math.round(solde))}</p>
          <p class="text-slate-500 text-xs mt-0.5">${solde > 0 ? '⚠ À régler' : solde < 0 ? '✓ Excédent' : '✓ Équilibré'}</p>
        </div>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <!-- Détail TVA collectée par bien -->
        ${detailRows ? `
        <div>
          <p class="text-slate-500 text-xs font-medium uppercase tracking-wider mb-2">TVA collectée par bien</p>
          <div class="bg-slate-900 rounded-lg overflow-hidden">
            <table class="w-full text-sm">
              <thead class="bg-slate-800 text-slate-500 text-xs">
                <tr>
                  <th class="py-2 px-3 text-left font-medium">Bien</th>
                  <th class="py-2 px-3 text-right font-medium">HT</th>
                  <th class="py-2 px-3 text-right font-medium">TTC</th>
                  <th class="py-2 px-3 text-right font-medium">TVA</th>
                </tr>
              </thead>
              <tbody>${detailRows}</tbody>
              <tfoot class="border-t border-slate-700">
                <tr class="bg-slate-800/50">
                  <td class="py-2 px-3 text-slate-400 text-xs font-semibold">Total</td>
                  <td class="py-2 px-3" colspan="2"></td>
                  <td class="py-2 px-3 text-right text-amber-400 text-xs font-bold">${fmt(Math.round(collectee))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>` : `
        <div class="bg-slate-900 rounded-lg p-6 text-center">
          <p class="text-slate-500 text-sm">Aucun loyer TTC saisi pour ${year}</p>
          <p class="text-slate-600 text-xs mt-1">La TVA est calculée automatiquement à partir des loyers TTC</p>
        </div>`}

        <!-- Historique des versements -->
        <div>
          <p class="text-slate-500 text-xs font-medium uppercase tracking-wider mb-2">Versements à l'état</p>
          ${versements.length ? `
          <div class="bg-slate-900 rounded-lg overflow-hidden">
            <table class="w-full text-sm">
              <thead class="bg-slate-800 text-slate-500 text-xs">
                <tr>
                  <th class="py-2 px-3 text-left font-medium">Date</th>
                  <th class="py-2 px-3 text-right font-medium">Montant</th>
                  <th class="py-2 px-3 text-left font-medium">Note</th>
                  <th class="py-2 px-3 w-8"></th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800">
                ${versements.map(v => `
                <tr class="hover:bg-slate-800/50 transition">
                  <td class="py-2 px-3 text-slate-300 text-xs whitespace-nowrap">${fmtDate(v.date)}</td>
                  <td class="py-2 px-3 text-right text-emerald-400 text-xs font-semibold">${fmt(Number(v.montant_ttc || 0))}</td>
                  <td class="py-2 px-3 text-slate-500 text-xs truncate max-w-[140px]" title="${esc(v.note || '')}">${esc(v.note || '') || '—'}</td>
                  <td class="py-2 px-3 text-right">
                    <button onclick="confirmDeleteTvaVersement('${v.id}')" class="text-slate-500 hover:text-red-400 text-xs">✕</button>
                  </td>
                </tr>`).join('')}
              </tbody>
              <tfoot class="border-t border-slate-700">
                <tr class="bg-slate-800/50">
                  <td class="py-2 px-3 text-slate-400 text-xs font-semibold">Total versé</td>
                  <td class="py-2 px-3 text-right text-emerald-400 text-xs font-bold">${fmt(Math.round(versee))}</td>
                  <td colspan="2"></td>
                </tr>
              </tfoot>
            </table>
          </div>` : `
          <div class="bg-slate-900 rounded-lg p-6 text-center">
            <p class="text-slate-500 text-sm">Aucun versement enregistré pour ${year}</p>
            <button onclick="openTvaVersementModal()" class="mt-2 text-blue-400 hover:text-blue-300 text-xs">+ Enregistrer un versement</button>
          </div>`}
        </div>
      </div>
    </div>`;
}

function openTvaVersementModal() {
  document.getElementById('modal-tva-versement').classList.remove('hidden');
  document.getElementById('tva-date').value = new Date().toISOString().split('T')[0];
  document.getElementById('tva-montant').value = '';
  document.getElementById('tva-note').value = '';
}

function closeTvaModal() {
  document.getElementById('modal-tva-versement').classList.add('hidden');
  _editingTvaId = null;
}

async function saveTvaVersement() {
  const date = document.getElementById('tva-date')?.value;
  const m    = parseFloat(String(document.getElementById('tva-montant')?.value || '').replace(',', '.')) || 0;
  const note = document.getElementById('tva-note')?.value?.trim() || '';
  if (!date || !m) { alert('Date et montant sont obligatoires.'); return; }
  const data = { bien_id: '__tva__', type: 'tva_reversee', date, montant_ttc: m, tva_rate: null, montant_ht: m, note };
  setGlobalLoader(true, 'Enregistrement…');
  try {
    closeTvaModal();
    STATE.depenses_immo.push({ id: newId('dep'), ...data });
    autoSaveToFile();
    setEl('immo-tva-bloc', immoTvaBloc());
  } catch (err) {
    console.error('saveTvaVersement error:', err);
    alert('Erreur : ' + (err.message || err));
  } finally { setGlobalLoader(false); }
}

async function confirmDeleteTvaVersement(id) {
  if (!confirm('Supprimer ce versement TVA ?')) return;
  setGlobalLoader(true, 'Suppression…');
  try {
    STATE.depenses_immo = STATE.depenses_immo.filter(d => d.id !== id);
    autoSaveToFile();
    setEl('immo-tva-bloc', immoTvaBloc());
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}

function modalTvaVersement() {
  return `
    <div id="modal-tva-versement" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeTvaModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 class="text-lg font-bold text-white mb-5">🧾 Versement TVA à l'état</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Date du versement *</label>
            <input id="tva-date" type="date"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Montant versé (€) *</label>
            <input id="tva-montant" type="number" step="0.01" min="0" placeholder="0.00"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Note (optionnel)</label>
            <input id="tva-note" type="text" placeholder="Ex : Acompte T1 2026, Solde annuel…"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
        </div>
        <div class="flex gap-2 mt-5">
          <button onclick="closeTvaModal()" class="btn-secondary flex-1">Annuler</button>
          <button onclick="saveTvaVersement()" class="btn-primary flex-1">Enregistrer</button>
        </div>
      </div>
    </div>`;
}

// ── Dépenses générales modal + CRUD ──────────────────────────────────────────

let _editingDepGeneraleId = null;

function openDepGeneraleModal(depId = null) {
  _editingDepGeneraleId = depId;
  const dep = depId ? STATE.depenses_immo.find(d => d.id === depId) : null;
  const now = new Date().toISOString().slice(0, 10);
  document.getElementById('dep-gen-type').value    = dep?.type    || 'cfe';
  document.getElementById('dep-gen-date').value    = dep?.date    || now;
  document.getElementById('dep-gen-montant').value = dep?.montant_ttc || '';
  document.getElementById('dep-gen-note').value    = dep?.note    || '';
  document.getElementById('modal-dep-generale').classList.remove('hidden');
  setTimeout(() => document.getElementById('dep-gen-montant')?.focus(), 50);
}

function closeDepGeneraleModal() {
  document.getElementById('modal-dep-generale').classList.add('hidden');
}

function saveDepGenerale() {
  const type    = document.getElementById('dep-gen-type').value;
  const date    = document.getElementById('dep-gen-date').value;
  const montant = parseFloat(document.getElementById('dep-gen-montant').value);
  const note    = document.getElementById('dep-gen-note').value.trim();
  if (!date || !montant || montant <= 0) { alert('Date et montant requis.'); return; }
  const data = { bien_id: '__general__', type, date, montant_ttc: montant, montant_ht: montant, tva_rate: null, periodicite: 'annuelle', note };
  if (_editingDepGeneraleId) {
    const idx = STATE.depenses_immo.findIndex(d => d.id === _editingDepGeneraleId);
    if (idx !== -1) STATE.depenses_immo[idx] = { ...STATE.depenses_immo[idx], ...data };
  } else {
    STATE.depenses_immo.push({ id: newId('dep'), ...data });
  }
  closeDepGeneraleModal();
  autoSaveToFile();
  const year = _immoGlobalYear;
  setEl('immo-dep-generales-list', immoDepGeneralesList(year));
  setEl('immo-global-bloc', immoGlobalBloc());
}

async function confirmDeleteDepGenerale(id) {
  if (!confirm('Supprimer cette charge générale ?')) return;
  STATE.depenses_immo = STATE.depenses_immo.filter(d => d.id !== id);
  autoSaveToFile();
  const year = _immoGlobalYear;
  setEl('immo-dep-generales-list', immoDepGeneralesList(year));
  setEl('immo-global-bloc', immoGlobalBloc());
}

function modalDepGenerale() {
  return `
    <div id="modal-dep-generale" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeDepGeneraleModal()">
      <div class="modal-box w-full max-w-sm">
        <h3 class="text-lg font-bold text-white mb-5">🧾 Charge générale</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Type *</label>
            <select id="dep-gen-type" class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              ${Object.entries(GEN_DEP_TYPES).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Date *</label>
            <input id="dep-gen-date" type="date" class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Montant (€) *</label>
            <input id="dep-gen-montant" type="number" step="0.01" min="0" placeholder="0.00"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Note (optionnel)</label>
            <input id="dep-gen-note" type="text" placeholder="Ex : CFE 2026, Logiciel Rentila…"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
        </div>
        <div class="flex gap-2 mt-5">
          <button onclick="closeDepGeneraleModal()" class="btn-secondary flex-1">Annuler</button>
          <button onclick="saveDepGenerale()" class="btn-primary flex-1">Enregistrer</button>
        </div>
      </div>
    </div>`;
}

function fmtPeriode(debut, fin) {
  if (!debut && !fin) return '—';
  const MOIS = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  // Prend uniquement la partie date (avant le T) pour gérer les ISO strings UTC
  const parse = s => { const p = String(s).split('T')[0].split('-'); return { y: parseInt(p[0]), m: parseInt(p[1]) - 1 }; };
  const d = debut ? parse(debut) : null;
  const f = fin   ? parse(fin)   : null;
  if (d && f) {
    if (d.m === f.m && d.y === f.y) return `${MOIS[d.m]} ${d.y}`;
    if (d.y === f.y) return `${MOIS[d.m]} → ${MOIS[f.m]} ${f.y}`;
    return `${MOIS[d.m]} ${d.y} → ${MOIS[f.m]} ${f.y}`;
  }
  if (d) return `${MOIS[d.m]} ${d.y}`;
  return `${MOIS[f.m]} ${f.y}`;
}

function immoDepensesTable(bienId) {
  const year  = _immoFilter.year;
  const type  = _immoFilter.type;
  const TYPES = { echeance_pret: 'Échéance prêt', charge: 'Charge', assurance: 'Assurance crédit', assurance_pno: 'Assurance PNO', taxe_fonciere: 'Taxe Foncière', loyer: 'Loyer' };
  const TCOLS = { echeance_pret: 'text-amber-400', charge: 'text-red-400', assurance: 'text-orange-400', assurance_pno: 'text-purple-400', taxe_fonciere: 'text-yellow-400', loyer: 'text-emerald-400' };
  const deps  = STATE.depenses_immo
    .filter(d => {
      if (d.bien_id !== bienId) return false;
      const ref = d.date || d.periode_debut;
      if (!ref || new Date(ref).getFullYear() !== year) return false;
      return !type || d.type === type;
    })
    .sort((a, b) => new Date(b.date || b.periode_debut) - new Date(a.date || a.periode_debut));
  const totalTtc = deps.reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
  const totalHt  = deps.reduce((s, d) => s + Number(d.montant_ht  || 0), 0);
  const hasHtCol = deps.some(d => d.montant_ht && Math.abs(Number(d.montant_ht) - Number(d.montant_ttc)) > 0.01);
  const yBtns = [year - 1, year, year + 1].map(y =>
    `<button onclick="_immoFilter.year=${y};setEl('immo-dep-table',immoDepensesTable('${bienId}'))"
      class="px-2 py-1 rounded text-xs ${y === _immoFilter.year ? 'bg-slate-600 text-white' : 'text-slate-400 hover:text-white'}">${y}</button>`).join('');
  const tBtns = ['', 'loyer', 'echeance_pret', 'charge', 'assurance', 'assurance_pno', 'taxe_fonciere'].map(t =>
    `<button onclick="_immoFilter.type='${t}';setEl('immo-dep-table',immoDepensesTable('${bienId}'))"
      class="px-2 py-1 rounded text-xs ${_immoFilter.type === t ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}">${t ? TYPES[t] : 'Tous'}</button>`).join('');
  return `
    <div>
      <div class="flex flex-wrap gap-2 mb-3 items-center">
        <div class="flex gap-1">${yBtns}</div>
        <div class="w-px h-4 bg-slate-700"></div>
        <div class="flex flex-wrap gap-1">${tBtns}</div>
      </div>
      ${deps.length ? `
      <div class="bg-slate-900 rounded-xl overflow-x-auto">
        <table class="w-full text-sm" style="min-width:700px">
          <thead class="bg-slate-800 text-slate-400 text-xs border-b border-slate-700">
            <tr>
              <th class="py-3 px-4 text-left font-medium">Date paiement</th>
              <th class="py-3 px-4 text-left font-medium">Type</th>
              <th class="py-3 px-4 text-right font-medium">Montant TTC</th>
              <th class="py-3 px-4 text-right font-medium">Montant HT</th>
              <th class="py-3 px-4 text-left font-medium">Période couverte</th>
              <th class="py-3 px-4 text-left font-medium">Note</th>
              <th class="py-3 px-4 w-16"></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${deps.map(d => {
              const tc     = TCOLS[d.type] || 'text-slate-300';
              const htDiff = d.montant_ht && Math.abs(Number(d.montant_ht) - Number(d.montant_ttc)) > 0.01;
              return `
                <tr class="hover:bg-slate-800/50 transition">
                  <td class="py-2.5 px-4 text-slate-300 text-xs whitespace-nowrap">${d.date ? fmtDate(d.date) : '—'}</td>
                  <td class="py-2.5 px-4"><span class="${tc} text-xs font-medium">${TYPES[d.type] || d.type}</span></td>
                  <td class="py-2.5 px-4 text-right text-white font-medium">${fmt(Number(d.montant_ttc || 0))}</td>
                  <td class="py-2.5 px-4 text-right text-slate-400 text-xs">${htDiff ? fmt(Number(d.montant_ht)) : '—'}</td>
                  <td class="py-2.5 px-4 text-slate-400 text-xs whitespace-nowrap">${fmtPeriode(d.periode_debut, d.periode_fin)}</td>
                  <td class="py-2.5 px-4 text-slate-500 text-xs max-w-[160px] truncate" title="${esc(d.note || '')}">${esc(d.note || '')}</td>
                  <td class="py-2.5 px-4 text-right whitespace-nowrap">
                    <button onclick="openDepenseImmoModal('${bienId}','${d.id}')" class="text-slate-500 hover:text-blue-400 text-xs mr-2">✏</button>
                    <button onclick="confirmDeleteDepenseImmo('${d.id}','${bienId}')" class="text-slate-500 hover:text-red-400 text-xs">✕</button>
                  </td>
                </tr>`;
            }).join('')}
          </tbody>
          <tfoot class="border-t-2 border-slate-600">
            <tr class="bg-slate-800/80">
              <td class="py-2.5 px-4 text-slate-400 text-xs font-semibold" colspan="2">
                Total — ${deps.length} entrée${deps.length > 1 ? 's' : ''}${type ? ' · ' + (TYPES[type] || type) : ''}
              </td>
              <td class="py-2.5 px-4 text-right text-white font-bold">${fmt(totalTtc)}</td>
              <td class="py-2.5 px-4 text-right text-slate-300 text-xs font-semibold">${hasHtCol ? fmt(totalHt) : '—'}</td>
              <td colspan="3" class="py-2.5 px-4 text-slate-500 text-xs">${hasHtCol ? 'TVA : ' + fmt(totalTtc - totalHt) : ''}</td>
            </tr>
            ${(() => {
              // Synthèse annuelle : loyer + dépenses
              const EXPENSE_TYPES = ['loyer', 'echeance_pret', 'assurance', 'assurance_pno', 'taxe_fonciere', 'charge'];
              const allDepsYear = STATE.depenses_immo.filter(d =>
                d.bien_id === bienId && d.date && new Date(d.date).getFullYear() === year
              );
              const rows = EXPENSE_TYPES.map(t => {
                const tDeps = allDepsYear.filter(d => d.type === t);
                if (!tDeps.length) return '';
                let ytd, projAn;
                if (t === 'loyer') {
                  // Utiliser les mêmes fonctions que le CF calc (par période couverte, pas date paiement)
                  ytd = immoLoyersHtYtd(bienId, year);
                  const mMois = immoLoyerTrackedMonths(bienId, year);
                  projAn = mMois > 0 ? (ytd / mMois) * 12 : 0;
                } else {
                  ytd = tDeps.reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
                  const ann  = tDeps.filter(d => d.periodicite === 'annuelle').reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
                  const mens = tDeps.filter(d => d.periodicite !== 'annuelle').reduce((s, d) => s + Number(d.montant_ttc || 0), 0);
                  const now2 = new Date();
                  const me   = year < now2.getFullYear() ? 12 : (year === now2.getFullYear() ? now2.getMonth() + 1 : 0);
                  projAn = ann + (me > 0 ? (mens / me) * 12 : 0);
                }
                const tc = TCOLS[t] || 'text-slate-300';
                return `<tr class="bg-slate-800/40 border-t border-slate-700/50">
                  <td class="py-2 px-4 text-xs ${tc} font-medium" colspan="2">${TYPES[t]}</td>
                  <td class="py-2 px-4 text-right text-slate-300 text-xs">${fmt(Math.round(ytd))} YTD</td>
                  <td class="py-2 px-4 text-right text-white text-xs font-semibold">${fmt(Math.round(projAn))}/an</td>
                  <td colspan="3" class="py-2 px-4 text-slate-500 text-xs">${fmt(Math.round(projAn / 12))}/mois projeté</td>
                </tr>`;
              }).join('');
              return rows ? `<tr><td colspan="7" class="pt-1 pb-0"></td></tr>${rows}` : '';
            })()}
          </tfoot>
        </table>
      </div>` : `
      <div class="bg-slate-900 rounded-xl p-8 text-center">
        <p class="text-slate-500 text-sm">Aucune entrée pour ${year}${type ? ' · ' + (TYPES[type] || type) : ''}</p>
      </div>`}
    </div>`;
}

// ── Modals ────────────────────────────────────────────────────────────────────

function modalBienImmo() {
  return `
    <div id="modal-bien-immo" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeBienImmoModal()">
      <div class="modal-box w-full max-w-lg overflow-y-auto" style="max-height:90vh">
        <h3 id="bien-modal-title" class="text-lg font-bold text-white mb-5">Nouveau bien</h3>
        <div class="space-y-3">
          <div class="grid grid-cols-2 gap-3">
            <div class="col-span-2">
              <label class="block text-slate-400 text-xs mb-1">Nom du bien *</label>
              <input id="bi-nom" type="text" placeholder="Ex : Appart Lyon 3ème"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Surface (m²)</label>
              <input id="bi-surface" type="number" min="0"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block text-slate-400 text-xs mb-1">Prix d'achat (€) *</label>
              <input id="bi-prix" type="number" min="0"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>
          <div class="border-t border-slate-700 pt-3">
            <p class="text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">Revenus & Charges prévisionnels</p>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-slate-400 text-xs mb-1">Loyer annuel HT (€)</label>
                <input id="bi-loyer" type="number" min="0"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Taxe foncière (€/an)</label>
                <input id="bi-taxe" type="number" min="0"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Charges annuelles (€)</label>
                <input id="bi-charges" type="number" min="0"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
            </div>
          </div>
          <div class="border-t border-slate-700 pt-3">
            <p class="text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">Crédit immobilier (optionnel)</p>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-slate-400 text-xs mb-1">Montant emprunté (€)</label>
                <input id="bi-credit" type="number" min="0" oninput="previewMensualite()"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Durée (mois)</label>
                <input id="bi-duree" type="number" min="0" oninput="previewMensualite()"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Taux annuel (ex : 3.5 pour 3,5%)</label>
                <input id="bi-taux" type="number" min="0" step="0.01" oninput="previewMensualite()"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Assurance crédit (€/mois)</label>
                <input id="bi-assur" type="number" min="0"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Assurance PNO (€/mois)</label>
                <input id="bi-assur-pno" type="number" min="0"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">N° de prêt</label>
                <input id="bi-numpret" type="text"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">N° contrat assurance</label>
                <input id="bi-numassur" type="text" placeholder="Ex : 123456789"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label class="block text-slate-400 text-xs mb-1">Date 1ère échéance</label>
                <input id="bi-datecredit" type="date"
                  class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
            </div>
            <div id="bi-mens-preview" class="hidden mt-3 bg-slate-700/40 rounded-lg px-3 py-2 flex items-center justify-between">
              <span class="text-slate-400 text-xs">Mensualité crédit calculée</span>
              <span id="bi-mens-val" class="text-amber-400 font-bold">—</span>
            </div>
          </div>
        </div>
        <div class="flex gap-3 mt-6">
          <button onclick="saveBienImmo()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeBienImmoModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
      </div>
    </div>`;
}

function modalDepenseImmo() {
  const cy = new Date().getFullYear();
  const years = [cy - 2, cy - 1, cy, cy + 1, cy + 2];
  const MOIS_OPTS = ['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre']
    .map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  const YEAR_OPTS = years.map(y => `<option value="${y}">${y}</option>`).join('');
  const moisCls  = `flex-1 bg-slate-700 text-white rounded-lg px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500`;
  const anneeCls = `w-[74px] bg-slate-700 text-white rounded-lg px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500`;

  return `
    <div id="modal-dep-immo" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onclick="if(event.target===this)closeDepenseImmoModal()">
      <div class="modal-box w-full max-w-sm overflow-y-auto" style="max-height:90vh">
        <h3 id="dep-modal-title" class="text-base font-bold text-white mb-4">Dépense / Loyer</h3>
        <div class="space-y-3">
          <div>
            <label class="block text-slate-400 text-xs mb-1">Type *</label>
            <select id="dep-type" onchange="toggleTvaFields()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              <option value="loyer">Loyer</option>
              <option value="echeance_pret">Échéance prêt</option>
              <option value="charge">Charge</option>
              <option value="assurance">Assurance crédit</option>
              <option value="assurance_pno">Assurance PNO</option>
              <option value="taxe_fonciere">Taxe Foncière</option>
            </select>
          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Date de paiement *</label>
            <input id="dep-date" type="date"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <div>
            <label id="dep-montant-label" class="block text-slate-400 text-xs mb-1">Montant TTC (€) *</label>
            <input id="dep-montant" type="number" min="0" step="0.01" oninput="refreshDepPreview()"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <!-- Périodicité — visible pour les dépenses non-loyer -->
          <div id="dep-periodicite-section" class="hidden">
            <label class="block text-slate-400 text-xs mb-1">Périodicité</label>
            <div class="flex gap-1">
              <button id="per-btn-mensuelle" type="button" onclick="setPeriodicite('mensuelle')"
                class="flex-1 py-1.5 rounded text-xs font-medium transition bg-blue-600 text-white">Mensuelle</button>
              <button id="per-btn-annuelle" type="button" onclick="setPeriodicite('annuelle')"
                class="flex-1 py-1.5 rounded text-xs font-medium transition bg-slate-700 text-slate-400 hover:text-white">Annuelle</button>
            </div>
          </div>

          <div id="dep-tva-section" class="hidden space-y-3 bg-slate-700/30 rounded-lg p-3">
            <label class="flex items-center gap-2 cursor-pointer">
              <input id="dep-tva-toggle" type="checkbox" onchange="toggleTvaFields()">
              <span class="text-slate-300 text-sm">Montant TTC (appliquer TVA)</span>
            </label>
            <div id="dep-tva-rate-row" class="hidden">
              <label class="block text-slate-400 text-xs mb-1">Taux TVA (%)</label>
              <input id="dep-tva-rate" type="number" value="10" min="0" max="100" step="0.1" oninput="refreshDepPreview()"
                class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div id="dep-ht-preview" class="hidden flex items-center justify-between">
              <span class="text-slate-400 text-xs">Montant HT calculé</span>
              <span id="dep-ht-val" class="text-emerald-400 font-semibold text-sm">—</span>
            </div>

            <!-- ── Période couverte ──────────────────────────────────── -->
            <div class="space-y-2">
              <label class="block text-slate-400 text-xs">Période couverte</label>
              <!-- Sélecteur de fréquence -->
              <div class="flex gap-1">
                <button id="freq-btn-mensuel" type="button" onclick="setLoyerFreq('mensuel')"
                  class="flex-1 py-1.5 rounded text-xs font-medium transition bg-blue-600 text-white">Mensuel</button>
                <button id="freq-btn-trimestriel" type="button" onclick="setLoyerFreq('trimestriel')"
                  class="flex-1 py-1.5 rounded text-xs font-medium transition bg-slate-700 text-slate-400 hover:text-white">Trimestriel</button>
                <button id="freq-btn-personnalise" type="button" onclick="setLoyerFreq('personnalise')"
                  class="flex-1 py-1.5 rounded text-xs font-medium transition bg-slate-700 text-slate-400 hover:text-white">Perso.</button>
              </div>

              <!-- Mode mensuel : 1 seul mois -->
              <div id="dep-freq-mensuel">
                <p class="text-slate-500 text-xs mb-1">Mois couvert par ce loyer</p>
                <div class="flex gap-1">
                  <select id="dep-mois-unique" class="${moisCls}">${MOIS_OPTS}</select>
                  <select id="dep-annee-unique" class="${anneeCls}">${YEAR_OPTS}</select>
                </div>
                <p class="text-slate-600 text-xs mt-1">Ex : déc. 2025 pour un loyer reçu en janv. 2026</p>
              </div>

              <!-- Mode trimestriel + personnalisé : début + fin -->
              <div id="dep-freq-nonmensuel" class="hidden space-y-2">
                <div>
                  <p class="text-slate-500 text-xs mb-1">Mois de début</p>
                  <div class="flex gap-1">
                    <select id="dep-mois-debut" onchange="updateTrimPreview()" class="${moisCls}">${MOIS_OPTS}</select>
                    <select id="dep-annee-debut" onchange="updateTrimPreview()" class="${anneeCls}">${YEAR_OPTS}</select>
                  </div>
                </div>
                <!-- Aperçu trimestriel automatique -->
                <p id="dep-trim-preview" class="hidden text-blue-400 text-xs font-medium"></p>
                <!-- Fin (mode personnalisé seulement) -->
                <div id="dep-freq-fin" class="hidden">
                  <p class="text-slate-500 text-xs mb-1">Mois de fin</p>
                  <div class="flex gap-1">
                    <select id="dep-mois-fin" class="${moisCls}">${MOIS_OPTS}</select>
                    <select id="dep-annee-fin" class="${anneeCls}">${YEAR_OPTS}</select>
                  </div>
                </div>
              </div>
            </div>
            <!-- ── fin Période ──────────────────────────────────────── -->

          </div>
          <div>
            <label class="block text-slate-400 text-xs mb-1">Note (optionnelle)</label>
            <textarea id="dep-note" rows="2" placeholder="Commentaire…"
              class="w-full bg-slate-700 text-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"></textarea>
          </div>
        </div>
        <div class="flex gap-3 mt-4">
          <button onclick="saveDepenseImmo()" class="btn-primary flex-1">Enregistrer</button>
          <button onclick="closeDepenseImmoModal()" class="btn-secondary flex-1">Annuler</button>
        </div>
      </div>
    </div>`;
}

// ── CRUD biens ────────────────────────────────────────────────────────────────

function openBienImmoModal(id = null) {
  _editingBienId = id;
  const bien = id ? STATE.biens_immo.find(b => b.id === id) : null;
  document.getElementById('bien-modal-title').textContent = bien ? 'Modifier — ' + bien.nom : 'Nouveau bien';
  const set = (elId, val) => { const el = document.getElementById(elId); if (el) el.value = (val ?? ''); };
  set('bi-nom',        bien?.nom || '');
  set('bi-surface',    bien?.surface_m2 || '');
  set('bi-prix',       bien?.prix_achat || '');
  set('bi-loyer',      bien?.loyer_annuel_ht || '');
  set('bi-taxe',       bien?.taxe_fonciere || '');
  set('bi-charges',    bien?.charges_annuelles || '');
  set('bi-credit',     bien?.montant_credit || '');
  set('bi-duree',      bien?.duree_credit_mois || '');
  set('bi-taux',       bien ? (Number(bien.taux_credit || 0) * 100).toFixed(2) : '');
  set('bi-assur',      bien?.mensualite_assurance || '');
  set('bi-assur-pno',  bien?.mensualite_assurance_pno || '');
  set('bi-numpret',    bien?.numero_pret || '');
  set('bi-numassur',   bien?.numero_contrat_assurance || '');
  set('bi-datecredit', bien?.date_debut_credit || '');
  previewMensualite();
  document.getElementById('modal-bien-immo').classList.remove('hidden');
  setTimeout(() => document.getElementById('bi-nom')?.focus(), 50);
}

function closeBienImmoModal() {
  document.getElementById('modal-bien-immo').classList.add('hidden');
}

function previewMensualite() {
  const C  = parseFloat(document.getElementById('bi-credit')?.value) || 0;
  const n  = parseFloat(document.getElementById('bi-duree')?.value) || 0;
  const ta = parseFloat(document.getElementById('bi-taux')?.value) || 0;
  const tm = ta / 100 / 12;
  const m  = C > 0 && n > 0 ? (tm === 0 ? C / n : (C * tm) / (1 - Math.pow(1 + tm, -n))) : 0;
  const prev = document.getElementById('bi-mens-preview');
  const val  = document.getElementById('bi-mens-val');
  if (prev && val) {
    if (C > 0 && n > 0) { prev.classList.remove('hidden'); val.innerHTML = fmt(m) + '/mois'; }
    else prev.classList.add('hidden');
  }
}

async function saveBienImmo() {
  const nom = document.getElementById('bi-nom')?.value?.trim();
  if (!nom) { alert('Le nom est obligatoire.'); return; }
  const ta   = parseFloat(document.getElementById('bi-taux')?.value) || 0;
  const data = {
    nom,
    surface_m2:           parseFloat(document.getElementById('bi-surface')?.value) || 0,
    prix_achat:           parseFloat(document.getElementById('bi-prix')?.value) || 0,
    loyer_annuel_ht:      parseFloat(document.getElementById('bi-loyer')?.value) || 0,
    taxe_fonciere:        parseFloat(document.getElementById('bi-taxe')?.value) || 0,
    charges_annuelles:    parseFloat(document.getElementById('bi-charges')?.value) || 0,
    montant_credit:       parseFloat(document.getElementById('bi-credit')?.value) || 0,
    duree_credit_mois:    parseFloat(document.getElementById('bi-duree')?.value) || 0,
    taux_credit:          ta / 100,
    mensualite_assurance:     parseFloat(document.getElementById('bi-assur')?.value) || 0,
    mensualite_assurance_pno: parseFloat(document.getElementById('bi-assur-pno')?.value) || 0,
    numero_pret:                    document.getElementById('bi-numpret')?.value?.trim() || '',
    numero_contrat_assurance:       document.getElementById('bi-numassur')?.value?.trim() || '',
    date_debut_credit:    document.getElementById('bi-datecredit')?.value || '',
  };
  closeBienImmoModal();
  setGlobalLoader(true, _editingBienId ? 'Mise à jour…' : 'Enregistrement…');
  try {
    if (_editingBienId) {
      const idx = STATE.biens_immo.findIndex(b => b.id === _editingBienId);
      if (idx !== -1) STATE.biens_immo[idx] = { ...STATE.biens_immo[idx], ...data };
    } else {
      STATE.biens_immo.push({ id: newId('bien'), ...data });
      // Changer l'URL silencieusement sans déclencher hashchange
      history.replaceState(null, '', '#immo');
    }
    // Reconstruire le cache depuis STATE puis forcer le re-render
    // (navigate() ne suffit pas si le hash n'a pas changé)
    autoSaveToFile();
    render();
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}

async function confirmDeleteBienImmo(id) {
  const bien = STATE.biens_immo.find(b => b.id === id);
  if (!confirm('Supprimer "' + (bien?.nom || '') + '" et toutes ses dépenses associées ?')) return;
  setGlobalLoader(true, 'Suppression…');
  try {
    STATE.biens_immo    = STATE.biens_immo.filter(b => b.id !== id);
    STATE.depenses_immo = STATE.depenses_immo.filter(d => d.bien_id !== id);
    history.replaceState(null, '', '#immo');
    autoSaveToFile();
    render();
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}

// ── CRUD dépenses ─────────────────────────────────────────────────────────────

function openDepenseImmoModal(bienId, depId = null) {
  _depBienId    = bienId;
  _editingDepId = depId;
  _periodicite  = 'mensuelle';
  const dep  = depId ? STATE.depenses_immo.find(d => d.id === depId) : null;
  const now  = new Date();
  const cy   = now.getFullYear();
  const cm   = now.getMonth() + 1;

  document.getElementById('dep-modal-title').textContent = dep ? 'Modifier la dépense' : 'Nouvelle dépense';
  document.getElementById('dep-type').value    = dep?.type || 'loyer';
  document.getElementById('dep-date').value    = dep?.date || now.toISOString().slice(0, 10);
  document.getElementById('dep-montant').value = dep?.montant_ttc || '';
  document.getElementById('dep-note').value    = dep?.note || '';

  // TVA : cochée par défaut pour un nouveau loyer, sinon basé sur les données existantes
  const hasTva = dep ? !!dep.tva_rate : true;
  document.getElementById('dep-tva-toggle').checked = hasTva;
  document.getElementById('dep-tva-rate').value = dep?.tva_rate
    ? (Number(dep.tva_rate) * 100).toFixed(1) : '10';

  // Période : initialiser les sélecteurs selon la fréquence détectée
  const setMoisAnnee = (moisId, anneeId, dateStr, defaultMois, defaultAnnee) => {
    const m = dateStr ? parseInt(dateStr.split('-')[1]) : defaultMois;
    const y = dateStr ? parseInt(dateStr.split('-')[0]) : defaultAnnee;
    const mEl = document.getElementById(moisId), yEl = document.getElementById(anneeId);
    if (mEl) mEl.value = m;
    if (yEl) {
      if (![...yEl.options].some(o => Number(o.value) === y)) {
        const opt = document.createElement('option');
        opt.value = y; opt.textContent = y;
        yEl.appendChild(opt);
      }
      yEl.value = y;
    }
  };

  const freq = dep?.type === 'loyer' ? detectLoyerFreq(dep) : 'mensuel';
  _loyerFreq = freq;
  if (freq === 'mensuel') {
    setMoisAnnee('dep-mois-unique', 'dep-annee-unique', dep?.periode_debut, cm, cy);
  } else {
    setMoisAnnee('dep-mois-debut', 'dep-annee-debut', dep?.periode_debut, cm, cy);
    if (freq === 'personnalise') {
      setMoisAnnee('dep-mois-fin', 'dep-annee-fin', dep?.periode_fin, cm, cy);
    }
  }

  _periodicite = (dep?.periodicite) || 'mensuelle';
  toggleTvaFields();
  // Initialiser l'affichage de la fréquence et la périodicité après toggleTvaFields
  setTimeout(() => { setLoyerFreq(_loyerFreq); setPeriodicite(_periodicite); }, 0);
  document.getElementById('modal-dep-immo').classList.remove('hidden');
  setTimeout(() => document.getElementById('dep-montant')?.focus(), 50);
}

function closeDepenseImmoModal() {
  document.getElementById('modal-dep-immo').classList.add('hidden');
}

function detectLoyerFreq(dep) {
  if (!dep?.periode_debut || !dep?.periode_fin) return 'mensuel';
  const pd = dep.periode_debut.split('-'), pf = dep.periode_fin.split('-');
  const diff = (parseInt(pf[0]) - parseInt(pd[0])) * 12 + (parseInt(pf[1]) - parseInt(pd[1]));
  if (diff === 0) return 'mensuel';
  if (diff === 2) return 'trimestriel';
  return 'personnalise';
}

function setLoyerFreq(freq) {
  _loyerFreq = freq;
  const FREQS = ['mensuel', 'trimestriel', 'personnalise'];
  FREQS.forEach(f => {
    const btn = document.getElementById('freq-btn-' + f);
    if (!btn) return;
    btn.className = btn.className
      .replace('bg-blue-600 text-white', '')
      .replace('bg-slate-700 text-slate-400', '').trim();
    btn.className += f === freq ? ' bg-blue-600 text-white' : ' bg-slate-700 text-slate-400';
  });
  document.getElementById('dep-freq-mensuel')?.classList.toggle('hidden', freq !== 'mensuel');
  document.getElementById('dep-freq-nonmensuel')?.classList.toggle('hidden', freq === 'mensuel');
  document.getElementById('dep-trim-preview')?.classList.toggle('hidden', freq !== 'trimestriel');
  document.getElementById('dep-freq-fin')?.classList.toggle('hidden', freq !== 'personnalise');
  if (freq === 'trimestriel') updateTrimPreview();
}

function updateTrimPreview() {
  if (_loyerFreq !== 'trimestriel') return;
  const moisD  = parseInt(document.getElementById('dep-mois-debut')?.value) || 1;
  const anneeD = parseInt(document.getElementById('dep-annee-debut')?.value) || new Date().getFullYear();
  const fm     = moisD + 2;
  const finAn  = anneeD + Math.floor((fm - 1) / 12);
  const finM   = ((fm - 1) % 12) + 1;
  const MOIS   = ['jan','fév','mar','avr','mai','jun','jul','aoû','sep','oct','nov','déc'];
  const prev = document.getElementById('dep-trim-preview');
  if (prev) prev.textContent = `→ Couvre : ${MOIS[moisD-1]}. → ${MOIS[finM-1]}. ${finAn}`;
}

function toggleTvaFields() {
  const type    = document.getElementById('dep-type')?.value;
  const tvaTog  = document.getElementById('dep-tva-toggle');
  const isLoyer = type === 'loyer';
  document.getElementById('dep-tva-section')?.classList.toggle('hidden', !isLoyer);
  document.getElementById('dep-periodicite-section')?.classList.toggle('hidden', isLoyer);
  // Défaut annuelle pour taxe foncière et PNO (si pas en édition)
  if (!_editingDepId && (type === 'taxe_fonciere' || type === 'assurance_pno')) {
    setTimeout(() => setPeriodicite('annuelle'), 0);
  }
  const withTva = isLoyer && tvaTog?.checked;
  document.getElementById('dep-tva-rate-row')?.classList.toggle('hidden', !withTva);
  document.getElementById('dep-ht-preview')?.classList.toggle('hidden', !withTva);
  const label = document.getElementById('dep-montant-label');
  if (label) label.textContent = withTva ? 'Montant TTC (€) *' : isLoyer ? 'Montant HT (€) *' : 'Montant (€) *';
  refreshDepPreview();
}

function setPeriodicite(p) {
  _periodicite = p;
  ['mensuelle', 'annuelle'].forEach(v => {
    const btn = document.getElementById(`per-btn-${v}`);
    if (!btn) return;
    if (v === p) { btn.classList.add('bg-blue-600', 'text-white'); btn.classList.remove('bg-slate-700', 'text-slate-400'); }
    else         { btn.classList.remove('bg-blue-600', 'text-white'); btn.classList.add('bg-slate-700', 'text-slate-400'); }
  });
}

function refreshDepPreview() {
  const type   = document.getElementById('dep-type')?.value;
  const m      = parseFloat(document.getElementById('dep-montant')?.value) || 0;
  const hasTva = document.getElementById('dep-tva-toggle')?.checked;
  const rate   = parseFloat(document.getElementById('dep-tva-rate')?.value) || 10;
  if (type === 'loyer' && hasTva && m > 0) {
    const el = document.getElementById('dep-ht-val');
    if (el) el.innerHTML = fmt(m / (1 + rate / 100));
  }
}

async function saveDepenseImmo() {
  const type   = document.getElementById('dep-type')?.value;
  const date   = document.getElementById('dep-date')?.value;
  const rawVal = document.getElementById('dep-montant')?.value || '';
  const m      = parseFloat(String(rawVal).replace(',', '.')) || 0;
  const note   = document.getElementById('dep-note')?.value?.trim() || '';
  if (!type || !date || !m) { alert('Type, date et montant sont obligatoires.'); return; }
  const isLoyer = type === 'loyer';
  const hasTva  = isLoyer && document.getElementById('dep-tva-toggle')?.checked;
  const tvaRate = hasTva ? parseFloat(document.getElementById('dep-tva-rate')?.value) / 100 : null;
  const ht      = hasTva ? m / (1 + tvaRate) : m;
  const bienId  = _depBienId; // capture avant fermeture
  const editId  = _editingDepId;
  const data = {
    bien_id: bienId, type, date,
    montant_ttc:   m,
    tva_rate:      tvaRate,
    montant_ht:    isLoyer ? ht : m,
    periodicite:   isLoyer ? null : _periodicite,
    periode_debut: isLoyer ? (() => {
      if (_loyerFreq === 'mensuel') {
        const mois  = parseInt(document.getElementById('dep-mois-unique')?.value) || 1;
        const annee = parseInt(document.getElementById('dep-annee-unique')?.value) || new Date().getFullYear();
        return `${annee}-${String(mois).padStart(2,'0')}-01`;
      }
      const mois  = parseInt(document.getElementById('dep-mois-debut')?.value) || 1;
      const annee = parseInt(document.getElementById('dep-annee-debut')?.value) || new Date().getFullYear();
      return `${annee}-${String(mois).padStart(2,'0')}-01`;
    })() : '',
    periode_fin: isLoyer ? (() => {
      if (_loyerFreq === 'mensuel') {
        const mois  = parseInt(document.getElementById('dep-mois-unique')?.value) || 1;
        const annee = parseInt(document.getElementById('dep-annee-unique')?.value) || new Date().getFullYear();
        return `${annee}-${String(mois).padStart(2,'0')}-${String(new Date(annee, mois, 0).getDate()).padStart(2,'0')}`;
      }
      if (_loyerFreq === 'trimestriel') {
        const moisD  = parseInt(document.getElementById('dep-mois-debut')?.value) || 1;
        const anneeD = parseInt(document.getElementById('dep-annee-debut')?.value) || new Date().getFullYear();
        const fm     = moisD + 2;
        const finAn  = anneeD + Math.floor((fm - 1) / 12);
        const finM   = ((fm - 1) % 12) + 1;
        return `${finAn}-${String(finM).padStart(2,'0')}-${String(new Date(finAn, finM, 0).getDate()).padStart(2,'0')}`;
      }
      // Personnalisé
      const mois  = parseInt(document.getElementById('dep-mois-fin')?.value) || 1;
      const annee = parseInt(document.getElementById('dep-annee-fin')?.value) || new Date().getFullYear();
      return `${annee}-${String(mois).padStart(2,'0')}-${String(new Date(annee, mois, 0).getDate()).padStart(2,'0')}`;
    })() : '',
    note,
  };
  setGlobalLoader(true, editId ? 'Mise à jour…' : 'Enregistrement…');
  try {
    closeDepenseImmoModal();
    if (editId) {
      const idx = STATE.depenses_immo.findIndex(d => d.id === editId);
      if (idx !== -1) STATE.depenses_immo[idx] = { ...STATE.depenses_immo[idx], ...data };
    } else {
      STATE.depenses_immo.push({ id: newId('dep'), ...data });
    }
    autoSaveToFile();
    setEl('immo-dep-table', immoDepensesTable(bienId));
    setEl('immo-reel',      immoBloc3(bienId));
    const b = STATE.biens_immo.find(x => x.id === bienId);
    if (b && document.getElementById('immo-echeances-bloc')) setEl('immo-echeances-bloc', immoEcheancesBloc(b));
  } catch (err) {
    console.error('saveDepenseImmo error:', err);
    alert('Erreur : ' + (err.message || err));
  } finally { setGlobalLoader(false); }
}

async function confirmDeleteDepenseImmo(id, bienId) {
  if (!confirm('Supprimer cette entrée ?')) return;
  setGlobalLoader(true, 'Suppression…');
  try {
    STATE.depenses_immo = STATE.depenses_immo.filter(d => d.id !== id);
    autoSaveToFile();
    setEl('immo-dep-table', immoDepensesTable(bienId));
    setEl('immo-reel',      immoBloc3(bienId));
    const b = STATE.biens_immo.find(x => x.id === bienId);
    if (b && document.getElementById('immo-echeances-bloc')) setEl('immo-echeances-bloc', immoEcheancesBloc(b));
  } catch (err) { alert('Erreur : ' + err.message); }
  finally { setGlobalLoader(false); }
}
