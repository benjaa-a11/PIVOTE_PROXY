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
  const slugEncoded = encodeURIComponent(channel.slug);

  if (status.status === 'live' && status.videoId) {
    const safeVideoId = escHtml(status.videoId);

    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <link rel="preconnect" href="https://www.youtube.com" crossorigin />
  <link rel="preconnect" href="https://www.google.com" crossorigin />
  <link rel="preconnect" href="https://googlevideo.com" crossorigin />
  <link rel="preconnect" href="https://i.ytimg.com" crossorigin />
  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
      -webkit-user-select: none;
    }
    html, body {
      width: 100%;
      height: 100%;
      background: #000;
      overflow: hidden;
      touch-action: none;
      cursor: default;
    }
    #stage {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      background: #000;
      overflow: hidden;
      pointer-events: none;
    }
    /* Overscan hides YouTube top title bar & bottom watermark outside the 16:9 viewport */
    #player-wrap {
      position: absolute;
      top: -68px;
      left: -2px;
      width: calc(100% + 4px);
      height: calc(100% + 136px);
      opacity: 0;
      transition: opacity 0.22s ease-out;
      pointer-events: none;
      will-change: opacity;
    }
    #player-wrap.is-playing {
      opacity: 1;
    }
    #player-wrap iframe {
      width: 100%;
      height: 100%;
      border: 0;
      pointer-events: none;
    }
    /* Full transparent interaction blocker: zero clicks, zero hover, zero context menu */
    #shield {
      position: fixed;
      inset: 0;
      z-index: 9999;
      background: transparent;
      touch-action: none;
    }
  </style>
