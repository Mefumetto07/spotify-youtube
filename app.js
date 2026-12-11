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
  let filterBad = false;

  // ---------- Bildirim ----------
  function notice(msg, type) {
    const n = $('notice');
    if (!msg) { n.classList.add('hidden'); return; }
    n.className = 'notice ' + (type || '');
    n.textContent = msg;
    n.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- Ayarlar ----------
  function settings() { return LS.get('settings', { spotifyClientId: '', googleClientId: '' }); }
  function redirectUri() { return location.origin + location.pathname; }

  function initSettings() {
    const s = settings();
    $('spotifyClientId').value = s.spotifyClientId || '';
    $('googleClientId').value = s.googleClientId || '';
    $('redirectUri').textContent = redirectUri();
    $('jsOrigin').textContent = location.origin;
    if (!s.spotifyClientId && !s.googleClientId) $('settings').open = true;
    $('saveSettings').onclick = () => {
      LS.set('settings', {
        spotifyClientId: $('spotifyClientId').value.trim(),
        googleClientId: $('googleClientId').value.trim(),
      });
      tokenClient = null;
      $('settings').open = false;
      notice('Ayarlar kaydedildi.', 'ok');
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
    const cid = settings().spotifyClientId;
    if (!cid) { $('settings').open = true; notice('Önce Ayarlar bölümüne Spotify Client ID yaz ve Kaydet\'e bas.', 'error'); return; }
    const verifier = randomHex(48);
    const state = randomHex(8);
    LS.set('sp_pkce', { verifier, state });
    const params = new URLSearchParams({
      response_type: 'code', client_id: cid, scope: SP_SCOPES, redirect_uri: redirectUri(),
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
    if (p.get('error')) { notice('Spotify girişi iptal edildi ya da reddedildi (' + p.get('error') + ').', 'error'); return; }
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
      if (!token) { showSpotify(false); const e = new Error('Spotify oturumun kapandı, tekrar giriş yap.'); e.status = 401; throw e; }
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      if (r.ok) return r.json();
      if (r.status === 401 && attempt === 0) continue;
      if (r.status === 429) { await sleep((Number(r.headers.get('Retry-After')) || 3) * 1000); continue; }
      const j = await r.json().catch(() => ({}));
      const e = new Error((j.error && j.error.message) || ('HTTP ' + r.status));
      e.status = r.status;
      throw e;
    }
    throw new Error('Spotify çok fazla istek hatası verdi, biraz sonra tekrar dene.');
  }

  function spotifyErrorText(e) {
    if (e.status === 403) {
      return 'Spotify erişim vermedi (403). Spotify Developer Dashboard\'da uygulamanın "User Management" kısmına Spotify e-postanı ekledin mi? '
        + 'Ayrıca Spotify yalnızca senin oluşturduğun listelerin şarkılarını veriyor. (' + e.message + ')';
    }
    return 'Spotify hatası: ' + e.message;
  }

  function showSpotify(on) {
    $('spotifyOut').classList.toggle('hidden', on);
    $('spotifyIn').classList.toggle('hidden', !on);
  }

  async function loadMyPlaylists() {
    const sel = $('playlistSelect');
    sel.innerHTML = '<option value="">Yükleniyor…</option>';
    try {
      const me = await spotifyGet('/me');
      const lists = [];
      let url = '/me/playlists?limit=50';
      while (url) {
        const j = await spotifyGet(url);
        lists.push(...(j.items || []).filter(Boolean));
        url = j.next;
      }
      sel.innerHTML = '<option value="">— Bir liste seç —</option>' + lists.map((p) => {
        const count = (p.items && p.items.total) ?? (p.tracks && p.tracks.total);
        const mine = p.owner && p.owner.id === me.id;
        const label = p.name + (count != null ? ' (' + count + ')' : '') + (mine || p.collaborative ? '' : ' — başkasının');
        return '<option value="' + esc(p.id) + '">' + esc(label) + '</option>';
      }).join('');
    } catch (e) {
      sel.innerHTML = '<option value="">Listeler alınamadı</option>';
      notice(spotifyErrorText(e), 'error');
    }
  }

  async function loadSpotifyPlaylist() {
    const linkId = Core.parseSpotifyPlaylistId($('playlistLink').value);
    if ($('playlistLink').value.trim() && !linkId) { notice('Bu bir Spotify liste linkine benzemiyor.', 'error'); return; }
    const id = linkId || $('playlistSelect').value;
    if (!id) { notice('Bir liste seç ya da link yapıştır.', 'error'); return; }
    const btn = $('loadPlaylist');
    btn.disabled = true; btn.textContent = 'Getiriliyor…';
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
      if (!tracks.length) { notice('Bu listeden şarkı alınamadı. Spotify yalnızca senin oluşturduğun listelerin şarkılarını veriyor; başkasının listesiyse önce kendi listene kopyala.', 'error'); return; }
      openJob('sp-' + id, meta.name || 'Spotify listesi', tracks);
    } catch (e) {
      notice(spotifyErrorText(e), 'error');
    } finally {
      btn.disabled = false; btn.textContent = 'Şarkıları getir';
    }
  }

  // ---------- Elle / CSV ----------
  async function loadManual() {
    let tracks = [];
    const f = $('csvFile').files[0];
    if (f) tracks = Core.parseCSV(await f.text());
    if (!tracks.length) tracks = Core.parseTextList($('manualText').value);
    if (!tracks.length) { notice(f ? 'CSV dosyasında şarkı sütunu bulunamadı ("Track Name" gibi).' : 'Önce şarkıları yaz ya da bir CSV seç.', 'error'); return; }
    const name = $('manualName').value.trim() || (f ? f.name.replace(/\.csv$/i, '') : 'Benim listem');
    const key = 'tx-' + Core.hashString(name + '|' + tracks.map((t) => t.artists.join(',') + '-' + t.title).join('|'));
    notice('');
    openJob(key, name, tracks);
  }

  // ---------- Aktarım işi ----------
  function saveJob() { if (job) { LS.set('job:' + job.key, job); LS.set('currentJob', job.key); } }

  function openJob(key, name, tracks) {
    const old = LS.get('job:' + key);
    const sameList = old && old.tracks.length === tracks.length && old.tracks.every((t, i) => t.title === tracks[i].title);
    if (sameList) {
      job = old;
      const left = job.tracks.filter((t) => t.status === 'pending').length;
      notice('Bu listeye daha önce başlamıştın. Kaldığın yerden devam edecek (' + left + ' şarkı kaldı).', 'ok');
    } else {
      job = {
        key, name, ytName: name, privacy: 'private', ytPlaylistId: null,
        tracks: tracks.map((t) => ({ ...t, status: 'pending' })),
      };
    }
    saveJob();
    showJob();
    $('jobCard').scrollIntoView({ behavior: 'smooth' });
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
    if (!job) { $('jobCard').classList.add('hidden'); return; }
    $('jobCard').classList.remove('hidden');
    $('jobName').textContent = job.name;
    $('ytName').value = job.ytName;
    $('ytPrivacy').value = job.privacy;
    $('ytName').disabled = $('ytPrivacy').disabled = !!job.ytPlaylistId;
    render();
  }

  function render() {
    if (!job) return;
    const total = job.tracks.length;
    const added = job.tracks.filter((t) => t.status === 'added').length;
    const bad = job.tracks.filter((t) => t.status === 'notfound' || t.status === 'error').length;
    const pending = total - added - bad;
    $('jobCount').textContent = total + ' şarkı';
    $('bar').style.width = (total ? ((total - pending) / total) * 100 : 0) + '%';
    $('progressText').textContent = 'Eklenen: ' + added + ' · Bulunamayan: ' + bad + ' · Bekleyen: ' + pending;
    const used = searchCount();
    const days = Math.ceil(pending / SEARCH_DAILY_CAP);
    $('quotaInfo').textContent = 'YouTube günde yaklaşık ' + SEARCH_DAILY_CAP + ' şarkı aramaya izin veriyor. Bugün bu tarayıcıdan yapılan arama: '
      + used + '/' + SEARCH_DAILY_CAP + '.' + (pending > SEARCH_DAILY_CAP ? ' Bu liste yaklaşık ' + days + ' günde biter; her gün kaldığın yerden devam edebilirsin.' : '');
    $('ytLink').innerHTML = job.ytPlaylistId
      ? '<a target="_blank" rel="noopener" href="https://www.youtube.com/playlist?list=' + esc(job.ytPlaylistId) + '">YouTube\'daki listeyi aç ↗</a>'
      : '';
    $('startBtn').textContent = job.ytPlaylistId && pending ? 'Kaldığın yerden devam et' : 'Aktarmayı başlat';
    $('startBtn').disabled = running || pending === 0;
    $('stopBtn').classList.toggle('hidden', !running);

    const list = $('trackList');
    list.innerHTML = job.tracks.map((t, i) => {
      if (filterBad && !(t.status === 'notfound' || t.status === 'error')) return '';
      let status = '';
      if (t.status === 'added') {
        status = '<div class="s added">✓ Eklendi: <a target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=' + esc(t.videoId) + '">' + esc(t.videoTitle || t.videoId) + '</a></div>';
      } else if (t.status === 'notfound' || t.status === 'error') {
        const why = t.status === 'error' ? '✗ Hata: ' + esc(t.error || '') : '✗ Emin olunacak bir video bulunamadı';
        const cand = t.candidate
          ? '<div class="s">En yakın sonuç: <a target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=' + esc(t.candidate.id) + '">' + esc(t.candidate.title) + '</a> <button data-act="cand" data-i="' + i + '">Bunu ekle</button></div>'
          : '';
        status = '<div class="s ' + t.status + '">' + why + '</div>' + cand
          + '<div class="fix"><input placeholder="YouTube linki yapıştır" data-in="' + i + '"><button data-act="link" data-i="' + i + '">Ekle</button></div>';
      } else {
        status = '<div class="s">Bekliyor</div>';
      }
      return '<li value="' + (i + 1) + '"><div class="t">' + esc(t.title) + '</div><div class="a">' + esc(t.artists.join(', ')) + '</div>' + status + '</li>';
    }).join('');
  }

  // ---------- Google / YouTube ----------
  let tokenClient = null;
  let gToken = null;
  let gExpires = 0;

  function googleLogin() {
    const cid = settings().googleClientId;
    if (!cid) { $('settings').open = true; notice('Önce Ayarlar bölümüne Google Client ID yaz ve Kaydet\'e bas.', 'error'); return; }
    if (!(window.google && google.accounts && google.accounts.oauth2)) { notice('Google giriş aracı yüklenemedi. İnternetini kontrol edip sayfayı yenile; reklam engelleyici varsa bu site için kapat.', 'error'); return; }
    if (!tokenClient) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cid,
        scope: YT_SCOPE,
        callback: (resp) => {
          if (resp.error) { notice('Google girişi başarısız: ' + resp.error, 'error'); return; }
          if (!google.accounts.oauth2.hasGrantedAllScopes(resp, YT_SCOPE)) { notice('YouTube hesabını yönetme iznini işaretlemeden liste oluşturulamaz. Tekrar giriş yapıp izni ver.', 'error'); return; }
          gToken = resp.access_token;
          gExpires = Date.now() + ((Number(resp.expires_in) || 3600) - 60) * 1000;
          $('googleOut').classList.add('hidden');
          $('googleIn').classList.remove('hidden');
          notice('YouTube\'a bağlandın.', 'ok');
        },
        error_callback: (err) => notice('Google girişi kapandı: ' + (err && err.type ? err.type : 'bilinmeyen hata'), 'error'),
      });
    }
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
    saveJob();
    showJob();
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
      // Arama sınırı dolunca YouTube 403 döner; o gün için durmak gerekir.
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
      notice('Bugünlük YouTube sınırı doldu. Kaldığın yer bu tarayıcıda kayıtlı. Sınır her gün Türkiye saatiyle 11:00\'de (yaz saatinde 10:00\'da) sıfırlanır; '
        + 'o saatten sonra bu sayfayı aç, Google ile giriş yap ve "Kaldığın yerden devam et"e bas.', 'error');
    } else if (e.kind === 'auth') {
      gToken = null;
      $('googleOut').classList.remove('hidden');
      $('googleIn').classList.add('hidden');
      notice('Google oturumunun süresi doldu. "Google ile giriş yap"a tekrar bas, sonra devam et.', 'error');
    } else if (e.reason === 'youtubeSignupRequired') {
      notice('Bu Google hesabının bir YouTube kanalı yok. YouTube\'u açıp kanal oluştur, sonra tekrar dene.', 'error');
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
      for (const t of job.tracks) {
        if (stopRequested) break;
        if (t.status !== 'pending') continue;
        try {
          await processTrack(t);
        } catch (e) {
          if (e.kind === 'quota' || e.kind === 'auth') throw e;
          if (e.reason === 'playlistNotFound') { job.ytPlaylistId = null; saveJob(); throw ytError('other', 'YouTube\'daki liste bulunamadı (silinmiş olabilir). Tekrar başlatınca yeni liste açılır.'); }
          t.status = 'error'; t.error = e.message;
        }
        saveJob();
        render();
      }
      const left = job.tracks.filter((t) => t.status === 'pending').length;
      if (!left) notice('Bitti! Bulunamayan şarkılar varsa aşağıda YouTube linkini yapıştırıp elle ekleyebilirsin.', 'ok');
      else if (stopRequested) notice('Durduruldu. İstediğin zaman devam edebilirsin.', 'ok');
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

  function onListClick(ev) {
    const b = ev.target.closest('button[data-act]');
    if (!b || !job) return;
    if (!gToken) { notice('Önce Google (YouTube) ile giriş yap.', 'error'); return; }
    const i = Number(b.dataset.i);
    const t = job.tracks[i];
    if (b.dataset.act === 'cand' && t.candidate) {
      manualAdd(i, { id: t.candidate.id, title: t.candidate.title });
    } else if (b.dataset.act === 'link') {
      const inp = document.querySelector('input[data-in="' + i + '"]');
      const id = Core.parseYouTubeVideoId(inp && inp.value);
      if (!id) { notice('Geçerli bir YouTube video linki yapıştır.', 'error'); return; }
      manualAdd(i, { id, title: id });
    }
  }

  // ---------- Başlangıç ----------
  async function init() {
    initSettings();
    $('spotifyLogin').onclick = spotifyLogin;
    $('spotifyLogout').onclick = (e) => { e.preventDefault(); LS.del('sp_token'); showSpotify(false); };
    $('loadPlaylist').onclick = loadSpotifyPlaylist;
    $('loadManual').onclick = loadManual;
    $('googleLogin').onclick = googleLogin;
    $('startBtn').onclick = runTransfer;
    $('stopBtn').onclick = () => { stopRequested = true; $('stopBtn').disabled = true; setTimeout(() => { $('stopBtn').disabled = false; }, 1500); };
    $('trackList').onclick = onListClick;
    $('filterAll').onclick = () => { filterBad = false; $('filterAll').classList.add('on'); $('filterBad').classList.remove('on'); render(); };
    $('filterBad').onclick = () => { filterBad = true; $('filterBad').classList.add('on'); $('filterAll').classList.remove('on'); render(); };
    $('resetJob').onclick = () => {
      if (!job || running) return;
      if (!confirm('Bu aktarımın kaydı silinsin mi? YouTube\'daki liste silinmez.')) return;
      LS.del('job:' + job.key); LS.del('currentJob'); job = null; showJob();
    };
    $('ytName').onchange = () => { if (job && !job.ytPlaylistId) { job.ytName = $('ytName').value; saveJob(); } };
    $('ytPrivacy').onchange = () => { if (job && !job.ytPlaylistId) { job.privacy = $('ytPrivacy').value; saveJob(); } };

    await handleSpotifyRedirect();
    if (LS.get('sp_token')) { showSpotify(true); loadMyPlaylists(); }

    const cur = LS.get('currentJob');
    if (cur) { job = LS.get('job:' + cur); showJob(); }
  }

  init();
})();
