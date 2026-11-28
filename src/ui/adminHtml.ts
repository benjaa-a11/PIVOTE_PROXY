export function renderAdminHtml(): string {
  return `<!DOCTYPE html>
<html lang="es" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PIVOTE_PROXY · Admin Panel</title>
  <style>
    :root {
      --bg: #09090b;
      --surface: #111115;
      --surface-2: #18181d;
      --border: #27272a;
      --border-hover: #3f3f46;
      --text: #fafafa;
      --text-muted: #a1a1aa;
      --accent: #f97316;
      --accent-hover: #ea580c;
      --blue: #3b82f6;
      --green: #10b981;
      --red: #ef4444;
      --yellow: #eab308;
      --radius: 12px;
      --font: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--font);
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    .container {
      max-width: 1240px;
      margin: 0 auto;
      padding: 24px 20px 64px;
    }

    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 24px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 28px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-badge {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      background: linear-gradient(135deg, var(--accent), #fb923c);
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 18px;
      color: #fff;
      box-shadow: 0 0 24px rgba(249, 115, 22, 0.25);
    }

    .brand h1 {
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }

    .brand p {
      font-size: 13px;
      color: var(--text-muted);
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .domain-pill {
      display: flex;
      align-items: center;
      gap: 8px;
      background: var(--surface);
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 12px;
      color: var(--text-muted);
      font-family: var(--mono);
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 8px var(--green);
    }

    .dot.offline {
      background: var(--red);
      box-shadow: 0 0 8px var(--red);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      padding: 9px 15px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s ease;
      text-decoration: none;
    }

    .btn:hover:not(:disabled) {
      border-color: var(--border-hover);
      background: #202028;
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    .btn-danger {
      color: #fca5a5;
      border-color: rgba(239, 68, 68, 0.35);
      background: rgba(239, 68, 68, 0.1);
    }

    .btn-danger:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.2);
    }

    .btn-sm {
      padding: 6px 10px;
      font-size: 12px;
      border-radius: 7px;
    }

    .grid {
      display: grid;
      grid-template-columns: 400px 1fr;
      gap: 24px;
      align-items: start;
    }

    @media (max-width: 960px) {
      .grid { grid-template-columns: 1fr; }
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
    }

    .card-title {
      font-size: 16px;
      font-weight: 700;
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .card-subtitle {
      font-size: 13px;
      color: var(--text-muted);
      margin-bottom: 18px;
    }

    .form-group {
      margin-bottom: 14px;
    }

    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      margin-bottom: 6px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    input[type="text"],
    input[type="url"],
    input[type="password"],
    select {
      width: 100%;
      padding: 10px 12px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
      font-family: var(--font);
      outline: none;
      transition: border-color 0.15s ease;
    }

    input:focus, select:focus {
      border-color: var(--accent);
    }

    .mono-input {
      font-family: var(--mono) !important;
      font-size: 13px !important;
    }

    .row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }

    .url-preview-box {
      background: rgba(249, 115, 22, 0.07);
      border: 1px dashed rgba(249, 115, 22, 0.4);
      border-radius: 10px;
      padding: 12px;
      margin: 16px 0;
    }

    .url-preview-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #fdba74;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .url-preview-value {
      font-family: var(--mono);
      font-size: 12.5px;
      color: #fff;
      word-break: break-all;
      background: rgba(0, 0, 0, 0.35);
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }

    .switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg);
      margin-bottom: 16px;
    }

    .switch-row span {
      font-size: 13px;
      font-weight: 500;
    }

    input[type="checkbox"] {
      width: 18px;
      height: 18px;
      accent-color: var(--accent);
      cursor: pointer;
    }

    .form-actions {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }

    .form-actions .btn-primary {
      flex: 1;
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
    }

    .search-box {
      flex: 1;
      min-width: 220px;
    }

    .stats-row {
      display: flex;
      gap: 10px;
      font-size: 12px;
      color: var(--text-muted);
    }

    .stat-chip {
      background: var(--surface-2);
      border: 1px solid var(--border);
      padding: 6px 10px;
      border-radius: 8px;
    }

    .channel-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .channel-item {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      transition: border-color 0.15s ease;
    }

    .channel-item:hover {
      border-color: var(--border-hover);
    }

    .channel-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .channel-info {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    .channel-avatar {
      width: 40px;
      height: 40px;
      border-radius: 9px;
      background: var(--bg);
      border: 1px solid var(--border);
      object-fit: cover;
      display: grid;
      place-items: center;
      font-weight: 700;
      font-size: 15px;
      color: var(--accent);
      flex-shrink: 0;
    }

    .channel-name {
      font-size: 15px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .channel-yt {
      font-size: 12px;
      color: var(--text-muted);
      word-break: break-all;
    }

    .badges {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }

    .badge {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .badge-green { background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3); }
    .badge-red { background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3); }
    .badge-blue { background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3); }
    .badge-zinc { background: rgba(161, 161, 170, 0.12); color: #d4d4d8; border: 1px solid rgba(161, 161, 170, 0.25); }

    .channel-url-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      flex-wrap: wrap;
    }

    .channel-url-bar code {
      font-family: var(--mono);
      font-size: 12.5px;
      color: #fdba74;
      word-break: break-all;
    }

    .channel-actions {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .auth-overlay {
      position: fixed;
      inset: 0;
      background: rgba(9, 9, 11, 0.88);
      backdrop-filter: blur(8px);
      display: grid;
      place-items: center;
      padding: 20px;
      z-index: 50;
    }

    .auth-card {
      width: 100%;
      max-width: 420px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 25px 60px rgba(0, 0, 0, 0.6);
    }

    .modal-overlay {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.8);
      backdrop-filter: blur(6px);
      display: none;
      place-items: center;
      padding: 20px;
      z-index: 60;
    }

    .modal-overlay.open {
      display: grid;
    }

    .modal-card {
      width: 100%;
      max-width: 720px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
    }

    video {
      width: 100%;
      border-radius: 10px;
      background: #000;
      margin-top: 12px;
      max-height: 420px;
    }

    .test-result {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 9px;
      font-size: 12.5px;
      display: none;
    }

    .test-result.ok {
      display: block;
      background: rgba(16, 185, 129, 0.12);
      border: 1px solid rgba(16, 185, 129, 0.35);
      color: #6ee7b7;
    }

    .test-result.err {
      display: block;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #fca5a5;
    }

    .test-result.warn {
      display: block;
      background: rgba(234, 179, 8, 0.12);
      border: 1px solid rgba(234, 179, 8, 0.35);
      color: #fde047;
    }

    .schedule-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 8px;
    }

    .schedule-item {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      padding: 8px;
    }

    .schedule-thumb {
      width: 72px;
      height: 42px;
      border-radius: 6px;
      object-fit: cover;
      background: #000;
      flex-shrink: 0;
    }

    .schedule-meta {
      min-width: 0;
      flex: 1;
    }

    .schedule-title {
      font-size: 12.5px;
      font-weight: 600;
      color: #fff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .schedule-time {
      font-size: 11.5px;
      color: #fcd34d;
    }

    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      background: var(--surface-2);
      border: 1px solid var(--border-hover);
      color: var(--text);
      padding: 12px 16px;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      opacity: 0;
      transform: translateY(10px);
      transition: all 0.2s ease;
      pointer-events: none;
      z-index: 100;
    }

    .toast.show {
      opacity: 1;
      transform: translateY(0);
    }

    .empty-state {
      text-align: center;
      padding: 40px 20px;
      color: var(--text-muted);
      border: 1px dashed var(--border);
      border-radius: 10px;
      font-size: 14px;
    }

    .hidden { display: none !important; }
  </style>
</head>
<body>
  <!-- Auth Gate -->
  <div id="authOverlay" class="auth-overlay">
    <div class="auth-card">
      <div class="brand" style="margin-bottom: 18px;">
        <div class="brand-badge">P</div>
        <div>
          <h1>PIVOTE_PROXY Admin</h1>
          <p>Ingresa tu ADMIN_TOKEN para gestionar canales</p>
        </div>
      </div>
      <form id="authForm">
        <div class="form-group">
          <label for="tokenInput">Admin Token</label>
          <input id="tokenInput" type="password" placeholder="Bearer token configurado en Wrangler" required />
        </div>
        <button type="submit" class="btn btn-primary" style="width: 100%;">Ingresar al Panel</button>
        <p id="authError" style="color: #f87171; font-size: 12px; margin-top: 10px;"></p>
      </form>
    </div>
  </div>

  <!-- Main App -->
  <div class="container">
    <header>
      <div class="brand">
        <div class="brand-badge">P</div>
        <div>
          <h1>PIVOTE_PROXY</h1>
          <p>Gestor de canales en vivo · YouTube → HLS Proxy</p>
        </div>
      </div>
      <div class="header-actions">
        <div class="domain-pill" title="Dominio final detectado automáticamente">
          <span id="healthDot" class="dot"></span>
          <span id="currentOriginLabel">...</span>
        </div>
        <button id="refreshListBtn" class="btn btn-sm" type="button">Actualizar lista</button>
        <button id="logoutBtn" class="btn btn-sm btn-danger" type="button">Salir</button>
      </div>
    </header>

    <div class="grid">
      <!-- Left: Channel Form -->
      <section class="card">
        <div class="card-title">
          <span id="formTitle">Agregar Canal</span>
          <button id="cancelEditBtn" class="btn btn-sm hidden" type="button">Cancelar</button>
        </div>
        <p class="card-subtitle">Guarda el canal en Firebase y obtén su URL HLS lista para Flutter.</p>

        <form id="channelForm">
          <input type="hidden" id="editingId" value="" />

          <div class="form-group">
            <label for="channelName">Nombre del canal</label>
            <input id="channelName" type="text" placeholder="Ej: Luzu TV" required />
          </div>

          <div class="row-2">
            <div class="form-group">
              <label for="channelSlug">Slug / ID en URL</label>
              <input id="channelSlug" class="mono-input" type="text" placeholder="luzutv" required />
            </div>
            <div class="form-group">
              <label for="channelCategory">Categoría</label>
              <input id="channelCategory" type="text" placeholder="Streaming" value="Streaming" />
            </div>
          </div>

          <div class="form-group">
            <label for="youtubeUrl">URL de YouTube (Vivo o Canal)</label>
            <input id="youtubeUrl" type="url" placeholder="https://www.youtube.com/@luzutv/live" required />
          </div>

          <div class="row-2">
            <div class="form-group">
              <label for="channelMode">Modo de entrega</label>
              <select id="channelMode">
                <option value="proxy">Proxy HLS (Recomendado Flutter)</option>
                <option value="redirect">Redirect 302</option>
              </select>
            </div>
            <div class="form-group">
              <label for="logoUrl">Logo URL (opcional)</label>
              <input id="logoUrl" type="url" placeholder="https://.../logo.png" />
            </div>
          </div>

          <div class="switch-row">
            <span>Canal activo en la app</span>
            <input id="channelActive" type="checkbox" checked />
          </div>

          <!-- Auto-generated Final Domain URL -->
          <div class="url-preview-box">
            <div class="url-preview-label">
              <span>URL final generada automáticamente</span>
              <button id="copyPreviewUrlBtn" class="btn btn-sm" type="button">Copiar</button>
            </div>
            <div id="generatedUrlPreview" class="url-preview-value">
              https://tu-dominio/proxy/canal/master.m3u8
            </div>
          </div>

          <div class="form-actions">
            <button id="testExtractBtn" class="btn" type="button">Probar YouTube</button>
            <button id="saveChannelBtn" class="btn btn-primary" type="submit">Guardar Canal</button>
          </div>

          <div id="testExtractResult" class="test-result"></div>
        </form>
      </section>

      <!-- Right: Channels Directory -->
      <section class="card">
        <div class="toolbar">
          <input id="searchInput" class="search-box" type="text" placeholder="Buscar por nombre, slug o URL..." />
          <div class="stats-row">
            <div class="stat-chip">Total: <strong id="totalCount">0</strong></div>
            <div class="stat-chip">Activos: <strong id="activeCount">0</strong></div>
          </div>
        </div>

        <div id="channelsContainer" class="channel-list">
          <div class="empty-state">Cargando canales desde Firestore...</div>
        </div>
      </section>
    </div>
  </div>

  <!-- Live Player Test Modal -->
  <div id="playerModal" class="modal-overlay">
    <div class="modal-card">
      <div class="card-title">
        <span id="modalChannelTitle">Vista previa HLS</span>
        <button id="closeModalBtn" class="btn btn-sm" type="button">Cerrar</button>
      </div>
      <p id="modalStreamUrl" class="channel-yt" style="font-family: var(--mono); margin-top: 4px;"></p>
      <video id="hlsVideo" controls autoplay playsinline></video>
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script src="https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js"></script>
  <script>
    const TOKEN_KEY = 'pivote_proxy_admin_token';
    const originUrl = window.location.origin;
    let adminToken = sessionStorage.getItem(TOKEN_KEY) || '';
    let allChannels = [];
    let slugManuallyEdited = false;
    let hlsInstance = null;

    const $ = (id) => document.getElementById(id);

    $('currentOriginLabel').textContent = originUrl;

    function showToast(msg) {
      const el = $('toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 2600);
    }

    function escHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function slugify(val) {
      return (val || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\\u0300-\\u036f]/g, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    }

    function buildFinalProxyUrl(slug) {
      const clean = slugify(slug) || 'canal';
      return originUrl + '/proxy/' + encodeURIComponent(clean) + '/master.m3u8';
    }

    function updateUrlPreview() {
      const slug = $('channelSlug').value || $('channelName').value;
      $('generatedUrlPreview').textContent = buildFinalProxyUrl(slug);
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        showToast('URL copiada al portapapeles');
      } catch {
        showToast('No se pudo copiar automáticamente');
      }
    }

    async function apiFetch(path, options = {}) {
      const headers = new Headers(options.headers || {});
      if (adminToken) {
        headers.set('Authorization', 'Bearer ' + adminToken);
      }
      if (options.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(originUrl + path, { ...options, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('HTTP ' + res.status));
      }
      return data;
    }

    async function verifyToken(token) {
      const res = await fetch(originUrl + '/api/admin/verify', {
        headers: { Authorization: 'Bearer ' + token }
      });
      return res.ok;
    }

    function setAuthenticated(ok) {
      if (ok) {
        $('authOverlay').classList.add('hidden');
        loadChannels();
      } else {
        $('authOverlay').classList.remove('hidden');
      }
    }

    $('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authError').textContent = '';
      const candidate = $('tokenInput').value.trim();
      try {
        const valid = await verifyToken(candidate);
        if (!valid) {
          $('authError').textContent = 'Token inválido. Verifica tu ADMIN_TOKEN en Cloudflare.';
          return;
        }
        adminToken = candidate;
        sessionStorage.setItem(TOKEN_KEY, adminToken);
        setAuthenticated(true);
      } catch (err) {
        $('authError').textContent = 'Error de conexión: ' + err.message;
      }
    });

    $('logoutBtn').addEventListener('click', () => {
      adminToken = '';
      sessionStorage.removeItem(TOKEN_KEY);
      $('tokenInput').value = '';
      setAuthenticated(false);
    });

    $('channelName').addEventListener('input', () => {
      if (!slugManuallyEdited && !$('editingId').value) {
        $('channelSlug').value = slugify($('channelName').value);
      }
      updateUrlPreview();
    });

    $('channelSlug').addEventListener('input', () => {
      slugManuallyEdited = true;
      updateUrlPreview();
    });

    $('copyPreviewUrlBtn').addEventListener('click', () => {
      copyText($('generatedUrlPreview').textContent);
    });

    function resetForm() {
      $('editingId').value = '';
      $('channelName').value = '';
      $('channelSlug').value = '';
      $('youtubeUrl').value = '';
      $('channelCategory').value = 'Streaming';
      $('logoUrl').value = '';
      $('channelMode').value = 'proxy';
      $('channelActive').checked = true;
      $('formTitle').textContent = 'Agregar Canal';
      $('saveChannelBtn').textContent = 'Guardar Canal';
      $('cancelEditBtn').classList.add('hidden');
      $('testExtractResult').className = 'test-result';
      $('testExtractResult').textContent = '';
      slugManuallyEdited = false;
      updateUrlPreview();
    }

    $('cancelEditBtn').addEventListener('click', resetForm);

    function formatScheduleTime(item) {
      const parts = [];
      if (item.countdownText) parts.push(item.countdownText);
      if (item.scheduledText) parts.push(item.scheduledText);
      if (item.scheduledStartTime && !item.scheduledText) {
        try {
          parts.push(new Date(item.scheduledStartTime).toLocaleString());
        } catch {}
      }
      return parts.join(' · ') || 'Programado en YouTube';
    }

    function renderStatusResult(box, res) {
      if (res.status === 'live' && res.stream) {
        box.className = 'test-result ok';
        box.innerHTML =
          '<strong>EN VIVO:</strong> ' + escHtml(res.stream.title || res.stream.videoId) +
          '<br><small>videoId: ' + escHtml(res.stream.videoId) + ' · extractor: ' + escHtml(res.stream.extractor) + '</small>';
        return;
      }

      if (res.status === 'scheduled') {
        const items = (res.upcoming && res.upcoming.length > 0)
          ? res.upcoming
          : (res.scheduled ? [res.scheduled] : []);
        const cards = items.map((item) => {
          const thumb = item.thumbnailUrl
            ? '<img class="schedule-thumb" src="' + escHtml(item.thumbnailUrl) + '" alt="" />'
            : '';
          return '<div class="schedule-item">' +
            thumb +
            '<div class="schedule-meta">' +
              '<div class="schedule-title">' + escHtml(item.title) + '</div>' +
              '<div class="schedule-time">' + escHtml(formatScheduleTime(item)) + '</div>' +
            '</div>' +
          '</div>';
        }).join('');

        box.className = 'test-result warn';
        box.innerHTML = '<strong>PROGRAMACIÓN PRÓXIMA:</strong> ' + escHtml(res.message) +
          '<div class="schedule-list">' + cards + '</div>';
        return;
      }

      box.className = 'test-result err';
      box.innerHTML = '<strong>OFFLINE:</strong> ' +
        escHtml(res.message || 'Este canal actualmente no está transmitiendo en vivo ni tiene programación próxima.');
    }

    $('testExtractBtn').addEventListener('click', async () => {
      const youtubeUrl = $('youtubeUrl').value.trim();
      const box = $('testExtractResult');
      if (!youtubeUrl) {
        box.className = 'test-result err';
        box.textContent = 'Ingresa primero una URL de YouTube.';
        return;
      }
      $('testExtractBtn').disabled = true;
      $('testExtractBtn').textContent = 'Probando...';
      box.className = 'test-result';
      try {
        const res = await apiFetch('/api/admin/test-extract', {
          method: 'POST',
          body: JSON.stringify({ youtubeUrl })
        });
        renderStatusResult(box, res);
      } catch (err) {
        box.className = 'test-result err';
        box.textContent = 'Error al extraer: ' + err.message;
      } finally {
        $('testExtractBtn').disabled = false;
        $('testExtractBtn').textContent = 'Probar YouTube';
      }
    });

    $('channelForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editingId = $('editingId').value;
      const payload = {
        name: $('channelName').value.trim(),
        slug: slugify($('channelSlug').value || $('channelName').value),
        youtubeUrl: $('youtubeUrl').value.trim(),
        category: $('channelCategory').value.trim() || 'Streaming',
        logoUrl: $('logoUrl').value.trim(),
        mode: $('channelMode').value,
        active: $('channelActive').checked
      };

      $('saveChannelBtn').disabled = true;
      try {
        if (editingId) {
          await apiFetch('/api/channels/' + encodeURIComponent(editingId), {
            method: 'PUT',
            body: JSON.stringify(payload)
          });
          showToast('Canal actualizado en Firestore');
        } else {
          await apiFetch('/api/channels', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          showToast('Canal creado en Firestore');
        }
        resetForm();
        await loadChannels();
      } catch (err) {
        const box = $('testExtractResult');
        box.className = 'test-result err';
        box.textContent = 'Error al guardar: ' + err.message;
        showToast('Error: ' + err.message);
      } finally {
        $('saveChannelBtn').disabled = false;
      }
    });

    let playerStallTimer = null;

    function openPlayerModal(name, proxyUrl) {
      $('modalChannelTitle').textContent = 'En vivo · ' + name;
      $('modalStreamUrl').textContent = proxyUrl;
      $('playerModal').classList.add('open');

      const video = $('hlsVideo');
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      if (playerStallTimer) {
        clearInterval(playerStallTimer);
        playerStallTimer = null;
      }

      if (window.Hls && window.Hls.isSupported()) {
        hlsInstance = new window.Hls({
          // 10-second safety delay + aggressive live tuning for slate & stream resilience
          liveSyncDuration: 10,              // Stay 10s behind live edge so it never stutters
          liveMaxLatencyDuration: 25,        // Allow up to 25s latency before seeking forward
          liveDurationInfinity: true,        // Treat as infinite live stream
          manifestLoadingRetryDelay: 1000,   // Retry manifest load after 1s
          manifestLoadingMaxRetry: 100,      // Retry manifest many times
          levelLoadingRetryDelay: 1000,
          levelLoadingMaxRetry: 100,
          fragLoadingRetryDelay: 1000,
          fragLoadingMaxRetry: 50,
          enableWorker: true,
          lowLatencyMode: false,             // Prioritize stability over ultra-low latency
          backBufferLength: 30,              // Keep 30s of back buffer
          maxBufferLength: 20,               // Buffer up to 20s ahead
          maxMaxBufferLength: 40,
        });
        hlsInstance.loadSource(proxyUrl);
        hlsInstance.attachMedia(video);
        hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {});
        });

        // Auto-recover from fatal errors (e.g., media decode errors)
        hlsInstance.on(window.Hls.Events.ERROR, (event, data) => {
          if (data.fatal) {
            switch (data.type) {
              case window.Hls.ErrorTypes.NETWORK_ERROR:
                console.warn('[Pivote] Network error, trying to recover...');
                hlsInstance.startLoad();
                break;
              case window.Hls.ErrorTypes.MEDIA_ERROR:
                console.warn('[Pivote] Media error, trying to recover...');
                hlsInstance.recoverMediaError();
                break;
              default:
                console.error('[Pivote] Fatal error, reloading source...');
                hlsInstance.destroy();
                hlsInstance = new window.Hls({
                  liveSyncDurationCount: 3,
                  liveDurationInfinity: true,
                  manifestLoadingMaxRetry: 100,
                  fragLoadingMaxRetry: 50,
                  lowLatencyMode: false,
                });
                hlsInstance.loadSource(proxyUrl);
                hlsInstance.attachMedia(video);
                break;
            }
          }
        });

        // Stall watchdog: if video hasn't moved in 8 seconds, nudge playback gently
        let lastTime = -1;
        playerStallTimer = setInterval(() => {
          if (!hlsInstance || video.paused) return;
          if (video.currentTime === lastTime && lastTime >= 0) {
            console.warn('[Pivote] Stall detected, recovering playback...');
            hlsInstance.startLoad();
            if (video.buffered.length > 0) {
              const bufEnd = video.buffered.end(video.buffered.length - 1);
              if (bufEnd - video.currentTime > 3) {
                video.currentTime = video.currentTime + 0.25;
              }
            }
            video.play().catch(() => {});
          }
          lastTime = video.currentTime;
        }, 8000);

      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = proxyUrl;
        video.play().catch(() => {});
      }
    }

    $('closeModalBtn').addEventListener('click', () => {
      $('playerModal').classList.remove('open');
      const video = $('hlsVideo');
      video.pause();
      video.removeAttribute('src');
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      if (playerStallTimer) {
        clearInterval(playerStallTimer);
        playerStallTimer = null;
      }
    });

    function renderChannels() {
      const q = $('searchInput').value.trim().toLowerCase();
      const filtered = allChannels.filter((ch) =>
        ch.name.toLowerCase().includes(q) ||
        ch.slug.toLowerCase().includes(q) ||
        ch.youtubeUrl.toLowerCase().includes(q)
      );

      $('totalCount').textContent = String(allChannels.length);
      $('activeCount').textContent = String(allChannels.filter((c) => c.active).length);

      const container = $('channelsContainer');
      if (filtered.length === 0) {
        container.innerHTML = '<div class="empty-state">No hay canales registrados que coincidan.</div>';
        return;
      }

      container.innerHTML = '';
      for (const ch of filtered) {
        const finalUrl = buildFinalProxyUrl(ch.slug);
        const item = document.createElement('div');
        item.className = 'channel-item';

        const avatarHtml = ch.logoUrl
          ? '<img class="channel-avatar" src="' + escHtml(ch.logoUrl) + '" alt="" onerror="this.style.display=\\'none\\'" />'
          : '<div class="channel-avatar">' + escHtml((ch.name[0] || 'P').toUpperCase()) + '</div>';

        item.innerHTML = \`
          <div class="channel-top">
            <div class="channel-info">
              \${avatarHtml}
              <div>
                <div class="channel-name">
                  <span>\${escHtml(ch.name)}</span>
                  <span class="badge \${ch.active ? 'badge-green' : 'badge-red'}">\${ch.active ? 'Activo' : 'Pausado'}</span>
                  <span class="badge badge-blue">\${escHtml(ch.mode)}</span>
                  \${ch.category ? '<span class="badge badge-zinc">' + escHtml(ch.category) + '</span>' : ''}
                </div>
                <div class="channel-yt">\${escHtml(ch.youtubeUrl)}</div>
              </div>
            </div>
            <div class="channel-actions">
              <button class="btn btn-sm" data-action="status">Ver estado</button>
              <button class="btn btn-sm" data-action="play">Probar player</button>
              <button class="btn btn-sm" data-action="edit">Editar</button>
              <button class="btn btn-sm btn-danger" data-action="delete">Eliminar</button>
            </div>
          </div>
          <div class="channel-url-bar">
            <code>\${escHtml(finalUrl)}</code>
            <button class="btn btn-sm" data-action="copy">Copiar URL</button>
          </div>
          <div class="test-result" data-role="status-box" style="margin-top:0;"></div>
        \`;

        const statusBox = item.querySelector('[data-role="status-box"]');
        item.querySelector('[data-action="status"]').addEventListener('click', async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Consultando...';
          try {
            const res = await apiFetch('/proxy/' + encodeURIComponent(ch.slug) + '?mode=json&refresh=1');
            renderStatusResult(statusBox, res);
          } catch (err) {
            statusBox.className = 'test-result err';
            statusBox.textContent = err.message;
          } finally {
            btn.disabled = false;
            btn.textContent = 'Ver estado';
          }
        });

        item.querySelector('[data-action="copy"]').addEventListener('click', () => copyText(finalUrl));
        item.querySelector('[data-action="play"]').addEventListener('click', () => openPlayerModal(ch.name, finalUrl));
        item.querySelector('[data-action="edit"]').addEventListener('click', () => {
          $('editingId').value = ch.id;
          $('channelName').value = ch.name;
          $('channelSlug').value = ch.slug;
          $('youtubeUrl').value = ch.youtubeUrl;
          $('channelCategory').value = ch.category || 'Streaming';
          $('logoUrl').value = ch.logoUrl || '';
          $('channelMode').value = ch.mode || 'proxy';
          $('channelActive').checked = Boolean(ch.active);
          $('formTitle').textContent = 'Editar Canal: ' + ch.name;
          $('saveChannelBtn').textContent = 'Actualizar Canal';
          $('cancelEditBtn').classList.remove('hidden');
          slugManuallyEdited = true;
          updateUrlPreview();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        item.querySelector('[data-action="delete"]').addEventListener('click', async () => {
          if (!confirm('¿Eliminar el canal "' + ch.name + '" de Firestore?')) return;
          try {
            await apiFetch('/api/channels/' + encodeURIComponent(ch.id), { method: 'DELETE' });
            showToast('Canal eliminado');
            await loadChannels();
          } catch (err) {
            showToast('Error al eliminar: ' + err.message);
          }
        });

        container.appendChild(item);
      }
    }

    async function loadChannels() {
      try {
        const data = await apiFetch('/api/channels');
        allChannels = data.channels || [];
        renderChannels();
      } catch (err) {
        $('channelsContainer').innerHTML =
          '<div class="empty-state">Error al cargar canales: ' + err.message + '</div>';
      }
    }

    $('searchInput').addEventListener('input', renderChannels);
    $('refreshListBtn').addEventListener('click', loadChannels);

    // Boot
    (async () => {
      updateUrlPreview();
      try {
        await fetch(originUrl + '/health');
      } catch {
        $('healthDot').classList.add('offline');
      }

      if (adminToken) {
        const ok = await verifyToken(adminToken);
        if (ok) {
          setAuthenticated(true);
          return;
        }
        adminToken = '';
        sessionStorage.removeItem(TOKEN_KEY);
      }
      setAuthenticated(false);
    })();
  </script>
</body>
</html>`;
}
