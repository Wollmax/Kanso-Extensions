"use strict";

const MXM_BASE = "https://apic-desktop.musixmatch.com/ws/1.1";
const MXM_APP_ID = "web-desktop-app-v1.0";
const KV_TOKEN_KEY = "mxm_token_cache";
const KV_BACKOFF_KEY = "mxm_backoff_until";
const TOKEN_TTL_MS = 10 * 60 * 1000;
const BACKOFF_MS = 120 * 1000;

const MXM_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "application/json",
    "Cookie": "AWSELBCORS=0; AWSELB=0"
};

function buildQuery(params) {
    const parts = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const val = params[key];
        if (val !== null && val !== undefined && String(val).trim() !== "") {
            parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(val).trim()));
        }
    }
    return parts.join("&");
}

function formatLrcTime(ms) {
    const safe = Math.max(0, Math.round(ms));
    const totalCentis = Math.floor(safe / 10);
    const centis = totalCentis % 100;
    const totalSeconds = Math.floor(totalCentis / 100);
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60);
    return (minutes < 10 ? "0" : "") + minutes + ":" +
        (seconds < 10 ? "0" : "") + seconds + "." +
        (centis < 10 ? "0" : "") + centis;
}

function normalizeText(raw) {
    if (typeof raw !== "string") return "";
    return raw
        .toLowerCase()
        .replace(/[\(\[]\s*(?:(?:19|20)\d{2}\s+)?(?:feat\.?|ft\.?|featuring|with|prod\.?|remaster(?:ed)?|deluxe|explicit|clean|official\s+[^\)\]]*)[^\)\]]*[\)\]]/gi, " ")
        .replace(/[^\w\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function textMatches(expected, candidate) {
    const a = normalizeText(expected);
    const b = normalizeText(candidate);
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length >= 3 && (b.indexOf(a + " ") === 0 || b.indexOf(" " + a) >= 0)) return true;
    if (b.length >= 3 && (a.indexOf(b + " ") === 0 || a.indexOf(" " + b) >= 0)) return true;
    const setA = a.split(" ");
    const setB = b.split(" ");
    let overlap = 0;
    for (let i = 0; i < setA.length; i++) {
        if (setB.indexOf(setA[i]) >= 0) overlap++;
    }
    return overlap >= Math.min(setA.length, setB.length);
}

function isInBackoff() {
    const raw = host.kvGet(KV_BACKOFF_KEY);
    if (!raw) return false;
    const until = parseInt(raw, 10);
    return isFinite(until) && Date.now() < until;
}

function setBackoff(durationMs) {
    host.kvSet(KV_BACKOFF_KEY, String(Date.now() + durationMs));
}

function getCachedToken() {
    const raw = host.kvGet(KV_TOKEN_KEY);
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.token === "string" && parsed.token && typeof parsed.expiresAtMs === "number") {
            if (Date.now() < parsed.expiresAtMs) {
                return parsed.token;
            }
        }
    } catch (e) {
        // Ignore corrupt cache
    }
    return null;
}

function clearCachedToken() {
    host.kvSet(KV_TOKEN_KEY, null);
}

async function fetchAnonymousToken() {
    const url = MXM_BASE + "/token.get?" + buildQuery({
        app_id: MXM_APP_ID,
        format: "json"
    });
    const res = await host.httpFetch({
        url: url,
        method: "GET",
        headers: MXM_HEADERS
    });
    if (!res) return null;
    if (res.status === 401 || res.status === 403 || res.status === 429) {
        setBackoff(BACKOFF_MS);
        return null;
    }
    if (!res.ok || !res.body) return null;

    const json = JSON.parse(res.body);
    const header = json && json.message && json.message.header;
    const code = header && header.status_code;
    if (code === 401 || code === 402 || code === 429) {
        setBackoff(BACKOFF_MS);
        return null;
    }
    const token = json && json.message && json.message.body && json.message.body.user_token;
    if (typeof token !== "string" || !token.trim() || token === "UpgradeOnlyUpgradeOnlyUpgradeOnlyUpgradeOnly") {
        return null;
    }
    host.kvSet(KV_TOKEN_KEY, JSON.stringify({
        token: token.trim(),
        expiresAtMs: Date.now() + TOKEN_TTL_MS
    }));
    return token.trim();
}

function parseRichSyncToEnhancedLrc(richSyncRaw) {
    if (typeof richSyncRaw !== "string" || !richSyncRaw.trim()) return null;
    let items;
    try {
        items = JSON.parse(richSyncRaw);
    } catch (e) {
        return null;
    }
    if (!Array.isArray(items) || items.length === 0) return null;

    const enhancedLines = [];
    let prevLineMs = 0;

    for (let i = 0; i < items.length; i++) {
        const line = items[i];
        if (!line || typeof line.ts !== "number" || !isFinite(line.ts)) continue;
        let lineMs = Math.max(0, Math.round(line.ts * 1000));
        if (lineMs < prevLineMs) lineMs = prevLineMs;
        prevLineMs = lineMs;

        const segments = Array.isArray(line.l) ? line.l : [];
        if (segments.length === 0) continue;

        let enhBody = "";
        let prevWordMs = lineMs;
        let nonEmptyTokens = 0;
        let hasText = false;

        for (let j = 0; j < segments.length; j++) {
            const seg = segments[j];
            if (!seg || typeof seg.c !== "string" || seg.c.length === 0) continue;
            if (seg.c.trim().length === 0) {
                enhBody += seg.c;
                continue;
            }
            const offsetSec = (typeof seg.o === "number" && isFinite(seg.o) && seg.o >= 0) ? seg.o : 0;
            let wordMs = Math.round((line.ts + offsetSec) * 1000);
            if (wordMs < prevWordMs) wordMs = prevWordMs;
            prevWordMs = wordMs;
            enhBody += "<" + formatLrcTime(wordMs) + ">" + seg.c;
            nonEmptyTokens++;
            hasText = true;
        }

        if (hasText && nonEmptyTokens > 0) {
            enhancedLines.push("[" + formatLrcTime(lineMs) + "]" + enhBody);
        }
    }

    return enhancedLines.length >= 2 ? enhancedLines.join("\n") : null;
}

