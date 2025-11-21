/* Local Filtering Proxy with simple REST API
 * - HTTP proxy and HTTPS CONNECT tunneling
 * - Domain-based blocking with subdomain match
 * - REST API for rules and toggle
 * - No external dependencies (Node >= 16 recommended)
 */

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 8080; // proxy + API port (override with env VAR)
const DATA_DIR = path.join(__dirname, 'data');
const RULES_FILE = path.join(DATA_DIR, 'rules.json');

// ----------------------------------------------------------------------------
// Data store
// ----------------------------------------------------------------------------
let store = {
  enabled: true,
  rules: [] // { id, url, category, mode, schedule }
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadStore() {
  ensureDataDir();
  if (!fs.existsSync(RULES_FILE)) {
    fs.writeFileSync(RULES_FILE, JSON.stringify({ enabled: true, rules: [] }, null, 2));
  }
  try {
    const raw = fs.readFileSync(RULES_FILE, 'utf8');
    const json = JSON.parse(raw);
    store.enabled = typeof json.enabled === 'boolean' ? json.enabled : true;
    const rules = Array.isArray(json.rules) ? json.rules : [];
    // sanitize persisted rules
    store.rules = rules.filter(r => r && isValidDomain(r.url));
    const hasExtend = store.rules.some(r => String(r.url || '').toLowerCase() === 'extend.tv');
    if (!hasExtend) {
      store.rules.unshift({
        id: uid(),
        url: 'extend.tv',
        category: 'System',
        mode: 'Strict',
        schedule: { enabled: false, start: '09:00', end: '17:00', days: [] },
        createdAt: new Date().toISOString()
      });
      saveStore();
    }
  } catch (e) {
    console.error('[store] Failed to read rules.json, using defaults', e.message);
    store = { enabled: true, rules: [] };
  }
}

function saveStore() {
  ensureDataDir();
  fs.writeFileSync(RULES_FILE, JSON.stringify(store, null, 2));
}

function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

function normalizeDomain(input) {
  try {
    let v = String(input || '').trim();
    if (!v) return '';
    if (!v.startsWith('http://') && !v.startsWith('https://')) v = 'http://' + v;
    const u = new URL(v);
    return u.hostname;
  } catch {
    return String(input || '').trim();
  }
}

// Accept only well-formed hostnames with at least one dot and TLD-like suffix
function isValidDomain(hostname) {
  if (!hostname) return false;
  const h = String(hostname).toLowerCase();
  if (h.length > 253) return false;
  if (!h.includes('.')) return false; // avoid single-label like "https"
  // Basic RFC 1035/1123-ish check: labels 1-63 chars, alnum or hyphen, no leading/trailing hyphen
  const labels = h.split('.');
  if (labels.some(l => !l || l.length > 63)) return false;
  const labelRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
  if (!labels.every(l => labelRe.test(l))) return false;
  // simple TLD check: last label at least 2 letters
  if (!/^[a-z]{2,}$/i.test(labels[labels.length - 1])) return false;
  return true;
}

// Hosts that commonly trigger DNS/connectivity probes or noisy ENOTFOUNDs we want to ignore in logs
function isSilentHost(host) {
  const h = String(host || '').toLowerCase();
  // Windows connectivity checks
  if (/^(?:ipv6\.)?msft(?:connecttest|ncsi)\.com$/.test(h)) return true;
  // Extend sync endpoints that often fail DNS resolution and are not actionable
  if (h === 'sync.extend.tv') return true;
  if (h.endsWith('.extend.tv')) return true;
  return false;
}

function matchDomain(hostname, ruleDomain) {
  const h = String(hostname || '').toLowerCase();
  const d = String(ruleDomain || '').toLowerCase();
  return h === d || h.endsWith('.' + d);
}

function isBlocked(hostname) {
  if (!store.enabled) return false;
  const domain = String(hostname || '').toLowerCase();
  for (const r of store.rules) {
    if (!isValidDomain(r.url)) continue; // ignore invalid entries to avoid over-blocking
    if (matchDomain(domain, r.url)) {
      // Schedule check (if enabled)
      if (r.schedule && r.schedule.enabled) {
        if (!withinSchedule(r.schedule)) return false; // inactive schedule => allow
      }
      return true; // blocked
    }
  }
  return false;
}

function withinSchedule(schedule) {
  try {
    const now = new Date();
    const day = now.getDay();
    const days = Array.isArray(schedule.days) ? schedule.days : [];
    if (days.length && !days.includes(day)) return false;
    const [sh, sm] = (schedule.start || '00:00').split(':').map(Number);
    const [eh, em] = (schedule.end || '23:59').split(':').map(Number);
    const cur = now.getHours()*60 + now.getMinutes();
    const s = sh*60 + sm;
    const e = eh*60 + em;
    return e >= s ? (cur >= s && cur <= e) : (cur >= s || cur <= e);
  } catch { return true; }
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function parseBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
    });
  });
}

