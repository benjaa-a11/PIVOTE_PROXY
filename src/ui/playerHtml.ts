import type { ChannelRecord, EmbedStatusResult } from '../types';

function escHtml(str: string | undefined): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPlayerHtml(options: {
  channel: ChannelRecord;
  status: EmbedStatusResult;
  workerOrigin: string;
  startMuted?: boolean;
}): string {
  const { channel, status, workerOrigin, startMuted = false } = options;
  const channelName = escHtml(channel.name);
  const slugEncoded = encodeURIComponent(channel.slug);

  if (status.status === 'live' && status.videoId) {
    const safeVideoId = escHtml(status.videoId);
    const safeOrigin = escHtml(workerOrigin);

    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <title>${channelName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: #000;
      overflow: hidden;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      user-select: none;
      -webkit-user-select: none;
    }
    #stage {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      background: #000;
      overflow: hidden;
    }
    #yt-player {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      border: 0;
      pointer-events: none;
    }
    /* Transparent shield prevents clicks on YouTube logo/title/share overlays */
    #shield {
      position: fixed;
      inset: 0;
      z-index: 10;
      background: transparent;
    }
    #unmute-pill {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 20;
      display: none;
      align-items: center;
      gap: 8px;
      background: rgba(15, 15, 20, 0.86);
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 999px;
      padding: 10px 16px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      backdrop-filter: blur(8px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    }
    #unmute-pill.visible {
      display: inline-flex;
    }
  </style>
</head>
<body>
  <div id="stage">
    <div id="yt-player"></div>
  </div>
  <div id="shield"></div>
  <button id="unmute-pill" type="button">Tocar para activar sonido</button>

  <script>
    (function () {
      var VIDEO_ID = ${JSON.stringify(safeVideoId)};
      var ORIGIN = ${JSON.stringify(safeOrigin)};
      var START_MUTED = ${startMuted ? 'true' : 'false'};
      var CHECK_URL = ORIGIN + '/player/' + ${JSON.stringify(slugEncoded)} + '?check=1';
      var player = null;
      var errorCount = 0;
      var unmutePill = document.getElementById('unmute-pill');
      var shield = document.getElementById('shield');

      function showUnmutePill(show) {
        if (show) unmutePill.classList.add('visible');
        else unmutePill.classList.remove('visible');
      }

      function tryUnmute() {
        if (!player) return;
        try {
          player.unMute();
          player.setVolume(100);
          player.playVideo();
          showUnmutePill(false);
        } catch (e) {}
      }

      unmutePill.addEventListener('click', tryUnmute);
      shield.addEventListener('click', function () {
        if (player && typeof player.isMuted === 'function' && player.isMuted()) {
          tryUnmute();
        }
      });

      window.onYouTubeIframeAPIReady = function () {
        player = new YT.Player('yt-player', {
          width: '100%',
          height: '100%',
          videoId: VIDEO_ID,
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            enablejsapi: 1,
            origin: ORIGIN,
            mute: START_MUTED ? 1 : 0
          },
          events: {
            onReady: function (e) {
              try {
                if (START_MUTED) {
                  e.target.mute();
                  showUnmutePill(true);
                }
                e.target.playVideo();

                // Fallback: if WebView blocked unmuted autoplay, mute and start automatically
                setTimeout(function () {
                  try {
                    var state = e.target.getPlayerState();
                    if (state !== 1 && state !== 3) {
                      e.target.mute();
                      e.target.playVideo();
                      showUnmutePill(true);
                    }
                  } catch (err) {}
                }, 1600);
              } catch (err) {}
            },
            onStateChange: function (e) {
              // 0 = ENDED -> verify if broadcast moved to a new videoId
              if (e.data === 0) {
                setTimeout(function () {
                  window.location.reload();
                }, 2500);
              }
              // 2 = PAUSED unexpectedly -> resume
              if (e.data === 2) {
                setTimeout(function () {
                  try {
                    e.target.playVideo();
                  } catch (err) {}
                }, 800);
              }
            },
            onError: function () {
              errorCount++;
              setTimeout(function () {
                if (errorCount >= 2) {
                  window.location.reload();
                } else {
                  try {
                    player.loadVideoById(VIDEO_ID);
                  } catch (err) {
                    window.location.reload();
                  }
                }
              }, 2500);
            }
          }
        });
      };

      // Background check every 60s in case channel rotated live videoId
      setInterval(function () {
        fetch(CHECK_URL, { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (!data.isLive || (data.videoId && data.videoId !== VIDEO_ID)) {
              window.location.reload();
            }
          })
          .catch(function () {});
      }, 60000);

      var tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    })();
  </script>
</body>
</html>`;
  }

  // Offline or Scheduled slate UI (auto-polls until live)
  const scheduled = status.scheduled;
  const thumbHtml = scheduled?.thumbnailUrl
    ? `<img class="bg-thumb" src="${escHtml(scheduled.thumbnailUrl)}" alt="" />`
    : '';
  const badgeText = status.status === 'scheduled' ? 'PRÓXIMA TRANSMISIÓN' : 'FUERA DE LÍNEA';
  const titleText = escHtml(scheduled?.title || channel.name);
  const subText = escHtml(
    scheduled
      ? [scheduled.countdownText, scheduled.scheduledText].filter(Boolean).join(' · ') ||
          status.message
      : status.message
  );

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <title>${channelName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: #09090b;
      color: #fafafa;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      overflow: hidden;
    }
    .wrap {
      position: relative;
      width: 100%;
      height: 100%;
      display: grid;
      place-items: center;
      padding: 24px;
    }
    .bg-thumb {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      opacity: 0.22;
      filter: blur(18px) scale(1.08);
    }
    .card {
      position: relative;
      z-index: 2;
      max-width: 520px;
      width: 100%;
      background: rgba(17, 17, 21, 0.86);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 16px;
      padding: 28px;
      text-align: center;
      backdrop-filter: blur(12px);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(249, 115, 22, 0.16);
      color: #fdba74;
      border: 1px solid rgba(249, 115, 22, 0.35);
      margin-bottom: 16px;
    }
    .pulse {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #f97316;
      animation: pulse 1.6s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.8); }
    }
    h1 {
      font-size: 20px;
      font-weight: 700;
      margin-bottom: 8px;
      line-height: 1.3;
    }
    p {
      font-size: 14px;
      color: #d4d4d8;
      line-height: 1.5;
    }
    .hint {
      margin-top: 16px;
      font-size: 12px;
      color: #a1a1aa;
    }
  </style>
</head>
<body>
  <div class="wrap">
    ${thumbHtml}
    <div class="card">
      <div class="badge"><span class="pulse"></span> ${badgeText}</div>
      <h1>${titleText}</h1>
      <p>${subText}</p>
      <div class="hint">La transmisión comenzará automáticamente en cuanto inicie el vivo.</div>
    </div>
  </div>
  <script>
    (function () {
      var CHECK_URL = ${JSON.stringify(workerOrigin)} + '/player/' + ${JSON.stringify(slugEncoded)} + '?check=1';
      setInterval(function () {
        fetch(CHECK_URL, { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data.isLive) {
              window.location.reload();
            }
          })
          .catch(function () {});
      }, 20000);
    })();
  </script>
</body>
</html>`;
}
