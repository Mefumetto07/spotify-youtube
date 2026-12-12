/* Spotify → YouTube aktarıcı. Sunucu yok: her şey tarayıcıda çalışır. */
(function () {
  'use strict';

  const SP_AUTH = 'https://accounts.spotify.com/authorize';
  const SP_TOKEN = 'https://accounts.spotify.com/api/token';
  const SP_API = 'https://api.spotify.com/v1';
  const YT_API = 'https://www.googleapis.com/youtube/v3';
  const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
  const SP_SCOPES = 'playlist-read-private playlist-read-collaborative';
  const SEARCH_DAILY_CAP = 100; // YouTube'un varsayılan günlük arama sınırı

  const $ = (id) => document.getElementById(id);
  const LS = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
    del(k) { localStorage.removeItem(k); },
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const decodeHtml = (s) => { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; };

  let job = null;
  let running = false;
  let stopRequested = false;

  // ---------- Ekranlar ----------
  const SCREENS = { scrSetup: 'Kurulum', scrSpotify: 'Adım 1 / 3', scrPick: 'Adım 2 / 3', scrTransfer: 'Adım 3 / 3' };
  function go(id) {
    for (const s of Object.keys(SCREENS)) $(s).classList.toggle('hidden', s !== id);
    $('stepLabel').textContent = SCREENS[id];
    window.scrollTo(0, 0);
  }

  function notice(msg, type) {
    const n = $('notice');
    if (!msg) { n.classList.add('hidden'); return; }
    n.className = 'notice ' + (type || '');
    n.textContent = msg;
    n.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- Ayarlar ----------
  function settings() {
    const c = window.APP_CONFIG || {};
    const s = LS.get('settings', {}) || {};
    return { spotifyClientId: c.spotifyClientId || s.spotifyClientId || '', googleClientId: c.googleClientId || s.googleClientId || '' };
  }
  function hasKeys() { const s = settings(); return !!(s.spotifyClientId && s.googleClientId); }
  function redirectUri() { return location.origin + location.pathname; }

  function initSetup() {
    const s = settings();
    $('spotifyClientId').value = s.spotifyClientId;
    $('googleClientId').value = s.googleClientId;
    $('redirectUri').textContent = redirectUri();
    $('jsOrigin').textContent = location.origin;
    document.querySelectorAll('button[data-copy]').forEach((b) => {
      b.onclick = async () => {
        const text = $(b.dataset.copy).textContent;
        try { await navigator.clipboard.writeText(text); } catch {
          const r = document.createRange(); r.selectNodeContents($(b.dataset.copy));
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand('copy');
        }
        b.textContent = 'Kopyalandı ✓';
        setTimeout(() => { b.textContent = 'Kopyala'; }, 2000);
      };
    });
    $('saveSettings').onclick = () => {
      const sp = $('spotifyClientId').value.trim();
      const gg = $('googleClientId').value.trim();
      if (!sp || !gg) { notice('İki anahtarı da yapıştırman gerekiyor.', 'error'); return; }
      if (!/\.apps\.googleusercontent\.com$/.test(gg)) { notice('Google anahtarı ".apps.googleusercontent.com" ile bitmeli. Doğru kutudan kopyaladığından emin ol.', 'error'); return; }
      LS.set('settings', { spotifyClientId: sp, googleClientId: gg });
      tokenClient = null;
      notice('');
      route();
    };
  }

  // ---------- Spotify (PKCE) ----------
  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function sha256b64url(str) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function spotifyLogin() {
    const verifier = randomHex(48);
    const state = randomHex(8);
    LS.set('sp_pkce', { verifier, state });
    const params = new URLSearchParams({
      response_type: 'code', client_id: settings().spotifyClientId, scope: SP_SCOPES, redirect_uri: redirectUri(),
      state, code_challenge_method: 'S256', code_challenge: await sha256b64url(verifier),
    });
    location.href = SP_AUTH + '?' + params;
  }

  async function spotifyTokenRequest(body) {
    const r = await fetch(SP_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || ('HTTP ' + r.status));
    const old = LS.get('sp_token') || {};
    LS.set('sp_token', {
      access_token: j.access_token,
      refresh_token: j.refresh_token || old.refresh_token,
      expires_at: Date.now() + ((j.expires_in || 3600) - 60) * 1000,
    });
  }

  async function handleSpotifyRedirect() {
    const p = new URLSearchParams(location.search);
    if (!p.has('code') && !p.has('error')) return;
    const saved = LS.get('sp_pkce');
    history.replaceState(null, '', location.pathname);
    LS.del('sp_pkce');
    if (p.get('error')) { notice('Spotify girişi iptal edildi. Tekrar deneyebilirsin.', 'error'); return; }
    if (!saved || saved.state !== p.get('state')) { notice('Spotify girişi doğrulanamadı. Lütfen tekrar dene.', 'error'); return; }
    try {
      await spotifyTokenRequest({
        grant_type: 'authorization_code', code: p.get('code'), redirect_uri: redirectUri(),
        client_id: settings().spotifyClientId, code_verifier: saved.verifier,
      });
    } catch (e) {
      notice('Spotify girişi tamamlanamadı: ' + e.message, 'error');
    }
  }

  async function spotifyAccessToken(forceRefresh) {
    const t = LS.get('sp_token');
    if (!t) return null;
    if (!forceRefresh && Date.now() < t.expires_at) return t.access_token;
    if (!t.refresh_token) { LS.del('sp_token'); return null; }
    try {
      await spotifyTokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: settings().spotifyClientId });
      return LS.get('sp_token').access_token;
    } catch { LS.del('sp_token'); return null; }
  }

  async function spotifyGet(pathOrUrl) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : SP_API + pathOrUrl;
    for (let attempt = 0; attempt < 4; attempt++) {
      const token = await spotifyAccessToken(attempt > 0);
      if (!token) { const e = new Error('Spotify oturumun kapandı, tekrar giriş yap.'); e.status = 401; throw e; }
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      if (r.ok) return r.json();
      if (r.status === 401 && attempt === 0) continue;
      if (r.status === 429) { await sleep((Number(r.headers.get('Retry-After')) || 3) * 1000); continue; }
      const j = await r.json().catch(() => ({}));
      const e = new Error((j.error && j.error.message) || ('HTTP ' + r.status));
      e.status = r.status;
      throw e;
    }
    throw new Error('Spotify çok yoğun, biraz sonra tekrar dene.');
  }

  function spotifyError(e) {
    if (e.status === 401) { LS.del('sp_token'); go('scrSpotify'); notice(e.message, 'error'); return; }
    if (e.status === 403) {
      notice('Spotify izin vermedi. Spotify Dashboard\'da uygulamanı aç, "User Management" kısmına kendi adını ve e-postanı ekle, sonra tekrar dene. '
        + 'Spotify ayrıca hesabın Premium olmasını istiyor.', 'error');
      return;
    }
    notice('Spotify hatası: ' + e.message, 'error');
  }

  async function showPlaylists() {
    const box = $('playlists');
    box.innerHTML = '<p class="hint">Listelerin yükleniyor…</p>';
    try {
      const me = await spotifyGet('/me');
      const lists = [];
      let url = '/me/playlists?limit=50';
      while (url) {
        const j = await spotifyGet(url);
        lists.push(...(j.items || []).filter(Boolean));
        url = j.next;
      }
      // Spotify sadece kendi listelerinin şarkılarını veriyor; diğerlerini gösterme.
      const mine = lists.filter((p) => (p.owner && p.owner.id === me.id) || p.collaborative);
      if (!mine.length) {
        box.innerHTML = '<p class="hint">Kendi oluşturduğun bir liste bulamadım. Aşağıdan şarkıları elle yazabilirsin.</p>';
        $('otherWays').open = true;
        return;
      }
      box.innerHTML = mine.map((p) => {
        const count = (p.items && p.items.total) ?? (p.tracks && p.tracks.total);
        return '<button data-id="' + esc(p.id) + '">' + esc(p.name) + (count != null ? '<br><span>' + count + ' şarkı</span>' : '') + '</button>';
      }).join('');
    } catch (e) {
      box.innerHTML = '';
      spotifyError(e);
    }
  }

  async function loadSpotifyPlaylist(id, btn) {
    const oldHtml = btn && btn.innerHTML;
    if (btn) { btn.disabled = true; btn.textContent = 'Şarkılar alınıyor…'; }
    notice('');
    try {
      const meta = await spotifyGet('/playlists/' + id + '?fields=name');
      const tracks = [];
      let url = '/playlists/' + id + '/items?limit=100&additional_types=track';
      let first = true;
      while (url) {
        let j;
        try { j = await spotifyGet(url); } catch (e) {
          if (first && e.status === 404) { url = '/playlists/' + id + '/tracks?limit=100&additional_types=track'; first = false; continue; }
          throw e;
        }
        first = false;
        for (const entry of j.items || []) {
          const t = entry && (entry.item || entry.track);
          if (!t || t.type === 'episode' || !t.name) continue;
          tracks.push({ title: t.name, artists: (t.artists || []).map((a) => a.name).filter(Boolean), durationMs: t.duration_ms || null });
        }
        url = j.next;
      }
      if (!tracks.length) { notice('Bu listeden şarkı alınamadı. Spotify sadece senin oluşturduğun listelerin şarkılarını veriyor. Başkasının listesiyse önce kendi listene kopyala.', 'error'); return; }
      openJob('sp-' + id, meta.name || 'Spotify listesi', tracks);
    } catch (e) {
      spotifyError(e);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = oldHtml; }
    }
  }

  function loadManual() {
    const tracks = Core.parseTextList($('manualText').value);
    if (!tracks.length) { notice('Önce şarkıları yaz. Her satıra bir şarkı: Sanatçı - Şarkı', 'error'); return; }
    const key = 'tx-' + Core.hashString(tracks.map((t) => t.artists.join(',') + '-' + t.title).join('|'));
    notice('');
    openJob(key, 'Benim listem', tracks);
  }

  // ---------- Aktarım işi ----------
  function saveJob() { if (job) { LS.set('job:' + job.key, job); LS.set('currentJob', job.key); } }

  function openJob(key, name, tracks) {
    const old = LS.get('job:' + key);
    const sameList = old && old.tracks.length === tracks.length && old.tracks.every((t, i) => t.title === tracks[i].title);
    if (sameList) {
      job = old;
      if (job.tracks.some((t) => t.status !== 'pending')) notice('Bu listeye daha önce başlamıştın, kaldığın yerden devam edecek.', 'ok');
    } else {
      job = { key, name, ytName: name, privacy: 'private', ytPlaylistId: null, tracks: tracks.map((t) => ({ ...t, status: 'pending' })) };
    }
    saveJob();
    showJob();
  }

  function searchCount() {
    const s = LS.get('searchCount', {});
    return s.day === Core.pacificDateKey() ? s.n : 0;
  }
  function bumpSearchCount() {
    const day = Core.pacificDateKey();
    const s = LS.get('searchCount', {});
    LS.set('searchCount', { day, n: (s.day === day ? s.n : 0) + 1 });
  }

  function showJob() {
    go('scrTransfer');
    $('jobName').textContent = job.name;
    $('ytName').value = job.ytName;
    $('ytPrivacy').value = job.privacy;
    $('options').classList.toggle('hidden', !!job.ytPlaylistId);
    render();
  }

  function render() {
    if (!job) return;
    const total = job.tracks.length;
    const added = job.tracks.filter((t) => t.status === 'added').length;
    const bad = job.tracks.filter((t) => t.status === 'notfound' || t.status === 'error');
    const pending = total - added - bad.length;
    $('jobCount').textContent = total + ' şarkı';
    $('bar').style.width = (total ? ((total - pending) / total) * 100 : 0) + '%';
    let txt = '';
    if (running) txt = 'Aktarılıyor… ' + (total - pending) + ' / ' + total;
    else if (pending === 0) txt = '✓ Bitti! ' + added + ' şarkı eklendi' + (bad.length ? ', ' + bad.length + ' şarkı bulunamadı.' : '.');
    else if (added || bad.length) txt = added + ' şarkı eklendi, ' + pending + ' şarkı kaldı.';
    $('progressText').textContent = txt;

    $('ytLink').innerHTML = job.ytPlaylistId
      ? '<a target="_blank" rel="noopener" href="https://www.youtube.com/playlist?list=' + esc(job.ytPlaylistId) + '">▶ YouTube\'daki listeyi aç</a>'
      : '';

    const start = $('startBtn');
    start.classList.toggle('hidden', running || pending === 0);
    start.textContent = (added || bad.length) ? 'Kaldığın yerden devam et' : 'YouTube\'a aktar';
    $('stopBtn').classList.toggle('hidden', !running);
    $('newJob').classList.toggle('hidden', running);

    $('quotaInfo').textContent = pending > SEARCH_DAILY_CAP || searchCount() > 0
      ? 'YouTube günde en fazla ' + SEARCH_DAILY_CAP + ' şarkı aramaya izin veriyor. Uzun listeler birkaç günde biter; her gün bu sayfaya gelip "Kaldığın yerden devam et"e basman yeterli.'
      : '';

    $('problemArea').classList.toggle('hidden', !bad.length);
    $('problemList').innerHTML = bad.map((t) => {
      const i = job.tracks.indexOf(t);
      const cand = t.candidate
        ? '<div class="hint">Belki bu: <a target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=' + esc(t.candidate.id) + '">' + esc(t.candidate.title) + '</a> <button data-act="cand" data-i="' + i + '">Bunu ekle</button></div>'
        : '';
      return '<li><b>' + esc(t.title) + '</b> <span class="hint">' + esc(t.artists.join(', ')) + '</span>' + cand
        + '<div class="fix"><input placeholder="YouTube linki" data-in="' + i + '"><button data-act="link" data-i="' + i + '">Ekle</button></div></li>';
    }).join('');
  }

  // ---------- Google / YouTube ----------
  let tokenClient = null;
  let gToken = null;
  let gExpires = 0;
  let afterLogin = null;

  // Google girişi gerekiyorsa açar, sonra işi yapar. Tek butonla çalışsın diye.
  function withGoogle(fn) {
    if (gToken && Date.now() < gExpires) { fn(); return; }
    if (!(window.google && google.accounts && google.accounts.oauth2)) { notice('Google giriş aracı yüklenemedi. Sayfayı yenile; reklam engelleyici varsa bu site için kapat.', 'error'); return; }
    if (!tokenClient) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: settings().googleClientId,
        scope: YT_SCOPE,
        callback: (resp) => {
          const next = afterLogin; afterLogin = null;
          if (resp.error) { notice('Google girişi yapılamadı: ' + resp.error, 'error'); return; }
          if (!google.accounts.oauth2.hasGrantedAllScopes(resp, YT_SCOPE)) { notice('YouTube iznini vermeden liste oluşturamam. Tekrar dene ve izin kutusunu işaretle.', 'error'); return; }
          gToken = resp.access_token;
          gExpires = Date.now() + ((Number(resp.expires_in) || 3600) - 60) * 1000;
          if (next) next();
        },
        error_callback: () => { afterLogin = null; notice('Google girişi kapatıldı. Tekrar denemek için butona bas.', 'error'); },
      });
    }
    afterLogin = fn;
    tokenClient.requestAccessToken();
  }

  function ytError(kind, message, status, reason) {
    const e = new Error(message || kind);
    e.kind = kind; e.status = status; e.reason = reason;
    return e;
  }

  async function yt(method, path, params, body) {
    if (!gToken || Date.now() > gExpires) throw ytError('auth');
    const url = YT_API + path + '?' + new URLSearchParams(params);
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(url, {
        method,
        headers: Object.assign({ Authorization: 'Bearer ' + gToken }, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.ok) return r.json();
      const j = await r.json().catch(() => ({}));
      const err = j.error || {};
      const reason = (err.errors && err.errors[0] && err.errors[0].reason) || err.status || '';
      if (r.status === 401) throw ytError('auth', err.message, 401, reason);
      if (/quotaExceeded|dailyLimitExceeded/i.test(reason)) throw ytError('quota', err.message, r.status, reason);
      if ((r.status === 409 || r.status >= 500 || /rateLimitExceeded/i.test(reason)) && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
      throw ytError('other', err.message || ('HTTP ' + r.status), r.status, reason);
    }
  }

  async function ensurePlaylist() {
    if (job.ytPlaylistId) return;
    job.ytName = $('ytName').value.trim() || job.name;
    job.privacy = $('ytPrivacy').value;
    const pl = await yt('POST', '/playlists', { part: 'snippet,status' }, {
      snippet: { title: job.ytName.slice(0, 150), description: 'Spotify listesinden aktarıldı.' },
      status: { privacyStatus: job.privacy },
    });
    job.ytPlaylistId = pl.id;
    $('options').classList.add('hidden');
    saveJob();
  }

  async function addVideo(t, video, withPosition) {
    const snippet = { playlistId: job.ytPlaylistId, resourceId: { kind: 'youtube#video', videoId: video.id } };
    if (withPosition) {
      const idx = job.tracks.indexOf(t);
      snippet.position = job.tracks.slice(0, idx).filter((x) => x.status === 'added').length;
    }
    try {
      await yt('POST', '/playlistItems', { part: 'snippet' }, { snippet });
    } catch (e) {
      if (withPosition && e.kind === 'other') { delete snippet.position; await yt('POST', '/playlistItems', { part: 'snippet' }, { snippet }); }
      else throw e;
    }
    t.status = 'added';
    t.videoId = video.id;
    t.videoTitle = video.title;
    delete t.error;
  }

  async function processTrack(t) {
    let res;
    try {
      bumpSearchCount();
      res = await yt('GET', '/search', { part: 'snippet', type: 'video', maxResults: 5, q: Core.buildQuery(t) });
    } catch (e) {
      // Günlük arama sınırı dolunca YouTube 403 döner.
      if (e.kind === 'other' && e.status === 403) throw ytError('quota', e.message, 403, e.reason);
      throw e;
    }
    const videos = (res.items || []).filter((i) => i.id && i.id.videoId).map((i) => ({
      id: i.id.videoId, title: decodeHtml(i.snippet.title), channelTitle: decodeHtml(i.snippet.channelTitle), durationSec: null,
    }));
    if (!videos.length) { t.status = 'notfound'; return; }
    try {
      const d = await yt('GET', '/videos', { part: 'contentDetails', id: videos.map((v) => v.id).join(',') });
      for (const it of d.items || []) {
        const v = videos.find((x) => x.id === it.id);
        if (v) v.durationSec = Core.parseISODuration(it.contentDetails && it.contentDetails.duration);
      }
    } catch (e) { if (e.kind === 'quota' || e.kind === 'auth') throw e; }
    const best = Core.pickBest(videos, t);
    t.candidate = { id: best.video.id, title: best.video.title, score: best.score };
    if (best.score >= Core.MATCH_THRESHOLD) await addVideo(t, best.video, false);
    else t.status = 'notfound';
  }

  function handleYtError(e) {
    if (e.kind === 'quota') {
      notice('YouTube bugünlük sınırına ulaştı. Kaldığın yer kayıtlı. Yarın Türkiye saatiyle 11:00\'den sonra bu sayfayı aç ve "Kaldığın yerden devam et"e bas.', 'error');
    } else if (e.kind === 'auth') {
      gToken = null;
      notice('Google oturumunun süresi doldu. "Kaldığın yerden devam et"e tekrar bas.', 'error');
    } else if (e.reason === 'youtubeSignupRequired') {
      notice('Bu Google hesabının YouTube kanalı yok. YouTube\'u açıp kanal oluştur, sonra tekrar dene.', 'error');
    } else {
      notice('YouTube hatası: ' + e.message, 'error');
    }
  }

  async function runTransfer() {
    if (running || !job) return;
    running = true; stopRequested = false;
    notice('');
    render();
    try {
      await ensurePlaylist();
      render();
      for (const t of job.tracks) {
        if (stopRequested) break;
        if (t.status !== 'pending') continue;
        try {
          await processTrack(t);
        } catch (e) {
          if (e.kind === 'quota' || e.kind === 'auth') throw e;
          if (e.reason === 'playlistNotFound') { job.ytPlaylistId = null; saveJob(); throw ytError('other', 'YouTube\'daki liste silinmiş. Tekrar başlatınca yeni liste açılır.'); }
          t.status = 'error'; t.error = e.message;
        }
        saveJob();
        render();
      }
      if (stopRequested) notice('Durduruldu. İstediğin zaman devam edebilirsin.', 'ok');
    } catch (e) {
      handleYtError(e);
    } finally {
      running = false;
      saveJob();
      render();
    }
  }

  async function manualAdd(i, video) {
    if (running) return;
    const t = job.tracks[i];
    running = true; render();
    try {
      await ensurePlaylist();
      await addVideo(t, video, true);
      notice('Eklendi: ' + t.title, 'ok');
    } catch (e) {
      handleYtError(e);
    } finally {
      running = false; saveJob(); render();
    }
  }

  function onProblemClick(ev) {
    const b = ev.target.closest('button[data-act]');
    if (!b || !job) return;
    const i = Number(b.dataset.i);
    const t = job.tracks[i];
    if (b.dataset.act === 'cand' && t.candidate) {
      withGoogle(() => manualAdd(i, { id: t.candidate.id, title: t.candidate.title }));
    } else if (b.dataset.act === 'link') {
      const inp = document.querySelector('input[data-in="' + i + '"]');
      const id = Core.parseYouTubeVideoId(inp && inp.value);
      if (!id) { notice('Geçerli bir YouTube video linki yapıştır.', 'error'); return; }
      withGoogle(() => manualAdd(i, { id, title: id }));
    }
  }

  // ---------- Yönlendirme ----------
  function route() {
    if (!hasKeys()) { go('scrSetup'); return; }
    const cur = LS.get('currentJob');
    const saved = cur && LS.get('job:' + cur);
    if (saved) { job = saved; showJob(); return; }
    if (LS.get('sp_token')) { go('scrPick'); showPlaylists(); return; }
    go('scrSpotify');
  }

  async function init() {
    initSetup();
    $('spotifyLogin').onclick = spotifyLogin;
    $('goManual').onclick = (e) => { e.preventDefault(); go('scrPick'); $('playlists').innerHTML = ''; $('otherWays').open = true; };
    $('spotifyLogout').onclick = (e) => { e.preventDefault(); LS.del('sp_token'); go('scrSpotify'); };
    $('playlists').onclick = (e) => { const b = e.target.closest('button[data-id]'); if (b) loadSpotifyPlaylist(b.dataset.id, b); };
    $('loadLink').onclick = () => {
      const id = Core.parseSpotifyPlaylistId($('playlistLink').value);
      if (!id) { notice('Bu bir Spotify liste linkine benzemiyor.', 'error'); return; }
      if (!LS.get('sp_token')) { notice('Link kullanmak için önce Spotify ile giriş yap.', 'error'); return; }
      loadSpotifyPlaylist(id, $('loadLink'));
    };
    $('loadManual').onclick = loadManual;
    $('startBtn').onclick = () => withGoogle(runTransfer);
    $('stopBtn').onclick = () => { stopRequested = true; };
    $('problemList').onclick = onProblemClick;
    $('newJob').onclick = () => { LS.del('currentJob'); job = null; notice(''); route(); };
    $('openSetup').onclick = (e) => { e.preventDefault(); if (!running) go('scrSetup'); };
    $('ytName').onchange = () => { if (job && !job.ytPlaylistId) { job.ytName = $('ytName').value; saveJob(); } };
    $('ytPrivacy').onchange = () => { if (job && !job.ytPlaylistId) { job.privacy = $('ytPrivacy').value; saveJob(); } };

    await handleSpotifyRedirect();
    route();
  }

  init();
})();