// ----------------------------------------------------------------------------
// REST API
// ----------------------------------------------------------------------------
async function handleApi(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const urlObj = new URL(req.url, `http://${req.headers.host}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/api/status') {
    const body = JSON.stringify({ enabled: store.enabled, ruleCount: store.rules.length });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(body);
  }

  if (req.method === 'GET' && pathname === '/api/rules') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ rules: store.rules }));
  }

  if (req.method === 'POST' && pathname === '/api/rules') {
    const body = await parseBody(req);
    const domain = normalizeDomain(body.url);
    if (!domain || !isValidDomain(domain)) { res.writeHead(400); return res.end('Invalid url'); }
    if (store.rules.some(r => r.url.toLowerCase() === domain.toLowerCase())) {
      res.writeHead(409); return res.end('Already exists');
    }
    const rule = {
      id: uid(),
      url: domain,
      category: body.category || 'Custom',
      mode: body.mode || 'Strict',
      schedule: body.schedule && typeof body.schedule === 'object' ? {
        enabled: !!body.schedule.enabled,
        start: body.schedule.start || '09:00',
        end: body.schedule.end || '17:00',
        days: Array.isArray(body.schedule.days) ? body.schedule.days : []
      } : { enabled: false, start: '09:00', end: '17:00', days: [] },
      createdAt: new Date().toISOString()
    };
    store.rules.unshift(rule);
    saveStore();
    res.writeHead(201, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(rule));
  }

  if (req.method === 'PUT' && pathname.startsWith('/api/rules/')) {
    const id = pathname.split('/').pop();
    const idx = store.rules.findIndex(r => r.id === id);
    if (idx === -1) { res.writeHead(404); return res.end('Not found'); }
    const body = await parseBody(req);
    const patch = { ...body };
    if (patch.url) {
      const nd = normalizeDomain(patch.url);
      if (!isValidDomain(nd)) { res.writeHead(400); return res.end('Invalid url'); }
      patch.url = nd;
    }
    if (patch.schedule && typeof patch.schedule === 'object') {
      patch.schedule = {
        enabled: !!patch.schedule.enabled,
        start: patch.schedule.start || '09:00',
        end: patch.schedule.end || '17:00',
        days: Array.isArray(patch.schedule.days) ? patch.schedule.days : []
      };
    }
    store.rules[idx] = { ...store.rules[idx], ...patch };
    saveStore();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(store.rules[idx]));
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/rules/')) {
    const id = pathname.split('/').pop();
    const idx = store.rules.findIndex(r => r.id === id);
    if (idx === -1) { res.writeHead(404); return res.end('Not found'); }
    store.rules.splice(idx, 1);
    saveStore();
    res.writeHead(204); return res.end();
  }

  if (req.method === 'POST' && pathname === '/api/toggle') {
    const body = await parseBody(req);
    store.enabled = !!body.enabled;
    saveStore();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ enabled: store.enabled }));
  }

  if (req.method === 'GET' && pathname === '/api/export') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ enabled: store.enabled, rules: store.rules }, null, 2));
  }

  if (req.method === 'POST' && pathname === '/api/import') {
    const body = await parseBody(req);
    if (!body || !Array.isArray(body.rules)) { res.writeHead(400); return res.end('Invalid payload'); }
    const map = new Map();
    for (const r of body.rules) {
      const d = normalizeDomain(r.url);
      if (!d || !isValidDomain(d)) continue;
      map.set(d.toLowerCase(), {
        id: uid(),
        url: d,
        category: r.category || 'Custom',
        mode: r.mode || 'Strict',
        schedule: r.schedule && typeof r.schedule === 'object' ? {
          enabled: !!r.schedule.enabled,
          start: r.schedule.start || '09:00',
          end: r.schedule.end || '17:00',
          days: Array.isArray(r.schedule.days) ? r.schedule.days : []
        } : { enabled: false, start: '09:00', end: '17:00', days: [] },
        createdAt: r.createdAt || new Date().toISOString()
      });
    }
    store.rules = Array.from(map.values());
    if (typeof body.enabled === 'boolean') store.enabled = body.enabled;
    saveStore();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ count: store.rules.length }));
  }

  res.writeHead(404); res.end('Not found');
}

// ----------------------------------------------------------------------------
// Proxy logic
// ----------------------------------------------------------------------------
function sendBlocked(res, host) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Blocked</title><style>body{font-family:Segoe UI,Arial,sans-serif;background:#0d1117;color:#e6edf3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0} .card{background:#161b22;border:1px solid #263041;border-radius:12px;padding:28px;max-width:640px} h1{margin:0 0 8px;font-size:22px} .muted{color:#9fb0c2}</style></head><body><div class="card"><h1>Website Blocked</h1><p class="muted">Access to <strong>${host}</strong> is blocked by the local proxy.</p></div></body></html>`;
  res.writeHead(403, { 'Content-Type': 'text/html' });
  res.end(html);
}

function onHttpRequest(req, res) {
  // Handle REST API first
  if (req.url.startsWith('/api/')) {
    return handleApi(req, res);
  }

  // Serve a simple status page at root to avoid 404 when opening in a browser
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost:'+PORT}`);
    const isSelfHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(req.headers.host || ''));
    if (u.pathname === '/' || u.pathname === '/status' || (isSelfHost && u.pathname !== '/api/')) {
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local Proxy</title><style>body{font-family:Segoe UI,Arial,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:32px} .card{background:#161b22;border:1px solid #263041;border-radius:12px;padding:24px;max-width:720px} a{color:#58a6ff;text-decoration:none} .muted{color:#9fb0c2}</style></head><body><div class="card"><h1>Local Filtering Proxy</h1><p class="muted">Running on http://localhost:${PORT}</p><ul><li>Enabled: <strong>${store.enabled ? 'Yes' : 'No'}</strong></li><li>Rules: <strong>${store.rules.length}</strong></li></ul><p>API: <a href="/api/status">/api/status</a>, <a href="/api/rules">/api/rules</a></p><p class="muted">Configure your OS/browser to use this proxy at localhost:${PORT} to filter websites.</p></div></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(html);
    }
  } catch {}

  // Standard HTTP proxying expects absolute-form URL in req.url
  let targetURL;
  try {
    targetURL = new URL(req.url);
  } catch {
    // Some clients may send relative path with Host header; reconstruct
    const host = req.headers.host;
    if (!host) { res.writeHead(400); return res.end('Bad Request'); }
    targetURL = new URL('http://' + host + req.url);
  }

  // Prevent proxying to itself (avoids loops when browsing to localhost:8080)
  if ((targetURL.hostname === 'localhost' || targetURL.hostname === '127.0.0.1') && (Number(targetURL.port) || 80) === PORT) {
    // Allow absolute-form requests targeting our own API to be handled directly
    if (targetURL.pathname.startsWith('/api/')) {
      req.url = targetURL.pathname + targetURL.search;
      return handleApi(req, res);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not Found');
  }

  const hostname = targetURL.hostname;

  // Pre-DNS hard block for extend.tv and subdomains to prevent ENOTFOUND noise
  if (hostname === 'extend.tv' || hostname.endsWith('.extend.tv')) {
    console.log(`[BLOCK HTTP] ${hostname} ${req.method} ${targetURL.href} (extend.tv hard block)`);
    return sendBlocked(res, hostname);
  }

  if (isBlocked(hostname)) {
    console.log(`[BLOCK HTTP] ${hostname} ${req.method} ${targetURL.href}`);
    return sendBlocked(res, hostname);
  }

  // Strip hop-by-hop headers per RFC 7230 6.1
  const hopByHop = new Set([
    'connection',
    'proxy-connection',
    'keep-alive',
    'transfer-encoding',
    'upgrade',
    'te',
    'trailer'
  ]);
  const headers = { ...req.headers };
  // Also remove headers listed in Connection header
  const connectionTokens = String(req.headers['connection'] || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  for (const h of Object.keys(headers)) {
    const lname = h.toLowerCase();
    if (hopByHop.has(lname) || connectionTokens.includes(lname)) {
      delete headers[h];
    }
  }

  const options = {
    protocol: targetURL.protocol,
    hostname: targetURL.hostname,
    port: targetURL.port || 80,
    method: req.method,
    path: targetURL.pathname + targetURL.search,
    headers,
  };

  const proxyReq = http.request(options, (proxyRes) => {
    // Strip hop-by-hop headers in the response too
    const respHeaders = { ...proxyRes.headers };
    for (const h of Object.keys(respHeaders)) {
      const lname = h.toLowerCase();
      if (hopByHop.has(lname)) delete respHeaders[h];
    }
    res.writeHead(proxyRes.statusCode, respHeaders);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', (err) => {
    const silentCodes = new Set(['ECONNRESET','ECONNABORTED','EPIPE','ECANCELED']);
    const hostForLog = targetURL.hostname || '';
    if (!(silentCodes.has(err.code) || (err.code === 'ENOTFOUND' && isSilentHost(hostForLog)))) {
      console.error('[HTTP proxy error]', err.code || '', hostForLog, err.message);
    }
    res.writeHead(502); res.end('Bad Gateway');
  });
  // Avoid hanging sockets if client disconnects mid-request
  req.on('aborted', () => {
    try { proxyReq.destroy(); } catch {}
  });
  // Handle client request stream errors
  req.on('error', (err) => {
    if (['ECONNRESET','ECONNABORTED','EPIPE'].includes(err.code)) return;
    console.error('[HTTP client error]', err.message);
  });
  // Handle server response stream errors
  res.on('error', (err) => {
    if (['ECONNRESET','ECONNABORTED','EPIPE'].includes(err.code)) return;
    console.error('[HTTP response error]', err.message);
  });
  req.pipe(proxyReq);
}

function onConnect(req, clientSocket, head) {
  // req.url is "host:port"
  const [host, portStr] = String(req.url).split(':');
  const port = Number(portStr) || 443;

  // Pre-DNS hard block for extend.tv and subdomains to prevent ENOTFOUND noise
  if (host === 'extend.tv' || host.endsWith('.extend.tv')) {
    console.log(`[BLOCK CONNECT] ${host}:${port} (extend.tv hard block)`);
    clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return clientSocket.destroy();
  }

  if (isBlocked(host)) {
    console.log(`[BLOCK CONNECT] ${host}:${port}`);
    clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return clientSocket.destroy();
  }

  const serverSocket = net.connect(port, host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) serverSocket.write(head);
    serverSocket.pipe(clientSocket);
    clientSocket.pipe(serverSocket);
  });

  serverSocket.on('error', (err) => {
    const silentCodes = new Set(['ECONNRESET','ECONNABORTED','EPIPE','ECANCELED']);
    if (!(silentCodes.has(err.code) || (err.code === 'ENOTFOUND' && isSilentHost(host)))) {
      console.error('[CONNECT error]', err.code || '', `${host}:${port}`, err.message);
    }
    try { clientSocket.end(); } catch {}
  });
  clientSocket.on('error', (err) => {
    if (['ECONNRESET','ECONNABORTED','EPIPE','ECANCELED'].includes(err.code)) return;
    console.error('[CLIENT socket error]', err.message);
  });
  // Close the peer when one side closes
  serverSocket.on('close', () => { try { clientSocket.end(); } catch {} });
  clientSocket.on('close', () => { try { serverSocket.end(); } catch {} });
}

// ----------------------------------------------------------------------------
// Server
// ----------------------------------------------------------------------------
loadStore();
const server = http.createServer(onHttpRequest);
server.on('connect', onConnect);

// Friendly error handler for common listen errors (EADDRINUSE etc.)
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Error: Port ${PORT} is already in use (EADDRINUSE).`);
    console.error(`Hint: Find the process holding the port with: netstat -ano | findstr :${PORT}`);
    console.error(`Then stop it (e.g. taskkill /PID <pid> /F) or run the proxy on another port: set PORT=8081; node backend\\proxy.js`);
    process.exit(1);
  }
  console.error('[server error]', err && err.message ? err.message : err);
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`Local Filtering Proxy running on http://localhost:${PORT}`);
  console.log(`REST API available at http://localhost:${PORT}/api/...`);
});
