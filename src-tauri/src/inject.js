(function () {
  'use strict';

  if (window.self !== window.top) return;
  if (window.__imessInitialized) return;
  window.__imessInitialized = true;

  const STORAGE_KEY = 'imess_desktop_settings_v1';

  const DEFAULT_SETTINGS = {
    theme: 'default',
    focusMode: true,
    blockTyping: false,
    blockSeen: false,
    privacyBlur: false,
    cleanLinks: true,
    showFloatingBar: true,
    customCss: ''
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  let settings = loadSettings();

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  // =========================================================================
  // 1. NETWORK PRIVACY INTERCEPTORS (Runs at document_start)
  // =========================================================================
  function shouldBlockUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    const u = urlStr.toLowerCase();
    if (settings.blockTyping && (u.includes('indicate_activity') || u.includes('typing_indicator'))) {
      return true;
    }
    if (settings.blockSeen && (u.includes('item_seen') || u.includes('mark_seen') || u.includes('mark_thread_seen'))) {
      return true;
    }
    return false;
  }

  function payloadMatchesBlocked(data) {
    if (!settings.blockTyping && !settings.blockSeen) return false;
    try {
      let text = '';
      if (typeof data === 'string') {
        text = data;
      } else if (data instanceof ArrayBuffer) {
        text = new TextDecoder('latin1').decode(new Uint8Array(data));
      } else if (ArrayBuffer.isView(data)) {
        text = new TextDecoder('latin1').decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      } else {
        return false;
      }
      const lower = text.toLowerCase();
      if (settings.blockTyping) {
        if (
          lower.includes('indicate_activity') ||
          lower.includes('typing_indicator') ||
          lower.includes('"is_typing":true') ||
          lower.includes('"is_typing":1') ||
          lower.includes('activity_status')
        ) {
          return true;
        }
      }
      if (settings.blockSeen) {
        if (
          lower.includes('mark_thread_seen') ||
          lower.includes('mark_read') ||
          lower.includes('item_seen') ||
          lower.includes('last_read_watermark')
        ) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  try {
    const origWsSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (payloadMatchesBlocked(data)) {
        return;
      }
      return origWsSend.apply(this, arguments);
    };
  } catch (_) {}

  try {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
        const body = init && init.body;
        if (shouldBlockUrl(urlStr) || (body && payloadMatchesBlocked(body))) {
          return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          }));
        }
      } catch (_) {}
      return origFetch.apply(this, arguments);
    };
  } catch (_) {}

  try {
    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__imessUrl = typeof url === 'string' ? url : '';
      return origXhrOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (shouldBlockUrl(this.__imessUrl) || (body && payloadMatchesBlocked(body))) {
        return;
      }
      return origXhrSend.apply(this, arguments);
    };
  } catch (_) {}

  // =========================================================================
  // 2. EXTERNAL LINK CLEANER & BROWSER OPENER
  // =========================================================================
  function isInternalHost(hostname) {
    const h = (hostname || '').toLowerCase();
    if (h === 'l.instagram.com' || h === 'l.facebook.com' || h === 'lm.facebook.com') return false;
    const internal = [
      'instagram.com',
      'facebook.com',
      'meta.com',
      'fbcdn.net',
      'cdninstagram.com',
      'fbsbx.com',
      'messenger.com',
      'threads.net',
      'threads.com',
      'accounts.google.com'
    ];
    return internal.some(d => h === d || h.endsWith('.' + d));
  }

  function cleanUrlJS(rawUrl) {
    try {
      let u = new URL(rawUrl, window.location.origin);
      const h = u.hostname.toLowerCase();
      if (h === 'l.instagram.com' || h === 'l.facebook.com' || h === 'lm.facebook.com') {
        const inner = u.searchParams.get('u');
        if (inner) u = new URL(inner);
      }
      if (settings.cleanLinks) {
        const badParams = [
          'fbclid', 'igsh', 'igshid', 'utm_source', 'utm_medium',
          'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'gclid', 'si'
        ];
        badParams.forEach(p => u.searchParams.delete(p));
      }
      return u.toString();
    } catch (_) {
      return rawUrl;
    }
  }

  function openExternalLink(url) {
    const cleaned = cleanUrlJS(url);
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
        window.__TAURI__.core.invoke('open_external', { url: cleaned });
        return;
      }
    } catch (_) {}
    window.location.assign(cleaned);
  }

  try {
    const origOpen = window.open;
    window.open = function (url) {
      if (url && typeof url === 'string' && /^https?:\/\//i.test(url)) {
        try {
          const parsed = new URL(url);
          if (!isInternalHost(parsed.hostname)) {
            openExternalLink(url);
            return null;
          }
        } catch (_) {}
      }
      return origOpen.apply(this, arguments);
    };
  } catch (_) {}

  document.addEventListener('click', function (e) {
    try {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      const resolved = new URL(href, window.location.origin);
      if ((resolved.protocol === 'http:' || resolved.protocol === 'https:') && !isInternalHost(resolved.hostname)) {
        e.preventDefault();
        e.stopPropagation();
        openExternalLink(resolved.toString());
      }
    } catch (_) {}
  }, true);

  // =========================================================================
  // 3. SMART SIDEBAR DETECTOR & FOCUS MODE
  // =========================================================================
  function isDirectRoute() {
    return window.location.pathname.startsWith('/direct');
  }

  function isDarkMode() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = bg && bg.match(/\d+/g);
      if (m && m.length >= 3) {
        const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
        return lum < 128;
      }
    } catch (_) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function tagInstagramSidebar() {
    try {
      const shouldHide = settings.focusMode && isDirectRoute();
      document.documentElement.classList.toggle('imess-focus-active', shouldHide);
      document.documentElement.classList.toggle('imess-dark', isDarkMode());
      document.documentElement.classList.toggle('imess-blur-active', !!settings.privacyBlur);

      const backBtn = document.getElementById('imess-btn-back');
      if (backBtn) {
        backBtn.style.display = isDirectRoute() ? 'none' : 'inline-flex';
      }

      if (!shouldHide) {
        document.querySelectorAll('[data-imess-sidebar="1"]').forEach(el => {
          el.removeAttribute('data-imess-sidebar');
        });
        document.querySelectorAll('[data-imess-spacer="1"]').forEach(el => {
          el.removeAttribute('data-imess-spacer');
        });
        return;
      }

      const navLink =
        document.querySelector('a[href="/reels/"]') ||
        document.querySelector('a[href="/explore/"]') ||
        document.querySelector('a[href="/"] svg[aria-label="Home"], a[href="/"] svg[aria-label="Trang chủ"]');

      if (!navLink) return;

      let node = navLink;
      let sidebarEl = null;

      while (node && node !== document.body && node !== document.documentElement) {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const isRailSize =
          rect.left <= 16 &&
          rect.width >= 50 &&
          rect.width <= 340 &&
          rect.height >= window.innerHeight * 0.65;
        if (
          isRailSize &&
          (style.position === 'fixed' ||
            style.position === 'sticky' ||
            (node.parentElement && node.parentElement.children.length >= 2))
        ) {
          sidebarEl = node;
        }
        node = node.parentElement;
      }

      if (sidebarEl) {
        sidebarEl.setAttribute('data-imess-sidebar', '1');

        const parent = sidebarEl.parentElement;
        if (parent) {
          Array.from(parent.children).forEach(child => {
            if (child === sidebarEl) return;
            const r = child.getBoundingClientRect();
            const cs = getComputedStyle(child);
            const ml = parseFloat(cs.marginLeft) || 0;
            const pl = parseFloat(cs.paddingLeft) || 0;
            if (r.width > 0 && r.width <= 260 && r.left <= 16 && child.innerText.trim() === '') {
              child.setAttribute('data-imess-sidebar', '1');
            } else if (ml >= 50 || pl >= 50 || r.left >= 50) {
              child.setAttribute('data-imess-spacer', '1');
            }
          });
        }

        const grandParent = parent && parent.parentElement;
        if (grandParent && parent.getBoundingClientRect().width <= 340) {
          parent.setAttribute('data-imess-sidebar', '1');
          Array.from(grandParent.children).forEach(sibling => {
            if (sibling === parent) return;
            sibling.setAttribute('data-imess-spacer', '1');
          });
        }
      }
    } catch (_) {}
  }

  // =========================================================================
  // 4. STYLES & THEMES
  // =========================================================================
  const BASE_AND_THEME_CSS = `
    html.imess-focus-active [data-imess-sidebar="1"] {
      display: none !important;
      width: 0 !important;
      min-width: 0 !important;
      max-width: 0 !important;
      overflow: hidden !important;
    }
    html.imess-focus-active [data-imess-spacer="1"] {
      margin-left: 0 !important;
      padding-left: 0 !important;
      left: 0 !important;
      width: 100vw !important;
      max-width: 100vw !important;
      flex: 1 1 100% !important;
    }
    html.imess-focus-active main[role="main"],
    html.imess-focus-active section main[role="main"] {
      margin-left: 0 !important;
      width: 100vw !important;
      max-width: 100vw !important;
    }

    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(128, 128, 128, 0.35); border-radius: 99px; }
    ::-webkit-scrollbar-thumb:hover { background: rgba(128, 128, 128, 0.55); }

    /* Privacy Blur (Boss Mode) */
    html.imess-blur-active div[role="listitem"],
    html.imess-blur-active div[role="grid"],
    html.imess-blur-active div[role="row"] {
      filter: blur(9px) !important;
      transition: filter 0.22s ease !important;
    }
    html.imess-blur-active div[role="listitem"]:hover,
    html.imess-blur-active div[role="grid"]:hover,
    html.imess-blur-active div[role="row"]:hover {
      filter: blur(0px) !important;
    }

    /* THEME: ZALO STYLE */
    html[data-imess-theme="zalo"] {
      --ig-primary-button: #0068ff !important;
      --ig-primary-button-hover: #0054d1 !important;
      --ig-link: #0068ff !important;
      --ig-badge: #ff3b30 !important;
    }
    html[data-imess-theme="zalo"]:not(.imess-dark) {
      --ig-primary-background: #ffffff !important;
      --ig-secondary-background: #f3f5f6 !important;
      --ig-highlight-background: #e5efff !important;
      --ig-hover-overlay: rgba(0, 104, 255, 0.06) !important;
      --ig-separator: #dfe4ea !important;
      --chat-outgoing-message-bubble-background-color: #e5efff !important;
      --chat-incoming-message-bubble-background-color: #ffffff !important;
    }
    html[data-imess-theme="zalo"]:not(.imess-dark) div[role="grid"] {
      background-color: #e2e9f1 !important;
    }
    html[data-imess-theme="zalo"].imess-dark {
      --ig-primary-background: #1c1e22 !important;
      --ig-secondary-background: #23262c !important;
      --ig-highlight-background: #203452 !important;
      --ig-separator: #2f333c !important;
      --chat-outgoing-message-bubble-background-color: #1c4a82 !important;
      --chat-incoming-message-bubble-background-color: #2a2d35 !important;
    }
    html[data-imess-theme="zalo"].imess-dark div[role="grid"] {
      background-color: #15171b !important;
    }

    /* THEME: MESSENGER STYLE */
    html[data-imess-theme="messenger"] {
      --ig-primary-button: #0084ff !important;
      --ig-primary-button-hover: #0073e6 !important;
      --ig-link: #0084ff !important;
      --chat-outgoing-message-bubble-background-color: #0084ff !important;
    }
    html[data-imess-theme="messenger"]:not(.imess-dark) {
      --ig-primary-background: #ffffff !important;
      --ig-secondary-background: #f0f2f5 !important;
      --ig-highlight-background: #eaf3ff !important;
      --ig-separator: #e4e6eb !important;
      --chat-incoming-message-bubble-background-color: #e4e6eb !important;
    }
    html[data-imess-theme="messenger"].imess-dark {
      --ig-primary-background: #1c1e21 !important;
      --ig-secondary-background: #242526 !important;
      --ig-highlight-background: #263951 !important;
      --ig-separator: #3a3b3c !important;
      --chat-incoming-message-bubble-background-color: #303030 !important;
    }

    /* THEME: WHATSAPP STYLE */
    html[data-imess-theme="whatsapp"] {
      --ig-primary-button: #00a884 !important;
      --ig-primary-button-hover: #008f6f !important;
      --ig-link: #00a884 !important;
    }
    html[data-imess-theme="whatsapp"]:not(.imess-dark) {
      --ig-primary-background: #ffffff !important;
      --ig-secondary-background: #f0f2f5 !important;
      --ig-highlight-background: #e9edef !important;
      --ig-separator: #e9edef !important;
      --chat-outgoing-message-bubble-background-color: #d9fdd3 !important;
      --chat-incoming-message-bubble-background-color: #ffffff !important;
    }
    html[data-imess-theme="whatsapp"]:not(.imess-dark) div[role="grid"] {
      background-color: #efeae2 !important;
    }
    html[data-imess-theme="whatsapp"].imess-dark {
      --ig-primary-background: #111b21 !important;
      --ig-secondary-background: #202c33 !important;
      --ig-highlight-background: #2a3942 !important;
      --ig-separator: #222e35 !important;
      --chat-outgoing-message-bubble-background-color: #005c4b !important;
      --chat-incoming-message-bubble-background-color: #202c33 !important;
    }
    html[data-imess-theme="whatsapp"].imess-dark div[role="grid"] {
      background-color: #0b141a !important;
    }

    /* THEME: AMOLED MIDNIGHT */
    html[data-imess-theme="amoled"] {
      --ig-primary-background: #000000 !important;
      --ig-secondary-background: #08080a !important;
      --ig-elevated-background: #0e0e12 !important;
      --ig-highlight-background: #18181f !important;
      --ig-separator: #1b1b22 !important;
      --ig-primary-text: #f5f5f7 !important;
      --ig-secondary-text: #9898a6 !important;
      --ig-primary-button: #e1306c !important;
      --chat-outgoing-message-bubble-background-color: #7928ca !important;
      --chat-incoming-message-bubble-background-color: #18181f !important;
    }
    html[data-imess-theme="amoled"] body,
    html[data-imess-theme="amoled"] div[role="grid"] {
      background-color: #000000 !important;
    }

    /* FLOATING CONTROL PILL */
    #imess-floating-bar {
      position: fixed;
      bottom: 14px;
      left: 14px;
      z-index: 2147483640;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 6px;
      border-radius: 999px;
      background: rgba(24, 24, 28, 0.78);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      opacity: 0.42;
      transition: opacity 0.2s ease, transform 0.2s ease;
    }
    #imess-floating-bar:hover {
      opacity: 1;
      transform: translateY(-1px);
    }
    #imess-floating-bar.imess-hidden {
      display: none !important;
    }
    .imess-pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: none;
      background: transparent;
      color: #f4f4f5;
      font-size: 12px;
      font-weight: 500;
      padding: 5px 9px;
      border-radius: 999px;
      cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease;
      white-space: nowrap;
    }
    .imess-pill-btn:hover { background: rgba(255, 255, 255, 0.15); }
    .imess-pill-btn.active { background: rgba(225, 48, 108, 0.28); color: #ff85ad; }
    .imess-pill-btn svg { width: 14px; height: 14px; flex-shrink: 0; }

    /* SETTINGS MODAL */
    #imess-modal-overlay {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      background: rgba(0, 0, 0, 0.58);
      backdrop-filter: blur(6px);
      display: none;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 16px;
    }
    #imess-modal-overlay.open { display: flex; }
    #imess-modal {
      width: 100%;
      max-width: 520px;
      max-height: 88vh;
      overflow-y: auto;
      background: #18181c;
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 18px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
      padding: 22px 24px;
    }
    .imess-m-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 18px;
      padding-bottom: 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.09);
    }
    .imess-m-title {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: -0.2px;
    }
    .imess-m-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: linear-gradient(135deg, #833ab4, #e1306c, #f77737);
      color: #fff;
    }
    .imess-m-close {
      background: rgba(255, 255, 255, 0.08);
      border: none;
      color: #d4d4d8;
      width: 30px;
      height: 30px;
      border-radius: 50%;
      cursor: pointer;
      font-size: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .imess-m-close:hover { background: rgba(255, 255, 255, 0.16); color: #fff; }
    .imess-sec-title {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: #a1a1aa;
      margin: 16px 0 10px;
    }
    .imess-theme-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .imess-theme-card {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 9px 11px;
      border-radius: 11px;
      background: rgba(255, 255, 255, 0.04);
      border: 1.5px solid rgba(255, 255, 255, 0.08);
      color: #e4e4e7;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .imess-theme-card:hover { background: rgba(255, 255, 255, 0.08); }
    .imess-theme-card.selected {
      border-color: #e1306c;
      background: rgba(225, 48, 108, 0.14);
      color: #fff;
    }
    .imess-swatch {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      flex-shrink: 0;
      border: 1px solid rgba(255,255,255,0.25);
    }
    .imess-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 10px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    .imess-row:last-of-type { border-bottom: none; }
    .imess-row-label { font-size: 13.5px; font-weight: 500; color: #f4f4f5; }
    .imess-row-desc { font-size: 11.5px; color: #a1a1aa; margin-top: 2px; line-height: 1.35; }
    .imess-switch {
      position: relative;
      width: 40px;
      height: 22px;
      flex-shrink: 0;
    }
    .imess-switch input { opacity: 0; width: 0; height: 0; }
    .imess-slider {
      position: absolute;
      inset: 0;
      background: #3f3f46;
      border-radius: 999px;
      cursor: pointer;
      transition: background 0.2s;
    }
    .imess-slider:before {
      content: "";
      position: absolute;
      width: 16px;
      height: 16px;
      left: 3px;
      bottom: 3px;
      background: #fff;
      border-radius: 50%;
      transition: transform 0.2s;
    }
    .imess-switch input:checked + .imess-slider { background: #e1306c; }
    .imess-switch input:checked + .imess-slider:before { transform: translateX(18px); }
    #imess-custom-css {
      width: 100%;
      min-height: 78px;
      background: #101014;
      color: #e4e4e7;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 10px;
      padding: 10px;
      font-family: Consolas, "Courier New", monospace;
      font-size: 12px;
      resize: vertical;
      outline: none;
    }
    #imess-custom-css:focus { border-color: #e1306c; }
    .imess-shortcuts {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px 12px;
      margin-top: 8px;
      padding: 10px 12px;
      background: rgba(255, 255, 255, 0.03);
      border-radius: 10px;
      font-size: 11.5px;
      color: #a1a1aa;
    }
    .imess-kbd {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.1);
      color: #f4f4f5;
      font-family: Consolas, monospace;
      font-size: 11px;
      margin-right: 4px;
    }
    .imess-toast {
      position: fixed;
      top: 18px;
      right: 18px;
      z-index: 2147483647;
      background: rgba(24, 24, 28, 0.92);
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.14);
      padding: 9px 15px;
      border-radius: 10px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      box-shadow: 0 10px 30px rgba(0,0,0,0.35);
      opacity: 0;
      transform: translateY(-6px);
      transition: opacity 0.2s ease, transform 0.2s ease;
      pointer-events: none;
    }
    .imess-toast.show { opacity: 1; transform: translateY(0); }
  `;

  function showToast(msg) {
    let el = document.getElementById('imess-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'imess-toast';
      el.className = 'imess-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el.__timer);
    el.__timer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function applySettingsToDOM() {
    if (settings.theme && settings.theme !== 'default') {
      document.documentElement.setAttribute('data-imess-theme', settings.theme);
    } else {
      document.documentElement.removeAttribute('data-imess-theme');
    }

    let customStyle = document.getElementById('imess-custom-style');
    if (!customStyle && document.head) {
      customStyle = document.createElement('style');
      customStyle.id = 'imess-custom-style';
      document.head.appendChild(customStyle);
    }
    if (customStyle) {
      customStyle.textContent = settings.customCss || '';
    }

    const bar = document.getElementById('imess-floating-bar');
    if (bar) {
      bar.classList.toggle('imess-hidden', !settings.showFloatingBar);
    }

    const focusBtn = document.getElementById('imess-btn-focus');
    if (focusBtn) {
      focusBtn.classList.toggle('active', !!settings.focusMode);
    }

    const blurBtn = document.getElementById('imess-btn-blur');
    if (blurBtn) {
      blurBtn.classList.toggle('active', !!settings.privacyBlur);
    }

    tagInstagramSidebar();
  }

  function buildUI() {
    if (!document.head || !document.body) return;

    if (!document.getElementById('imess-base-style')) {
      const style = document.createElement('style');
      style.id = 'imess-base-style';
      style.textContent = BASE_AND_THEME_CSS;
      document.head.appendChild(style);
    }

    if (!document.getElementById('imess-floating-bar')) {
      const bar = document.createElement('div');
      bar.id = 'imess-floating-bar';
      bar.innerHTML = `
        <button class="imess-pill-btn" id="imess-btn-back" title="Quay lại Hộp thư đến" style="display:none;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>
          <span>Hộp thư</span>
        </button>
        <button class="imess-pill-btn" id="imess-btn-focus" title="Ẩn/Hiện thanh điều hướng (Ctrl+H)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
        </button>
        <button class="imess-pill-btn" id="imess-btn-blur" title="Làm mờ riêng tư (Ctrl+B)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>
        </button>
        <button class="imess-pill-btn" id="imess-btn-settings" title="Cài đặt iMess (Ctrl+,)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      `;
      document.body.appendChild(bar);

      document.getElementById('imess-btn-back').addEventListener('click', () => {
        window.location.href = 'https://www.instagram.com/direct/inbox/';
      });
      document.getElementById('imess-btn-focus').addEventListener('click', () => {
        window.__imess.toggleSidebar();
      });
      document.getElementById('imess-btn-blur').addEventListener('click', () => {
        window.__imess.toggleBlur();
      });
      document.getElementById('imess-btn-settings').addEventListener('click', () => {
        window.__imess.openSettings();
      });
    }

    if (!document.getElementById('imess-modal-overlay')) {
      const overlay = document.createElement('div');
      overlay.id = 'imess-modal-overlay';
      overlay.innerHTML = `
        <div id="imess-modal" role="dialog" aria-label="Cài đặt iMess">
          <div class="imess-m-header">
            <div class="imess-m-title">
              <span>Cài đặt iMess</span>
              <span class="imess-m-badge">v1.0</span>
            </div>
            <button class="imess-m-close" id="imess-m-close" title="Đóng (Esc)">✕</button>
          </div>

          <div class="imess-sec-title">Giao diện (Themes)</div>
          <div class="imess-theme-grid" id="imess-theme-grid">
            <button class="imess-theme-card" data-theme="default">
              <span class="imess-swatch" style="background:linear-gradient(135deg,#833ab4,#e1306c,#f77737)"></span>
              <span>Instagram</span>
            </button>
            <button class="imess-theme-card" data-theme="zalo">
              <span class="imess-swatch" style="background:#0068ff"></span>
              <span>Zalo</span>
            </button>
            <button class="imess-theme-card" data-theme="messenger">
              <span class="imess-swatch" style="background:#0084ff"></span>
              <span>Messenger</span>
            </button>
            <button class="imess-theme-card" data-theme="whatsapp">
              <span class="imess-swatch" style="background:#00a884"></span>
              <span>WhatsApp</span>
            </button>
            <button class="imess-theme-card" data-theme="amoled">
              <span class="imess-swatch" style="background:#000000"></span>
              <span>AMOLED</span>
            </button>
          </div>

          <div class="imess-sec-title">Tập trung & Quyền riêng tư</div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Chế độ Tập trung (Ẩn thanh menu trái)</div>
              <div class="imess-row-desc">Ẩn Reels, Khám phá, Trang chủ để khung chat rộng toàn màn hình.</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-focus"><span class="imess-slider"></span></label>
          </div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Chặn trạng thái "Đang nhập..."</div>
              <div class="imess-row-desc">Người kia sẽ không thấy bạn đang gõ tin nhắn.</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-typing"><span class="imess-slider"></span></label>
          </div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Chặn trạng thái "Đã xem" (Thử nghiệm)</div>
              <div class="imess-row-desc">Chặn gửi tín hiệu đã đọc khi mở cuộc trò chuyện.</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-seen"><span class="imess-slider"></span></label>
          </div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Làm mờ riêng tư (Boss Mode)</div>
              <div class="imess-row-desc">Tự động làm mờ danh sách chat và tin nhắn, di chuột vào để xem rõ.</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-blur"><span class="imess-slider"></span></label>
          </div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Tự động làm sạch đường link</div>
              <div class="imess-row-desc">Gỡ mã theo dõi (fbclid, igsh, utm) khi mở link ra trình duyệt.</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-links"><span class="imess-slider"></span></label>
          </div>
          <div class="imess-row">
            <div>
              <div class="imess-row-label">Hiện thanh nút điều khiển nhanh (góc trái dưới)</div>
              <div class="imess-row-desc">Tắt đi nếu muốn màn hình sạch 100% (vẫn mở lại bằng Ctrl+,).</div>
            </div>
            <label class="imess-switch"><input type="checkbox" id="imess-opt-bar"><span class="imess-slider"></span></label>
          </div>

          <div class="imess-sec-title">CSS Cá nhân (Custom CSS)</div>
          <textarea id="imess-custom-css" placeholder="/* Dán mã CSS tùy chỉnh của bạn vào đây... */"></textarea>

          <div class="imess-sec-title">Phím tắt nhanh</div>
          <div class="imess-shortcuts">
            <div><span class="imess-kbd">Ctrl+,</span> Mở Cài đặt</div>
            <div><span class="imess-kbd">Ctrl+H</span> Ẩn/Hiện Menu</div>
            <div><span class="imess-kbd">Ctrl+B</span> Làm mờ riêng tư</div>
            <div><span class="imess-kbd">F5</span> Tải lại trang</div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeSettings();
      });
      document.getElementById('imess-m-close').addEventListener('click', closeSettings);

      overlay.querySelectorAll('.imess-theme-card').forEach(btn => {
        btn.addEventListener('click', () => {
          settings.theme = btn.getAttribute('data-theme');
          saveSettings();
          syncModalState();
          applySettingsToDOM();
          showToast('Đã đổi giao diện: ' + btn.innerText.trim());
        });
      });

      const bindToggle = (id, key, labelOn, labelOff) => {
        const el = document.getElementById(id);
        el.addEventListener('change', () => {
          settings[key] = el.checked;
          saveSettings();
          applySettingsToDOM();
          if (labelOn && labelOff) showToast(el.checked ? labelOn : labelOff);
        });
      };

      bindToggle('imess-opt-focus', 'focusMode', 'Đã bật chế độ Tập trung', 'Đã hiện thanh điều hướng');
      bindToggle('imess-opt-typing', 'blockTyping', 'Đã bật chặn "Đang nhập..."', 'Đã tắt chặn "Đang nhập..."');
      bindToggle('imess-opt-seen', 'blockSeen', 'Đã bật chặn "Đã xem"', 'Đã tắt chặn "Đã xem"');
      bindToggle('imess-opt-blur', 'privacyBlur', 'Đã bật làm mờ riêng tư', 'Đã tắt làm mờ riêng tư');
      bindToggle('imess-opt-links', 'cleanLinks', 'Đã bật làm sạch link', 'Đã tắt làm sạch link');
      bindToggle('imess-opt-bar', 'showFloatingBar', 'Đã hiện thanh điều khiển nhanh', 'Đã ẩn thanh điều khiển (Ctrl+, để mở cài đặt)');

      const cssArea = document.getElementById('imess-custom-css');
      cssArea.addEventListener('input', () => {
        settings.customCss = cssArea.value;
        saveSettings();
        applySettingsToDOM();
      });
    }

    syncModalState();
    applySettingsToDOM();
  }

  function syncModalState() {
    const overlay = document.getElementById('imess-modal-overlay');
    if (!overlay) return;
    overlay.querySelectorAll('.imess-theme-card').forEach(btn => {
      btn.classList.toggle('selected', btn.getAttribute('data-theme') === settings.theme);
    });
    const setCheck = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = !!val;
    };
    setCheck('imess-opt-focus', settings.focusMode);
    setCheck('imess-opt-typing', settings.blockTyping);
    setCheck('imess-opt-seen', settings.blockSeen);
    setCheck('imess-opt-blur', settings.privacyBlur);
    setCheck('imess-opt-links', settings.cleanLinks);
    setCheck('imess-opt-bar', settings.showFloatingBar);

    const cssArea = document.getElementById('imess-custom-css');
    if (cssArea && document.activeElement !== cssArea) {
      cssArea.value = settings.customCss || '';
    }
  }

  function openSettings() {
    buildUI();
    syncModalState();
    const overlay = document.getElementById('imess-modal-overlay');
    if (overlay) overlay.classList.add('open');
  }

  function closeSettings() {
    const overlay = document.getElementById('imess-modal-overlay');
    if (overlay) overlay.classList.remove('open');
  }

  window.__imess = {
    openSettings,
    closeSettings,
    toggleSidebar: function () {
      settings.focusMode = !settings.focusMode;
      saveSettings();
      syncModalState();
      applySettingsToDOM();
      showToast(settings.focusMode ? 'Đã ẩn thanh menu (Tập trung)' : 'Đã hiện thanh điều hướng Instagram');
    },
    toggleBlur: function () {
      settings.privacyBlur = !settings.privacyBlur;
      saveSettings();
      syncModalState();
      applySettingsToDOM();
      showToast(settings.privacyBlur ? 'Đã bật làm mờ riêng tư' : 'Đã tắt làm mờ riêng tư');
    }
  };

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeSettings();
      return;
    }
    if (e.key === 'F5') {
      e.preventDefault();
      window.location.reload();
      return;
    }
    if (e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (e.key === ',') {
        e.preventDefault();
        const ov = document.getElementById('imess-modal-overlay');
        if (ov && ov.classList.contains('open')) closeSettings();
        else openSettings();
      } else if (e.key.toLowerCase() === 'h') {
        e.preventDefault();
        window.__imess.toggleSidebar();
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        window.__imess.toggleBlur();
      }
    }
  });

  function startObservers() {
    buildUI();

    let lastHref = window.location.href;
    const debouncedUpdate = (() => {
      let t = null;
      return () => {
        clearTimeout(t);
        t = setTimeout(() => {
          tagInstagramSidebar();
        }, 120);
      };
    })();

    const observer = new MutationObserver(() => {
      if (!document.getElementById('imess-floating-bar')) {
        buildUI();
      }
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        tagInstagramSidebar();
      } else {
        debouncedUpdate();
      }
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(tagInstagramSidebar, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObservers, { once: true });
  } else {
    startObservers();
  }
})();
