/* Data layer using localStorage */
const LS_KEYS = {
  rules: 'wb_rules',
  logs: 'wb_logs',
  enabled: 'wb_blocking_enabled'
};

const state = {
  rules: [],
  logs: [],
  enabled: true
};

// Backend API autodetect
const API_BASE = 'http://localhost:8080';
let apiMode = false; // set to true if backend responds

async function apiFetch(path, options={}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) throw new Error(`API ${path} ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return res.text();
}

function loadState() {
  try {
    const rules = JSON.parse(localStorage.getItem(LS_KEYS.rules) || '[]');
    const logs = JSON.parse(localStorage.getItem(LS_KEYS.logs) || '[]');
    const enabled = JSON.parse(localStorage.getItem(LS_KEYS.enabled) ?? 'true');
    state.rules = Array.isArray(rules) ? rules : [];
    state.logs = Array.isArray(logs) ? logs : [];
    state.enabled = typeof enabled === 'boolean' ? enabled : true;
  } catch (e) {
    console.error('loadState error', e);
  }
}

function saveState() {
  // Keep local copy for persistence even in API mode
  localStorage.setItem(LS_KEYS.rules, JSON.stringify(state.rules));
  localStorage.setItem(LS_KEYS.logs, JSON.stringify(state.logs));
  localStorage.setItem(LS_KEYS.enabled, JSON.stringify(state.enabled));
}

/* Utils */
function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
function nowISO() { return new Date().toISOString(); }
function formatTime(ts) { const d = new Date(ts); return d.toLocaleString(); }
function normalizeDomain(input) {
  try {
    let v = input.trim();
    if (!v) return '';
    if (!v.startsWith('http://') && !v.startsWith('https://')) {
      v = 'http://' + v;
    }
    const u = new URL(v);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return input.trim().replace(/^www\./, '');
  }
}

function daysList() { return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']; }

function isWithinSchedule(rule, refDate=new Date()) {
  if (!rule?.schedule?.enabled) return true; // if schedule enabled, treat as active only within window; for status label we use this
  const start = rule.schedule.start || '00:00';
  const end = rule.schedule.end || '23:59';
  const days = Array.isArray(rule.schedule.days) ? rule.schedule.days : [];

  const day = refDate.getDay();
  if (days.length && !days.includes(day)) return false;

  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const mins = refDate.getHours()*60 + refDate.getMinutes();
  const startM = (sh*60+sm);
  const endM = (eh*60+em);

  if (endM >= startM) {
    return mins >= startM && mins <= endM;
  } else {
    // overnight window
    return mins >= startM || mins <= endM;
  }
}

function getRuleStatus(rule) {
  if (!state.enabled) return { label: 'Disabled', cls: 'badge bg-secondary' };
  if (rule.schedule?.enabled) {
    const active = isWithinSchedule(rule);
    return active
      ? { label: 'Blocked (Scheduled)', cls: 'badge bg-danger-subtle text-danger' }
      : { label: 'Scheduled (Inactive)', cls: 'badge bg-secondary' };
  }
  return { label: 'Blocked', cls: 'badge bg-danger-subtle text-danger' };
}

function log(action, website, reason='') {
  state.logs.unshift({ time: nowISO(), website, action, reason });
  if (state.logs.length > 500) state.logs.pop();
  saveState();
  renderLogs();
  updateStats();
}

/* UI helpers */
function showAlert(message, type='success', timeout=2500) {
  const wrap = document.getElementById('alertContainer');
  const el = document.createElement('div');
  el.className = `toast align-items-center text-bg-${type} border-0 show mb-2`;
  el.setAttribute('role','alert');
  el.innerHTML = `<div class="d-flex"><div class="toast-body">${message}</div><button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button></div>`;
  wrap.appendChild(el);
  setTimeout(()=>{ el.remove(); }, timeout);
}

function switchPage(name) {
  document.querySelectorAll('.app-page').forEach(p=>p.classList.add('d-none'));
  document.getElementById(`page-${name}`).classList.remove('d-none');
  document.querySelectorAll('.nav-link').forEach(a=>a.classList.remove('active'));
  document.querySelector(`.nav-link[data-page="${name}"]`)?.classList.add('active');
}

function updateStats() {
  document.getElementById('statBlockedCount').textContent = state.rules.length;
  const scheduled = state.rules.filter(r=>r.schedule?.enabled).length;
  document.getElementById('statScheduledCount').textContent = scheduled;
  document.getElementById('statLogsCount').textContent = state.logs.length;

  const statusBadge = document.getElementById('statusBadge');
  if (state.enabled) {
    statusBadge.textContent = 'ON';
    statusBadge.className = 'badge rounded-pill px-3 py-2 bg-success-subtle text-success fw-semibold';
    document.getElementById('toggleBlocking').checked = true;
  } else {
    statusBadge.textContent = 'OFF';
    statusBadge.className = 'badge rounded-pill px-3 py-2 bg-danger-subtle text-danger fw-semibold';
    document.getElementById('toggleBlocking').checked = false;
  }
}

function renderBlockTable() {
  const tbody = document.getElementById('blockTbody');
  tbody.innerHTML = '';
  state.rules.forEach(rule => {
    const tr = document.createElement('tr');
    const status = getRuleStatus(rule);
    tr.innerHTML = `
      <td class="fw-semibold">${rule.url}</td>
      <td>${rule.category}</td>
      <td>
        ${rule.mode === 'Strict' ? '<span class="badge badge-strict">Strict</span>' : rule.mode === 'Soft' ? '<span class="badge badge-soft">Soft</span>' : '<span class="badge badge-time">Time-limited</span>'}
      </td>
      <td><span class="${status.cls}">${status.label}</span></td>
      <td>
        <div class="btn-group btn-group-sm" role="group">
          <button class="btn btn-outline-secondary" data-action="edit" data-id="${rule.id}"><i class="bi bi-pencil"></i></button>
          <button class="btn btn-outline-danger" data-action="remove" data-id="${rule.id}"><i class="bi bi-trash3"></i></button>
        </div>
      </td>`;
    tbody.appendChild(tr);
  });
}

function renderLogs() {
  const tbody = document.getElementById('logsTbody');
  tbody.innerHTML = '';
  state.logs.forEach(l => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="text-muted">${formatTime(l.time)}</td>
      <td class="fw-semibold">${l.website}</td>
      <td>${l.action}</td>
      <td class="text-muted">${l.reason || '-'}</td>`;
    tbody.appendChild(tr);
  });
}

