"use strict";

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

function normalizeText(raw) {
    if (typeof raw !== "string") return "";
    return raw
        .toLowerCase()
        .replace(/[\(\[]\s*(?:(?:19|20)\d{2}\s+)?(?:feat\.?|ft\.?|featuring|with|prod\.?|remaster(?:ed)?|deluxe|explicit|clean|official\s+[^\)\]]*)[^\)\]]*[\)\]]/gi, " ")
        .replace(/[^\w\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function isReasonableMetadataMatch(meta, reqTitle, reqArtist, reqDurationMs) {
    if (!meta || typeof meta !== "object") return true;
    const candDurationMs = typeof meta.durationMs === "number"
        ? meta.durationMs
        : (typeof meta.duration === "number"
            ? (meta.duration > 1000 ? meta.duration : meta.duration * 1000)
            : 0);
    if (reqDurationMs > 0 && candDurationMs > 0 && Math.abs(reqDurationMs - candDurationMs) > 6000) {
        return false;
    }
    if (typeof meta.title === "string" && meta.title.trim()) {
        const a = normalizeText(reqTitle);
        const b = normalizeText(meta.title);
        if (a && b && a !== b && b.indexOf(a) < 0 && a.indexOf(b) < 0) {
            return false;
        }
    }
    if (reqArtist && typeof meta.artist === "string" && meta.artist.trim()) {
        const a = normalizeText(reqArtist);
        const b = normalizeText(meta.artist);
        if (a && b && a !== b && b.indexOf(a) < 0 && a.indexOf(b) < 0) {
            return false;
        }
    }
    return true;
}

const Plugin = {
    async getLyrics(request) {
        try {
            if (!request || typeof request !== "object") return null;
            const title = typeof request.title === "string" ? request.title.trim() : "";
            const artist = typeof request.artist === "string" ? request.artist.trim() : "";
            const album = typeof request.album === "string"
                ? request.album.trim()
                : (typeof request.albumTitle === "string" ? request.albumTitle.trim() : "");
            const durationMs = typeof request.durationMs === "number" ? request.durationMs : 0;
            const isrc = typeof request.isrc === "string" ? request.isrc.trim() : "";
            if (!title || !artist) return null;

            const qs = buildQuery({
                title: title,
                artist: artist,
                album: album || null,
                duration: durationMs > 0 ? Math.round(durationMs / 1000) : null,
                isrc: isrc || null
            });

            const res = await host.httpFetch({
                url: "https://lyricsplus.binimum.org/v2/lyrics/get?" + qs,
                method: "GET",
                headers: {
                    "Accept": "application/json",
                    "User-Agent": "Kanso/2.0 (LyricsPlusClient)"
                }
            });
            if (!res || !res.ok || !res.body) return null;

            const data = JSON.parse(res.body);
            if (!data || typeof data !== "object") return null;

            if (!isReasonableMetadataMatch(data.metadata || data, title, artist, durationMs)) {
                return null;
            }

            const language = typeof data.language === "string" && data.language.trim()
                ? data.language.trim()
                : (data.metadata && typeof data.metadata.language === "string" ? data.metadata.language.trim() : null);

            if (typeof data.lyrics === "string") {
                const text = data.lyrics.trim();
                return text ? { plainLyrics: text, source: "lyricsplus", language: language } : null;
            }

            const items = Array.isArray(data.lyrics) ? data.lyrics : [];
            if (items.length === 0) return null;

            const enhancedLines = [];
            const syncedLines = [];
            const plainLines = [];
            let prevLineMs = 0;

            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (!item || typeof item !== "object") continue;

                const syllables = Array.isArray(item.syllabus)
                    ? item.syllabus
                    : (Array.isArray(item.words) ? item.words : null);
                const rawText = typeof item.text === "string" ? item.text : "";

                if (typeof item.time === "number" && isFinite(item.time) && item.time >= 0) {
                    let lineMs = Math.round(item.time);
                    if (lineMs < prevLineMs) lineMs = prevLineMs;
                    prevLineMs = lineMs;

                    if (syllables && syllables.length > 0) {
                        let enhBody = "";
                        let lineText = "";
                        let prevWordMs = lineMs;
                        let count = 0;
                        for (let j = 0; j < syllables.length; j++) {
                            const syl = syllables[j];
                            if (!syl || typeof syl.text !== "string" || syl.text.length === 0) continue;
                            let wMs = typeof syl.time === "number" && isFinite(syl.time)
                                ? Math.round(syl.time)
                                : prevWordMs;
                            if (wMs < prevWordMs) wMs = prevWordMs;
                            prevWordMs = wMs;
                            enhBody += "<" + formatLrcTime(wMs) + ">" + syl.text;
                            lineText += syl.text;
                            count++;
                        }
                        const cleanLine = (lineText || rawText).trim();
                        if (count > 0 && cleanLine) {
                            const tag = "[" + formatLrcTime(lineMs) + "]";
                            enhancedLines.push(tag + enhBody);
                            syncedLines.push(tag + cleanLine);
                            plainLines.push(cleanLine);
                            continue;
                        }
                    }

                    const clean = rawText.trim();
                    if (clean) {
                        syncedLines.push("[" + formatLrcTime(lineMs) + "]" + clean);
                        plainLines.push(clean);
                    }
                } else {
                    const clean = rawText.trim();
                    if (clean) plainLines.push(clean);
                }
            }

            if (enhancedLines.length < 2 && syncedLines.length < 2 && plainLines.length === 0) {
                return null;
            }
            return {
                enhancedLyrics: enhancedLines.length >= 2 ? enhancedLines.join("\n") : null,
                syncedLyrics: syncedLines.length >= 2 ? syncedLines.join("\n") : null,
                plainLyrics: plainLines.length > 0 ? plainLines.join("\n") : null,
                source: "lyricsplus",
                language: language
            };
        } catch (err) {
            return null;
        }
    }
};
