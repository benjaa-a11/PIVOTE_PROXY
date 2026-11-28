# PIVOTE_PROXY

Proxy escalable en **Cloudflare Workers (Plan Gratis)** para **Pivote App**.  
Extrae transmisiones en vivo de YouTube (como `https://www.youtube.com/@luzutv/live`), consulta los canales guardados en **Firebase Firestore** y sirve un stream **HLS (`.m3u8`) reescrito** bajo tu propio dominio (`https://midominio.dev/proxy/luzutv`), sin usar WebView y evitando el **Error 153** y bloqueos `403` por IP de GoogleVideo.

---

## Arquitectura

1. **Lookup en Firebase Firestore (Edge REST API):**
   - `GET /proxy/:channel` o `GET /proxy/:channel/master.m3u8` busca el canal por `id`, `slug` o `name` en la colección `channels` de Firestore (`studio-5370598519-a320c`), cacheado en Cloudflare Edge Cache (`60s`).
2. **Extractor Multi-Cliente de YouTube Live:**
   - Resuelve URLs de canal (`/live`, `@handle/live`, `watch?v=...`, `youtu.be/...`) mediante:
     1. Resolución de página + parser O(n) de `ytInitialPlayerResponse`
     2. Cadena de fallback Innertube `/youtubei/v1/player`: `IOS` -> `ANDROID_VR` -> `TVHTML5` -> `MWEB`
   - Cachea el `hlsManifestUrl` en Edge Cache (`180s`) y lo invalida automáticamente si YouTube rota o expira el token.
3. **Proxy HLS con Reescritura de Segmentos (Anti-403 IP-Lock):**
   - Reescribe todos los sub-playlists, segmentos (`.ts`/`.m4s`), `#EXT-X-MAP` y `#EXT-X-KEY` hacia `/hls?u=...&s=...` firmado con **HMAC-SHA256** y restringido a dominios oficiales (`*.googlevideo.com`, `*.youtube.com`).
   - Hace streaming directo de `response.body` sin buffering en memoria (<10ms CPU por request en Plan Gratis).

---

## Instalación y Despliegue

> Requiere **Node.js 20+** (`npm`) y una cuenta de **Cloudflare** (Plan Gratis).

```bash
# 1. Instalar dependencias
npm install

# 2. Crear archivo de secretos locales para pruebas
cp .dev.vars.example .dev.vars

# 3. Correr pruebas unitarias y verificación de tipos
npm run typecheck
npm test

# 4. Probar en local
npm run dev

# 5. Configurar secretos en producción (Cloudflare)
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put PROXY_SIGNING_SECRET
# (Opcional) Si tus reglas de Firestore bloquean escrituras públicas:
# npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON

# 6. Desplegar a Cloudflare Workers
npm run deploy
```

---

## Configuración en Firebase Firestore

Crea documentos en la colección **`channels`** de tu proyecto `studio-5370598519-a320c` (o usa la API del proxy):

- **Document ID:** `luzutv`
- **Campos:**
  - `slug` (string): `"luzutv"`
  - `name` (string): `"Luzu TV"`
  - `youtubeUrl` (string): `"https://www.youtube.com/@luzutv/live"`
  - `active` (boolean): `true`
  - `mode` (string): `"proxy"` (`"proxy"` recomendado para Flutter/ExoPlayer, o `"redirect"`)

### Reglas mínimas de Firestore (si usas solo `FIREBASE_API_KEY`)
```txt
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /channels/{channelId} {
      allow read: if true;
      allow write: if false; // Usa FIREBASE_SERVICE_ACCOUNT_JSON en el Worker para escribir desde /api/channels
    }
  }
}
```

---

## Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/admin` | Panel de administración web (crea canales, prueba vivos y genera URLs automáticas bajo tu dominio) |
| `GET` | `/proxy/:channel` | Devuelve el playlist HLS maestro reescrito (`.m3u8`) listo para reproducir |
| `GET` | `/proxy/:channel/master.m3u8` | Alias con extensión `.m3u8` para players estrictos (ExoPlayer / iOS AVPlayer) |
| `GET` | `/proxy/:channel?mode=json` | Devuelve metadata del canal, `videoId`, `title` y `proxyUrl` |
| `GET` | `/proxy/:channel?refresh=1` | Fuerza re-extracción saltando caché |
| `GET` | `/api/channels` | Lista todos los canales registrados en Firestore |
| `POST` | `/api/channels` | Crea/actualiza un canal (requiere `Authorization: Bearer <ADMIN_TOKEN>`) |
| `PUT` | `/api/channels/:id` | Actualiza un canal (requiere `Authorization: Bearer <ADMIN_TOKEN>`) |
| `DELETE` | `/api/channels/:id` | Elimina un canal (requiere `Authorization: Bearer <ADMIN_TOKEN>`) |
| `GET` | `/health` | Estado del Worker |

### Ejemplo en Flutter (`media_kit` / `video_player`)

```dart
// Sin WebView, sin Error 153:
final streamUrl = 'https://midominio.dev/proxy/luzutv/master.m3u8';
```