/* Days chips */
function renderDayChips(container, selected=[]) {
  container.innerHTML = '';
  daysList().forEach((d, idx) => {
    const chip = document.createElement('span');
    chip.className = 'day-chip' + (selected.includes(idx) ? ' active' : '');
    chip.dataset.day = idx.toString();
    chip.textContent = d;
    chip.addEventListener('click', () => {
      chip.classList.toggle('active');
    });
    container.appendChild(chip);
  });
}

function readDayChips(container) {
  return Array.from(container.querySelectorAll('.day-chip.active')).map(c => Number(c.dataset.day));
}

/* CRUD */
function addRule({ url, category, mode, schedule }) {
  const domain = normalizeDomain(url);
  if (!domain) {
    showAlert('Please enter a valid website.', 'danger');
    return false;
  }
  const rule = {
    id: uid(),
    url: domain,
    category: category || 'Custom',
    mode: mode || 'Strict',
    schedule: schedule || { enabled: false, start: '09:00', end: '17:00', days: [] },
    createdAt: nowISO()
  };
  const doLocal = () => {
    if (state.rules.some(r => r.url.toLowerCase() === domain.toLowerCase())) {
      showAlert('Website is already in the block list.', 'warning');
      return false;
    }
    state.rules.unshift(rule);
    saveState();
    renderBlockTable();
    updateStats();
    log('Added', domain, rule.schedule.enabled ? 'Scheduled' : 'Immediate');
    showAlert('Website added to block list.');
    return true;
  };
  if (!apiMode) return doLocal();
  // In API mode, rely on backend to validate duplicates and persistence
  return apiFetch('/api/rules', { method: 'POST', body: JSON.stringify({
      url: domain,
      category: category || 'Custom',
      mode: mode || 'Strict',
      schedule: schedule || { enabled: false, start: '09:00', end: '17:00', days: [] }
    }) })
    .then(created => {
      state.rules.unshift(created);
      saveState();
      renderBlockTable();
      updateStats();
      log('Added', created.url, created.schedule?.enabled ? 'Scheduled' : 'Immediate');
      showAlert('Website added to proxy block list.');
      return true;
    })
    .catch(async (err) => {
      console.error('[addRule] API error:', err);
      try {
        // If duplicate on server (HTTP 409), reflect that in UI, then refresh rules
        if (String(err).includes(' 409')) {
          showAlert('Website is already in the proxy block list.', 'warning');
          try { await refreshFromAPI(false); } catch {}
          return false;
        }
      } catch {}
      console.log('[addRule] Falling back to local mode');
      showAlert('Backend not reachable, saved locally.', 'warning');
      apiMode=false; return doLocal();
    });
}