function cleanPlainLyrics(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = raw
        .replace(/\*{4,}\s*This Lyrics is NOT for Commercial use\s*\*{4,}[\s\S]*$/i, "")
        .trim();
    return cleaned || null;
}

async function callMacroSubtitles(token, title, artist, album, durationMs) {
    const qs = buildQuery({
        format: "json",
        namespace: "lyrics_richsynched",
        subtitle_format: "lrc",
        app_id: MXM_APP_ID,
        usertoken: token,
        q_track: title,
        q_artist: artist,
        q_album: album || null,
        q_duration: durationMs > 0 ? Math.round(durationMs / 1000) : null
    });
    return await host.httpFetch({
        url: MXM_BASE + "/macro.subtitles.get?" + qs,
        method: "GET",
        headers: MXM_HEADERS
    });
}

const Plugin = {
    async getLyrics(request) {
        try {
            if (!request || typeof request !== "object") return null;
            if (isInBackoff()) return null;

            const title = typeof request.title === "string" ? request.title.trim() : "";
            const artist = typeof request.artist === "string" ? request.artist.trim() : "";
            const album = typeof request.album === "string"
                ? request.album.trim()
                : (typeof request.albumTitle === "string" ? request.albumTitle.trim() : "");
            const durationMs = typeof request.durationMs === "number" ? request.durationMs : 0;
            if (!title || !artist) return null;

            let token = getCachedToken();
            let usedCachedToken = !!token;
            if (!token) {
                token = await fetchAnonymousToken();
            }
            if (!token) return null;

            let res = await callMacroSubtitles(token, title, artist, album, durationMs);
            if (!res) return null;

            if ((res.status === 401 || res.status === 403) && usedCachedToken) {
                clearCachedToken();
                token = await fetchAnonymousToken();
                if (!token) return null;
                res = await callMacroSubtitles(token, title, artist, album, durationMs);
                if (!res) return null;
            }

            if (res.status === 401 || res.status === 403 || res.status === 429) {
                clearCachedToken();
                setBackoff(BACKOFF_MS);
                return null;
            }
            if (!res.ok || !res.body) return null;

            const payload = JSON.parse(res.body);
            const msgHeader = payload && payload.message && payload.message.header;
            const statusCode = msgHeader && msgHeader.status_code;
            if (statusCode === 401 || statusCode === 402 || statusCode === 429) {
                clearCachedToken();
                setBackoff(BACKOFF_MS);
                return null;
            }
            if (statusCode !== 200) return null;

            const calls = payload.message && payload.message.body && payload.message.body.macro_calls;
            if (!calls || typeof calls !== "object") return null;

            const trackCall = calls["matcher.track.get"];
            const track = trackCall && trackCall.message && trackCall.message.body && trackCall.message.body.track;
            if (track) {
                if (typeof track.track_name === "string" && !textMatches(title, track.track_name)) {
                    return null;
                }
                if (typeof track.artist_name === "string" && !textMatches(artist, track.artist_name)) {
                    return null;
                }
                const candLenMs = typeof track.track_length === "number" && track.track_length > 0
                    ? track.track_length * 1000
                    : 0;
                if (durationMs > 0 && candLenMs > 0 && Math.abs(durationMs - candLenMs) > 6000) {
                    return null;
                }
            }

            const richCall = calls["track.richsync.get"];
            const richBody = richCall && richCall.message && richCall.message.body &&
                richCall.message.body.richsync && richCall.message.body.richsync.richsync_body;
            const enhancedLyrics = parseRichSyncToEnhancedLrc(richBody);

            const subCall = calls["track.subtitles.get"];
            const subList = subCall && subCall.message && subCall.message.body && subCall.message.body.subtitle_list;
            let syncedLyrics = null;
            let language = null;
            if (Array.isArray(subList) && subList.length > 0 && subList[0] && subList[0].subtitle) {
                const subObj = subList[0].subtitle;
                if (typeof subObj.subtitle_body === "string" && subObj.subtitle_body.trim()) {
                    syncedLyrics = subObj.subtitle_body.trim();
                }
                if (typeof subObj.subtitle_language === "string" && subObj.subtitle_language.trim()) {
                    language = subObj.subtitle_language.trim();
                }
            }

            const lyrCall = calls["track.lyrics.get"];
            const lyrObj = lyrCall && lyrCall.message && lyrCall.message.body && lyrCall.message.body.lyrics;
            const plainLyrics = lyrObj ? cleanPlainLyrics(lyrObj.lyrics_body) : null;
            if (!language && lyrObj && typeof lyrObj.lyrics_language === "string" && lyrObj.lyrics_language.trim()) {
                language = lyrObj.lyrics_language.trim();
            }

            if (!enhancedLyrics && !syncedLyrics && !plainLyrics) return null;
            return {
                enhancedLyrics: enhancedLyrics || null,
                syncedLyrics: syncedLyrics || null,
                plainLyrics: plainLyrics || null,
                source: "musixmatch",
                language: language || null
            };
        } catch (err) {
            return null;
        }
    }
};
