# Local Filtering Proxy (Step-by-Step Guide)

This backend runs a local HTTP/HTTPS filtering proxy on `localhost:8080` with a small REST API to manage rules. It has no external dependencies (pure Node.js).

---

## 1) Prerequisites
- **Node.js 16+** installed. Check with:
  - `node -v`

---

## 2) Start the proxy
- From the project root, run:
  ```bash
  node backend/proxy.js
  ```
- Expected output:
  ```
  Local Filtering Proxy running on http://localhost:8080
  REST API available at http://localhost:8080/api/...
  ```
- The first run creates a data file at `backend/data/rules.json`.
- If Windows asks for firewall permission for Node.js, click **Allow** (Private networks).

---

## 3) Verify it is running
- Open in a browser:
  - Status page: `http://localhost:8080/`
  - API status: `http://localhost:8080/api/status`
- You should see JSON like:
  ```json
  { "enabled": true, "ruleCount": 0 }
  ```

---

## 4) Configure Windows system proxy
This proxy filters traffic only when your system/browser uses it.

- Open: Settings → Network & Internet → Proxy.
- Under Manual proxy setup:
  - Turn **Use a proxy server** ON.
  - Address: `localhost`
  - Port: `8080`
  - Click **Save**.
- Restart your browser(s) after changing the system proxy.

To disable later, turn the same switch OFF.

---

## 5) Using the proxy
- When enabled, any domain in the block list (including subdomains) will be blocked.
- HTTP requests receive a simple HTML "Blocked" page.
- HTTPS requests (CONNECT) receive an HTTP 403 on the tunnel.

Subdomain-aware matching: adding `example.com` also blocks `www.example.com`, `a.b.example.com`, etc.

---

## 6) Manage rules via REST API
Base URL: `http://localhost:8080`

- `GET /api/status`
  - Response: `{ enabled, ruleCount }`

- `POST /api/toggle`
  - Body: `{ "enabled": true | false }`
  - Response: `{ enabled }`

- `GET /api/rules`
  - Response: `{ rules: [...] }`

- `POST /api/rules`
  - Body: `{ url, category?, mode?, schedule? }`
  - Response: created rule object

- `PUT /api/rules/:id`
  - Body: any subset of fields above
  - Response: updated rule

- `DELETE /api/rules/:id`
  - Response: 204 No Content

- `GET /api/export`
  - Response: `{ enabled, rules }`

- `POST /api/import`
  - Body: `{ enabled?, rules: [...] }`
  - Response: `{ count }`

Schedule format:
- `{ enabled, start: "HH:MM", end: "HH:MM", days: [0..6] }` where `0=Sun`.

---

## 7) Quick curl examples
Add a rule:
```bash
curl -s -X POST http://localhost:8080/api/rules \
  -H "Content-Type: application/json" \
  -d '{"url": "example.com", "category": "Custom", "mode": "Strict"}'
```

List rules:
```bash
curl -s http://localhost:8080/api/rules
```

Toggle enable/disable:
```bash
curl -s -X POST http://localhost:8080/api/toggle \
  -H "Content-Type: application/json" \
  -d '{"enabled": false}'
```

---

## 8) Frontend UI notes
- The included UI (`index.html` + `js/app.js`) works in two modes:
  - Local mode (no backend): stores rules in `localStorage`.
  - API mode (backend reachable): auto-detects `http://localhost:8080` and syncs rules with the proxy.
- If the proxy is not reachable at page load, the UI will show a warning and operate locally, then periodically retry to connect and auto-switch to API mode when available.

---

## 9) Troubleshooting
- "Proxy not reachable" in UI:
  - Ensure `node backend/proxy.js` is running.
  - Visit `http://localhost:8080/api/status` directly.
  - Check if another process is using port 8080. On Windows PowerShell:
    - `netstat -ano | findstr :8080`
    - `Get-Process -Id <PID>`
  - If the port is occupied, see the next section to change the port.
- Requests not blocked:
  - Confirm system proxy is ON and set to `localhost:8080`.
  - Restart the browser.
  - Check `/api/rules` contains the domain and proxy `enabled` is true.

---

## 10) Change the port (optional)
- In `backend/proxy.js`, update the `PORT` constant (default `8080`).
- In the frontend `js/app.js`, update `API_BASE` to match (default `http://localhost:8080`).
- Restart the proxy and refresh the UI.

---

## 11) Data persistence
- Rules and enabled state are saved at: `backend/data/rules.json`.
- This file is created automatically on first run.

---

## 12) Uninstall / Stop
- To stop the proxy, press `Ctrl+C` in the terminal running it.
- Turn OFF Windows system proxy when you no longer want to filter traffic.

---

## Notes and behavior
- Subdomain-aware blocking as described above.
- CORS is enabled for the REST API so the local UI can call it.
- HTTPS is supported via CONNECT tunneling; blocked tunnels receive 403.