function updateRule(id, patch) {
  const idx = state.rules.findIndex(r => r.id === id);
  if (idx === -1) return false;
  const doLocal = () => {
    state.rules[idx] = { ...state.rules[idx], ...patch };
    saveState();
    renderBlockTable();
    updateStats();
    log('Updated', state.rules[idx].url, 'Rule updated');
    showAlert('Rule updated.');
    return true;
  };
  if (!apiMode) return doLocal();
  return apiFetch(`/api/rules/${id}`, { method: 'PUT', body: JSON.stringify(patch) })
    .then(updated => {
      state.rules[idx] = updated;
      saveState();
      renderBlockTable();
      updateStats();
      log('Updated', updated.url, 'Rule updated (proxy)');
      showAlert('Rule updated in proxy.');
      return true;
    })
    .catch(() => { showAlert('Backend not reachable, updated locally.', 'warning'); apiMode=false; return doLocal(); });
}

function removeRule(id) {
  const idx = state.rules.findIndex(r => r.id === id);
  if (idx === -1) return;
  const url = state.rules[idx].url;
  const doLocal = () => {
    state.rules.splice(idx,1);
    saveState();
    renderBlockTable();
    updateStats();
    log('Removed', url, 'Deleted by user');
    showAlert('Removed from block list.', 'warning');
  };
  if (!apiMode) return doLocal();
  return apiFetch(`/api/rules/${id}`, { method: 'DELETE' })
    .then(() => { doLocal(); })
    .catch(() => { showAlert('Backend not reachable, removed locally.', 'warning'); apiMode=false; doLocal(); });
}