</head>
<body oncontextmenu="return false">
  <div id="stage">
    <div id="player-wrap">
      <div id="yt-player"></div>
    </div>
  </div>
  <div id="shield"></div>

  <script>
    (function () {
      var VIDEO_ID = ${JSON.stringify(safeVideoId)};
      var ORIGIN = ${JSON.stringify(workerOrigin)};
      var CHECK_URL = ORIGIN + '/player/' + ${JSON.stringify(slugEncoded)} + '?check=1';
      var START_MUTED = ${startMuted ? 'true' : 'false'};
      var wrapEl = document.getElementById('player-wrap');
      var player = null;
      var errorCount = 0;
      var hasSyncedInitialLive = false;
      var lastCurrentTime = -1;
      var stallTicks = 0;

      // Block all touch/mouse/keyboard interactions from reaching the embed
      var blockEvent = function (e) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      };
      var shield = document.getElementById('shield');
      ['click', 'dblclick', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'contextmenu'].forEach(function (evt) {
        shield.addEventListener(evt, blockEvent, { passive: false });
      });
      window.addEventListener('keydown', blockEvent, { passive: false });

      function stripCaptions(target) {
        try {
          if (target && typeof target.unloadModule === 'function') {
            target.unloadModule('captions');
            target.unloadModule('cc');
          }
        } catch (e) {}
      }

      function syncToLiveEdge(target, force) {
        try {
          if (!target || typeof target.getDuration !== 'function') return;
          var dur = target.getDuration();
          var cur = target.getCurrentTime();
          if (dur > 0 && (force || (dur - cur > 18))) {
            target.seekTo(dur, true);
          }
        } catch (e) {}
      }

      function setPlayingVisible(visible) {
        if (visible) wrapEl.classList.add('is-playing');
        else wrapEl.classList.remove('is-playing');
      }

      // External bridge ready for Flutter WebViewController.runJavaScript / postMessage
      window.pivotePlayer = {
        mute: function () { try { player && player.mute(); } catch (e) {} },
        unmute: function () {
          try {
            if (player) {
              player.unMute();
              player.setVolume(100);
              player.playVideo();
            }
          } catch (e) {}
        },
        setMuted: function (muted) {
          if (muted) window.pivotePlayer.mute();
          else window.pivotePlayer.unmute();
        },
        setVolume: function (vol) {
          try {
            if (player) {
              player.setVolume(Math.max(0, Math.min(100, Number(vol) || 0)));
              if (vol > 0) player.unMute();
            }
          } catch (e) {}
        },
        isMuted: function () {
          try { return player ? Boolean(player.isMuted()) : START_MUTED; } catch (e) { return false; }
        },
        syncLive: function () { syncToLiveEdge(player, true); }
      };

      window.addEventListener('message', function (ev) {
        var msg = ev && ev.data;
        if (typeof msg === 'string') {
          try { msg = JSON.parse(msg); } catch (e) { return; }
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.pivoteAction === 'mute') window.pivotePlayer.mute();
        else if (msg.pivoteAction === 'unmute') window.pivotePlayer.unmute();
        else if (msg.pivoteAction === 'setVolume') window.pivotePlayer.setVolume(msg.value);
        else if (msg.pivoteAction === 'syncLive') window.pivotePlayer.syncLive();
      });

      window.onYouTubeIframeAPIReady = function () {
        player = new YT.Player('yt-player', {
          width: '100%',
          height: '100%',
          videoId: VIDEO_ID,
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: 1,
            mute: START_MUTED ? 1 : 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            cc_load_policy: 0,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            enablejsapi: 1,
            origin: ORIGIN,
            widget_referrer: ORIGIN
          },
          events: {
            onReady: function (e) {
              try {
                stripCaptions(e.target);
                if (START_MUTED) {
                  e.target.mute();
                } else {
                  e.target.setVolume(100);
                }
                e.target.playVideo();

                if (e.target.getPlayerState && e.target.getPlayerState() === 1) {
                  setPlayingVisible(true);
                }

                // Guarantee autoplay if WebView/browser policy blocked unmuted start
                setTimeout(function () {
                  try {
                    var st = e.target.getPlayerState();
                    if (st === 1) {
                      setPlayingVisible(true);
                    } else if (st !== 3) {
                      e.target.mute();
                      e.target.playVideo();
                    }
                  } catch (err) {}
                }, 900);
              } catch (err) {}
            },
            onStateChange: function (e) {
              // 1 = PLAYING
              if (e.data === 1) {
                errorCount = 0;
                stripCaptions(e.target);
                if (!hasSyncedInitialLive) {
                  hasSyncedInitialLive = true;
                  syncToLiveEdge(e.target, true);
                } else {
                  syncToLiveEdge(e.target, false);
                }
                setPlayingVisible(true);
                return;
              }

              // 3 = BUFFERING: keep visible if already playing so transient buffer doesn't blink
              if (e.data === 3) {
                return;
              }

              // Hide YouTube pause/end overlays immediately and force resume
              setPlayingVisible(false);

              // 2 = PAUSED -> immediately resume live playback
              if (e.data === 2) {
                setTimeout(function () {
                  try {
                    syncToLiveEdge(e.target, false);
                    e.target.playVideo();
                  } catch (err) {}
                }, 150);
                return;
              }

              // 0 = ENDED -> stream ended or rotated videoId
              if (e.data === 0) {
                setTimeout(function () {
                  window.location.replace(window.location.href);
                }, 1500);
              }
            },
            onError: function () {
              setPlayingVisible(false);
              errorCount++;
              setTimeout(function () {
                if (errorCount >= 2) {
                  window.location.replace(window.location.href);
                } else {
                  try {
                    player.loadVideoById(VIDEO_ID);
                  } catch (err) {
                    window.location.replace(window.location.href);
                  }
                }
              }, 1800);
            }
          }
        });
      };

      // Watchdog every 5s: recover stalls & keep locked near the live edge
      setInterval(function () {
        if (!player || typeof player.getPlayerState !== 'function') return;
        try {
          var state = player.getPlayerState();
          var cur = player.getCurrentTime ? player.getCurrentTime() : -1;

          if (state === 1) {
            setPlayingVisible(true);
            stripCaptions(player);
            syncToLiveEdge(player, false);
            if (cur >= 0 && cur === lastCurrentTime) {
              stallTicks++;
              if (stallTicks >= 2) {
                stallTicks = 0;
                syncToLiveEdge(player, true);
                player.playVideo();
              }
            } else {
              stallTicks = 0;
            }
            lastCurrentTime = cur;
          } else if (state === -1 || state === 2 || state === 5) {
            player.playVideo();
          }
        } catch (e) {}
      }, 5000);

      // Verify channel live videoId every 45s in case broadcaster restarted stream
      setInterval(function () {
        fetch(CHECK_URL, { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (!data.isLive || (data.videoId && data.videoId !== VIDEO_ID)) {
              window.location.replace(window.location.href);
            }
          })
          .catch(function () {});
      }, 45000);

      var tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    })();
  </script>
