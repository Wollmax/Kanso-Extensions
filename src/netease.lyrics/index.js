"use strict";

const NETEASE_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Referer": "https://music.163.com/",
    "Origin": "https://music.163.com",
    "Cookie": "os=pc; appver=2.9.7"
};

function normalizeText(raw) {
    if (typeof raw !== "string") return "";
    return raw
        .toLowerCase()
        .replace(/[\(\[]\s*(?:(?:19|20)\d{2}\s+)?(?:feat\.?|ft\.?|featuring|with|prod\.?|remaster(?:ed)?|deluxe|explicit|clean|live|acoustic|radio\s+edit|official\s+[^\)\]]*)[^\)\]]*[\)\]]/gi, " ")
        .replace(/[^\w\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function tokensMatch(expected, candidate) {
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
    const minLen = Math.min(setA.length, setB.length);
    return minLen >= 1 && overlap >= minLen;
}

function artistMatches(expectedArtist, candidateArtists) {
    const exp = normalizeText(expectedArtist);
    if (!exp) return true;
    const expParts = exp.split(/\s+(?:and|with|x|feat|ft)\s+/);
    for (let i = 0; i < candidateArtists.length; i++) {
        const cand = normalizeText(candidateArtists[i]);
        if (!cand) continue;
        if (cand === exp || tokensMatch(exp, cand)) return true;
        for (let j = 0; j < expParts.length; j++) {
            if (expParts[j] && tokensMatch(expParts[j], cand)) return true;
        }
    }
    return false;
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

function stripJsonHeaderLines(rawLrc) {
    if (typeof rawLrc !== "string") return "";
    const lines = rawLrc.split(/\r?\n/);
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (line.charAt(0) === "{" && line.charAt(line.length - 1) === "}") {
            continue;
        }
        kept.push(line);
    }
    return kept.join("\n").trim();
}

function convertYrcToEnhancedLrc(rawYrc) {
    if (typeof rawYrc !== "string" || !rawYrc.trim()) return { enhanced: null, plain: null };
    const lines = rawYrc.split(/\r?\n/);
    const enhancedLines = [];
    const plainLines = [];
    let prevLineMs = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.charAt(0) === "{") continue;
        const lineMatch = /^\[(\d+),(\d+)\](.*)$/.exec(line);
        if (!lineMatch) continue;

        let lineStartMs = parseInt(lineMatch[1], 10);
        if (!isFinite(lineStartMs) || lineStartMs < 0) continue;
        if (lineStartMs < prevLineMs) lineStartMs = prevLineMs;
        prevLineMs = lineStartMs;

        const body = lineMatch[3];
        const wordRegex = /\((\d+),(\d+),\d+\)([^\(]*)/g;
        let wordMatch;
        let enhancedBody = "";
        let plainText = "";
        let prevWordMs = lineStartMs;
        let wordCount = 0;

        while ((wordMatch = wordRegex.exec(body)) !== null) {
            let wordStartMs = parseInt(wordMatch[1], 10);
            const wordText = wordMatch[3];
            if (!wordText) continue;
            if (!isFinite(wordStartMs) || wordStartMs < prevWordMs) {
                wordStartMs = prevWordMs;
            }
            prevWordMs = wordStartMs;
            enhancedBody += "<" + formatLrcTime(wordStartMs) + ">" + wordText;
            plainText += wordText;
            wordCount++;
        }

        const cleanPlain = plainText.trim();
        if (wordCount > 0 && cleanPlain.length > 0) {
            enhancedLines.push("[" + formatLrcTime(lineStartMs) + "]" + enhancedBody);
            plainLines.push(cleanPlain);
        }
    }

    if (enhancedLines.length < 2) {
        return { enhanced: null, plain: plainLines.length > 0 ? plainLines.join("\n") : null };
    }
    return {
        enhanced: enhancedLines.join("\n"),
        plain: plainLines.join("\n")
    };
}

function extractPlainFromLrc(rawLrc) {
    if (typeof rawLrc !== "string" || !rawLrc.trim()) return null;
    const lines = rawLrc.split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const clean = lines[i]
            .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, "")
            .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "")
            .trim();
        if (clean && !/^\[[a-zA-Z]{1,16}\s*:[^\]]*\]$/.test(clean)) {
            out.push(clean);
        }
    }
    return out.length > 0 ? out.join("\n") : null;
}