/* Import/Export */
function exportRules() {
  if (apiMode) {
    apiFetch('/api/export')
      .then(data => {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'blocklist.json';
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(() => { showAlert('Export from proxy failed. Falling back to local.', 'warning'); apiMode=false; exportRules(); });
    return;
  }
  const data = JSON.stringify({ rules: state.rules }, null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'blocklist.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function importRules(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const json = JSON.parse(reader.result);
      if (!json || !Array.isArray(json.rules)) throw new Error('Invalid file');
      if (apiMode) {
        apiFetch('/api/import', { method: 'POST', body: JSON.stringify(json) })
          .then(() => refreshFromAPI(true))
          .then(() => { showAlert('Import successful (proxy)'); })
          .catch(() => { showAlert('Import to proxy failed. Falling back to local.', 'warning'); apiMode=false; importRules(file); });
        return;
      }
      // Merge, de-duplicate by url (local fallback)
      const map = new Map();
      [...state.rules, ...json.rules].forEach(r => {
        const domain = normalizeDomain(r.url);
        if (!domain) return;
        map.set(domain.toLowerCase(), {
          id: uid(),
          url: domain,
          category: r.category || 'Custom',
          mode: r.mode || 'Strict',
          schedule: r.schedule && typeof r.schedule === 'object' ? {
            enabled: !!r.schedule.enabled,
            start: r.schedule.start || '09:00',
            end: r.schedule.end || '17:00',
            days: Array.isArray(r.schedule.days) ? r.schedule.days.filter(n=>Number.isInteger(n) && n>=0 && n<=6) : []
          } : { enabled: false, start: '09:00', end: '17:00', days: [] },
          createdAt: r.createdAt || nowISO()
        });
      });
      state.rules = Array.from(map.values());
      saveState();
      renderBlockTable();
      updateStats();
      log('Imported', '-', `Imported ${map.size} rules`);
      showAlert('Import successful');
    } catch (e) {
      console.error(e);
      showAlert('Import failed. Invalid file.', 'danger');
    }
  };
  reader.readAsText(file);
}

async function refreshFromAPI(showAlerts=false) {
  try {
    // Capture any locally saved rules before switching to API mode, so we can migrate them
    let localRulesSnapshot = [];
    try {
      localRulesSnapshot = JSON.parse(localStorage.getItem(LS_KEYS.rules) || '[]');
      if (!Array.isArray(localRulesSnapshot)) localRulesSnapshot = [];
    } catch { localRulesSnapshot = []; }

    const status = await apiFetch('/api/status');
    const rules = await apiFetch('/api/rules');
    state.enabled = !!status.enabled;
    state.rules = Array.isArray(rules.rules) ? rules.rules : [];
    apiMode = true;
    saveState();
    renderBlockTable();
    renderLogs();
    updateStats();
    console.log('[refreshFromAPI] Synced from backend, rules count:', state.rules.length);
    // Auto-migrate any locally saved rules that are missing on the proxy
    try {
      const backendDomains = new Set(state.rules.map(r => String(r.url || '').toLowerCase()));
      const toMigrate = (localRulesSnapshot || [])
        .map(r => ({
          url: normalizeDomain(r.url),
          category: r.category || 'Custom',
          mode: r.mode || 'Strict',
          schedule: r.schedule && typeof r.schedule === 'object' ? {
            enabled: !!r.schedule.enabled,
            start: r.schedule.start || '09:00',
            end: r.schedule.end || '17:00',
            days: Array.isArray(r.schedule.days) ? r.schedule.days.filter(n => Number.isInteger(n) && n>=0 && n<=6) : []
          } : { enabled: false, start: '09:00', end: '17:00', days: [] }
        }))
        .filter(r => r.url && !backendDomains.has(String(r.url).toLowerCase()));

      if (toMigrate.length) {
        for (const rule of toMigrate) {
          try { await apiFetch('/api/rules', { method: 'POST', body: JSON.stringify(rule) }); }
          catch {}
        }
        // Refresh from API after migration to get authoritative list
        const newRules = await apiFetch('/api/rules');
        state.rules = Array.isArray(newRules.rules) ? newRules.rules : state.rules;
        saveState();
        renderBlockTable();
        updateStats();
        if (showAlerts) showAlert(`Synced ${toMigrate.length} local rule(s) to proxy`);
      }
    } catch (e) { console.warn('[refreshFromAPI] migration error:', e); }
    if (showAlerts) showAlert('Synced with proxy');
  } catch (e) {
    apiMode = false;
    console.error('[refreshFromAPI] Failed to sync with backend:', e);
    if (showAlerts) showAlert('Proxy not reachable. Using local mode.', 'warning');
  }
}

async function initApp() {
  loadState();
  // Try to switch to API mode by fetching status
  try {
    await refreshFromAPI(false);
  } catch (e) {
    console.warn('[initApp] refreshFromAPI failed, using local state:', e);
  }

  // Nav
  document.querySelectorAll('.nav-link[data-page]').forEach(a => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const page = a.getAttribute('data-page');
      switchPage(page);
    });
  });

  // Dashboard toggle
  const toggle = document.getElementById('toggleBlocking');
  toggle.addEventListener('change', () => {
    const setLocal = () => {
      state.enabled = toggle.checked;
      saveState();
      updateStats();
      log(state.enabled ? 'Enabled' : 'Disabled', '-', 'Global blocking toggle');
      showAlert(state.enabled ? 'Blocking enabled' : 'Blocking disabled', state.enabled ? 'success' : 'warning');
    };
    if (!apiMode) return setLocal();
    apiFetch('/api/toggle', { method: 'POST', body: JSON.stringify({ enabled: toggle.checked }) })
      .then(resp => { state.enabled = !!resp.enabled; setLocal(); })
      .catch(() => { apiMode=false; setLocal(); showAlert('Proxy not reachable. Toggled locally.', 'warning'); });
  });

  // Quick Add
  document.getElementById('quickAddForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = document.getElementById('qaUrl').value;
    const category = document.getElementById('qaCategory').value;
    const mode = document.getElementById('qaMode').value;
    const ok = addRule({ url, category, mode, schedule: { enabled: false, start: '09:00', end: '17:00', days: [] }});
    if (ok) {
      e.target.reset();
    }
  });

  // Add Form
  const scheduleEnabled = document.getElementById('scheduleEnabled');
  const scheduleFields = document.getElementById('scheduleFields');
  scheduleEnabled.addEventListener('change', () => {
    scheduleFields.classList.toggle('d-none', !scheduleEnabled.checked);
  });
  renderDayChips(document.getElementById('daysContainer'), []);

  document.getElementById('addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = document.getElementById('url').value;
    const category = document.getElementById('category').value;
    const mode = document.getElementById('mode').value;
    const schedule = scheduleEnabled.checked ? {
      enabled: true,
      start: document.getElementById('startTime').value || '09:00',
      end: document.getElementById('endTime').value || '17:00',
      days: readDayChips(document.getElementById('daysContainer'))
    } : { enabled: false, start: '09:00', end: '17:00', days: [] };

    const ok = addRule({ url, category, mode, schedule });
    if (ok) {
      e.target.reset();
      scheduleFields.classList.add('d-none');
      renderDayChips(document.getElementById('daysContainer'), []);
    }
  });

  document.getElementById('btnClearAdd').addEventListener('click', () => {
    renderDayChips(document.getElementById('daysContainer'), []);
  });

  // Table actions
  document.getElementById('blockTable').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const action = btn.getAttribute('data-action');
    if (action === 'remove') {
      removeRule(id);
    } else if (action === 'edit') {
      const rule = state.rules.find(r => r.id === id);
      if (!rule) return;
      document.getElementById('editId').value = rule.id;
      document.getElementById('editUrl').value = rule.url;
      document.getElementById('editCategory').value = rule.category;
      document.getElementById('editMode').value = rule.mode;
      const editScheduleEnabled = document.getElementById('editScheduleEnabled');
      const editScheduleFields = document.getElementById('editScheduleFields');
      editScheduleEnabled.checked = !!rule.schedule?.enabled;
      editScheduleFields.classList.toggle('d-none', !editScheduleEnabled.checked);
      document.getElementById('editStartTime').value = rule.schedule?.start || '09:00';
      document.getElementById('editEndTime').value = rule.schedule?.end || '17:00';
      renderDayChips(document.getElementById('editDaysContainer'), rule.schedule?.days || []);
      const modal = new bootstrap.Modal(document.getElementById('editModal'));
      modal.show();

      editScheduleEnabled.onchange = () => {
        editScheduleFields.classList.toggle('d-none', !editScheduleEnabled.checked);
      };
    }
  });

  document.getElementById('btnSaveEdit').addEventListener('click', () => {
    const id = document.getElementById('editId').value;
    const url = document.getElementById('editUrl').value;
    const category = document.getElementById('editCategory').value;
    const mode = document.getElementById('editMode').value;
    const editScheduleEnabled = document.getElementById('editScheduleEnabled');
    const schedule = editScheduleEnabled.checked ? {
      enabled: true,
      start: document.getElementById('editStartTime').value || '09:00',
      end: document.getElementById('editEndTime').value || '17:00',
      days: readDayChips(document.getElementById('editDaysContainer'))
    } : { enabled: false, start: '09:00', end: '17:00', days: [] };

    const ok = updateRule(id, { url: normalizeDomain(url), category, mode, schedule });
    if (ok) {
      bootstrap.Modal.getInstance(document.getElementById('editModal'))?.hide();
    }
  });

  // Import/Export
  document.getElementById('btnExport').addEventListener('click', exportRules);
  document.getElementById('fileImport').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) importRules(file);
    e.target.value = '';
  });

  // Logs
  document.getElementById('btnClearLogs').addEventListener('click', () => {
    state.logs = [];
    saveState();
    renderLogs();
    updateStats();
    showAlert('Logs cleared', 'warning');
  });

  // First render
  renderBlockTable();
  renderLogs();
  updateStats();
}

/* Initialize */
window.addEventListener('DOMContentLoaded', () => { initApp(); });