</body>
</html>`;
  }

  // Offline or Scheduled: full-bleed clean image + minimal modern bottom-right corner badge
  const scheduled = status.scheduled;
  const thumbHtml = scheduled?.thumbnailUrl
    ? `<img class="poster" src="${escHtml(scheduled.thumbnailUrl)}" alt="" />`
    : '';

  const timeLine = scheduled
    ? [scheduled.countdownText, scheduled.scheduledText].filter(Boolean).join(' · ')
    : '';
  const scheduledTs = scheduled?.scheduledTimestamp ?? 0;

  const cornerHtml = scheduled
    ? `<div class="corner-pill">
        <div class="pill-row">
          <span class="dot scheduled"></span>
          <span class="pill-title">${escHtml(scheduled.title)}</span>
        </div>
        ${timeLine ? `<div class="pill-sub">${escHtml(timeLine)}</div>` : ''}
      </div>`
    : `<div class="corner-pill">
        <div class="pill-row">
          <span class="dot offline"></span>
          <span class="pill-title">Sin transmisión en vivo</span>
        </div>
      </div>`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
    }
    html, body {
      width: 100%;
      height: 100%;
      background: #050507;
      color: #f4f4f5;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      overflow: hidden;
      pointer-events: none;
      touch-action: none;
    }
    .stage {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      background: #050507;
    }
    .poster {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .vignette {
      position: absolute;
      inset: 0;
      background: radial-gradient(circle at bottom right, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.15) 55%, transparent 100%);
    }
    .corner-pill {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 10;
      max-width: min(300px, calc(100vw - 32px));
      background: rgba(10, 10, 14, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 10px;
      padding: 8px 12px;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    }
    .pill-row {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .dot.scheduled {
      background: #f97316;
      box-shadow: 0 0 8px rgba(249, 115, 22, 0.8);
      animation: pulse 1.8s ease-in-out infinite;
    }
    .dot.offline {
      background: #71717a;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.35; }
    }
    .pill-title {
      font-size: 12px;
      font-weight: 600;
      color: #fafafa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      letter-spacing: -0.01em;
    }
    .pill-sub {
      margin-top: 2px;
      padding-left: 13px;
      font-size: 10.5px;
      color: #a1a1aa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  </style>
</head>
<body oncontextmenu="return false">
  <div class="stage">
    ${thumbHtml}
    ${thumbHtml ? '<div class="vignette"></div>' : ''}
    ${cornerHtml}
  </div>
  <script>
    (function () {
      var CHECK_URL = ${JSON.stringify(workerOrigin)} + '/player/' + ${JSON.stringify(slugEncoded)} + '?check=1';
      var SCHEDULED_TS = ${Number.isFinite(scheduledTs) ? scheduledTs : 0};

      function nextDelayMs() {
        if (SCHEDULED_TS > 0) {
          var diffSec = SCHEDULED_TS - Math.floor(Date.now() / 1000);
          if (diffSec <= 300 && diffSec >= -600) return 5000;
        }
        return 12000;
      }

      function poll() {
        fetch(CHECK_URL, { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && data.isLive) {
              window.location.replace(window.location.href);
              return;
            }
            setTimeout(poll, nextDelayMs());
          })
          .catch(function () {
            setTimeout(poll, 12000);
          });
      }

      setTimeout(poll, nextDelayMs());
    })();
  </script>
</body>
</html>`;
}