function scoreSongCandidate(song, title, artist, durationMs) {
    if (!song || !song.id || typeof song.name !== "string") return -1;
    if (!tokensMatch(title, song.name)) return -1;

    const rawArtists = Array.isArray(song.ar) ? song.ar : (Array.isArray(song.artists) ? song.artists : []);
    const candArtistNames = [];
    for (let i = 0; i < rawArtists.length; i++) {
        if (rawArtists[i] && typeof rawArtists[i].name === "string") {
            candArtistNames.push(rawArtists[i].name);
        }
    }
    if (artist && !artistMatches(artist, candArtistNames)) return -1;

    const candDurationMs = typeof song.dt === "number" ? song.dt : (typeof song.duration === "number" ? song.duration : 0);
    let score = 100;
    if (normalizeText(title) === normalizeText(song.name)) score += 30;
    if (durationMs > 0 && candDurationMs > 0) {
        const diff = Math.abs(durationMs - candDurationMs);
        if (diff > 5500) return -1;
        score += Math.max(0, 40 - Math.round(diff / 150));
    }
    return score;
}

const Plugin = {
    async getLyrics(request) {
        try {
            if (!request || typeof request !== "object") return null;
            const title = typeof request.title === "string" ? request.title.trim() : "";
            const artist = typeof request.artist === "string" ? request.artist.trim() : "";
            const durationMs = typeof request.durationMs === "number" ? request.durationMs : 0;
            if (!title) return null;

            const searchTerm = artist ? (artist + " " + title) : title;
            const formBody = "s=" + encodeURIComponent(searchTerm) + "&type=1&limit=10&offset=0";
            const searchRes = await host.httpFetch({
                url: "https://music.163.com/api/cloudsearch/pc",
                method: "POST",
                headers: Object.assign({}, NETEASE_HEADERS, {
                    "Content-Type": "application/x-www-form-urlencoded"
                }),
                body: formBody
            });

            if (!searchRes || !searchRes.ok || !searchRes.body) return null;
            const searchJson = JSON.parse(searchRes.body);
            const songs = searchJson && searchJson.result && Array.isArray(searchJson.result.songs)
                ? searchJson.result.songs
                : [];
            if (songs.length === 0) return null;

            let bestSong = null;
            let bestScore = -1;
            for (let i = 0; i < songs.length; i++) {
                const score = scoreSongCandidate(songs[i], title, artist, durationMs);
                if (score > bestScore) {
                    bestScore = score;
                    bestSong = songs[i];
                }
            }
            if (!bestSong || bestScore < 0) return null;

            const lyricUrl = "https://music.163.com/api/song/lyric?id=" + encodeURIComponent(String(bestSong.id)) + "&lv=1&kv=1&tv=-1&yv=1";
            const lyricRes = await host.httpFetch({
                url: lyricUrl,
                method: "GET",
                headers: NETEASE_HEADERS
            });
            if (!lyricRes || !lyricRes.ok || !lyricRes.body) return null;
            const lyricJson = JSON.parse(lyricRes.body);
            if (!lyricJson || lyricJson.nolyric === true || lyricJson.uncollected === true) return null;

            const yrcRaw = lyricJson.yrc && typeof lyricJson.yrc.lyric === "string" ? lyricJson.yrc.lyric : "";
            const lrcRaw = lyricJson.lrc && typeof lyricJson.lrc.lyric === "string" ? lyricJson.lrc.lyric : "";

            const yrcParsed = convertYrcToEnhancedLrc(yrcRaw);
            const cleanedLrc = stripJsonHeaderLines(lrcRaw);
            const syncedLrc = cleanedLrc && /\[\d{1,3}:\d{2}[.:]\d{1,3}\]/.test(cleanedLrc) ? cleanedLrc : null;
            const plain = yrcParsed.plain || extractPlainFromLrc(cleanedLrc);

            if (!yrcParsed.enhanced && !syncedLrc && !plain) return null;
            return {
                enhancedLyrics: yrcParsed.enhanced || null,
                syncedLyrics: syncedLrc || null,
                plainLyrics: plain || null,
                source: "netease"
            };
        } catch (err) {
            return null;
        }
    }
};
