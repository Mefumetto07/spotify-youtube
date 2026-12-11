// Saf yardımcı fonksiyonlar: tarayıcıda da Node testlerinde de çalışır.
(function (root) {
  'use strict';

  function stripAccents(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ı/g, 'i');
  }

  function normalize(s) {
    return stripAccents(s)
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function words(s) {
    return normalize(s).split(' ').filter(Boolean);
  }

  // "Song - Remastered 2011", "Song (Remastered)", "Song - 2015 Remaster" gibi ekleri at.
  function cleanTitle(title) {
    return String(title || '')
      .replace(/\s*[-–]\s*(\d{4}\s*)?(remaster(ed)?|mono|stereo|single version|radio edit|album version)(\s*\d{4})?.*$/i, '')
      .replace(/\s*[\(\[][^\)\]]*(remaster|version|edit|mono|stereo)[^\)\]]*[\)\]]/gi, '')
      .trim();
  }

  function parseSpotifyPlaylistId(input) {
    const s = String(input || '').trim();
    let m = s.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?playlist\/([A-Za-z0-9]{10,})/i);
    if (m) return m[1];
    m = s.match(/^spotify:playlist:([A-Za-z0-9]{10,})$/i);
    if (m) return m[1];
    if (/^[A-Za-z0-9]{22}$/.test(s)) return s;
    return null;
  }

  function parseYouTubeVideoId(input) {
    const s = String(input || '').trim();
    let m = s.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/|music\.youtube\.com\/watch\?(?:.*&)?v=)([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    return null;
  }

  // Her satır "Sanatçı - Şarkı" (ya da yalnızca şarkı adı).
  function parseTextList(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\d+[\.\)]\s*/, '').trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+[-–—]\s+/);
        if (parts.length >= 2) {
          return {
            title: parts.slice(1).join(' - ').trim(),
            artists: parts[0].split(/\s*(?:,|&| feat\.? | ft\.? )\s*/i).filter(Boolean),
            durationMs: null,
          };
        }
        return { title: line, artists: [], durationMs: null };
      });
  }

  function parseCSVRows(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const s = String(text || '').replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQuotes) {
        if (c === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((f) => f !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
    return rows;
  }

  // Exportify gibi araçların CSV'si: "Track Name", "Artist Name(s)", "Duration (ms)" sütunları.
  function parseCSV(text) {
    const rows = parseCSVRows(text);
    if (rows.length < 2) return [];
    const head = rows[0].map((h) => normalize(h));
    const find = (...names) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
    const ti = find('track name', 'name', 'title', 'sarki', 'song');
    const ai = find('artist name', 'artist', 'artists', 'sanatci');
    const di = find('duration ms', 'track duration ms', 'duration');
    if (ti < 0) return [];
    return rows.slice(1)
      .filter((r) => (r[ti] || '').trim())
      .map((r) => ({
        title: r[ti].trim(),
        artists: ai >= 0 ? (r[ai] || '').split(/\s*[,;]\s*/).filter(Boolean) : [],
        durationMs: di >= 0 && /^\d+$/.test((r[di] || '').trim()) ? Number(r[di]) : null,
      }));
  }

  function buildQuery(track) {
    const artist = (track.artists && track.artists[0]) || '';
    const t = cleanTitle(track.title);
    return (artist ? artist + ' - ' : '') + t;
  }

  function parseISODuration(iso) {
    const m = String(iso || '').match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!m) return null;
    return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
  }

  const BAD_WORDS = ['cover', 'karaoke', 'live', 'canli', 'remix', 'slowed', 'reverb', 'sped up', 'speed up',
    '8d', 'nightcore', 'instrumental', 'reaction', 'tutorial', 'lesson', 'piano version', 'bass boosted', 'mashup'];

  // video: { title, channelTitle, durationSec }
  function scoreVideo(video, track) {
    const vt = normalize(video.title);
    const vc = normalize(video.channelTitle);
    const hay = vt + ' ' + vc;
    const original = normalize(track.title);
    let score = 0;

    const tw = words(cleanTitle(track.title));
    if (tw.length) {
      const hit = tw.filter((w) => (' ' + hay + ' ').includes(' ' + w + ' ')).length;
      score += 40 * (hit / tw.length);
    }

    const artists = (track.artists || []).map(normalize).filter(Boolean);
    if (artists.length) {
      if (artists.some((a) => hay.includes(a))) score += 25;
      if (artists.some((a) => vc === a || vc === a + ' topic' || vc.replace(/vevo$/, '').trim() === a.replace(/\s/g, ''))) score += 10;
    }

    if (/ - topic$/i.test(video.channelTitle || '') || /vevo$/i.test(video.channelTitle || '')) score += 15;
    if (/official (audio|video|music video)|lyrics?|sozleri/.test(vt)) score += 5;

    for (const w of BAD_WORDS) {
      if ((' ' + vt + ' ').includes(' ' + w + ' ') && !(' ' + original + ' ').includes(' ' + w + ' ')) {
        score -= 30;
        break;
      }
    }

    if (track.durationMs && video.durationSec) {
      const diff = Math.abs(track.durationMs / 1000 - video.durationSec);
      if (diff <= 5) score += 20;
      else if (diff <= 15) score += 10;
      else if (diff > 90) score -= 25;
    }
    return Math.round(score);
  }

  const MATCH_THRESHOLD = 45;

  function pickBest(videos, track) {
    let best = null;
    for (const v of videos) {
      const s = scoreVideo(v, track);
      if (!best || s > best.score) best = { video: v, score: s };
    }
    return best;
  }

  // YouTube kotası her gün Pasifik saatiyle gece yarısı sıfırlanır.
  function pacificDateKey(date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(date || new Date());
  }

  function hashString(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  const api = {
    normalize, cleanTitle, parseSpotifyPlaylistId, parseYouTubeVideoId, parseTextList, parseCSV,
    buildQuery, parseISODuration, scoreVideo, pickBest, pacificDateKey, hashString, MATCH_THRESHOLD,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof window !== 'undefined' ? window : globalThis);
