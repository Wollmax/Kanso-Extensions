"use strict";

const GENIUS_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9"
};

function normalizeText(raw) {
    if (typeof raw !== "string") return "";
    return raw
        .toLowerCase()
        .replace(/[\(\[]\s*(?:(?:19|20)\d{2}\s+)?(?:feat\.?|ft\.?|featuring|with|prod\.?|remaster(?:ed)?|deluxe|explicit|clean|official\s+[^\)\]]*)[^\)\]]*[\)\]]/gi, " ")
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
    return overlap >= Math.min(setA.length, setB.length);
}

function artistMatches(expected, candidate) {
    if (!expected) return true;
    if (tokensMatch(expected, candidate)) return true;
    const parts = normalizeText(expected).split(/\s+(?:and|with|x|feat|ft)\s+/);
    for (let i = 0; i < parts.length; i++) {
        if (parts[i] && tokensMatch(parts[i], candidate)) return true;
    }
    return false;
}

function decodeHtmlEntities(text) {
    if (!text) return "";
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/gi, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, function (_, dec) {
            const code = parseInt(dec, 10);
            return isFinite(code) && code > 0 ? String.fromCharCode(code) : "";
        })
        .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
            const code = parseInt(hex, 16);
            return isFinite(code) && code > 0 ? String.fromCharCode(code) : "";
        });
}

function extractLyricsContainers(html) {
    if (typeof html !== "string" || !html) return [];
    const blocks = [];
    const openRegex = /<div\b[^>]*data-lyrics-container\s*=\s*["']true["'][^>]*>/gi;
    let match;

    while ((match = openRegex.exec(html)) !== null) {
        const contentStart = match.index + match[0].length;
        const tagRegex = /<\/?div\b[^>]*>/gi;
        tagRegex.lastIndex = contentStart;
        let depth = 1;
        let endIndex = -1;
        let tagMatch;

        while ((tagMatch = tagRegex.exec(html)) !== null) {
            if (tagMatch[0].charAt(1) === "/") {
                depth--;
                if (depth === 0) {
                    endIndex = tagMatch.index;
                    break;
                }
            } else {
                depth++;
            }
        }

        if (endIndex > contentStart) {
            blocks.push(html.slice(contentStart, endIndex));
            openRegex.lastIndex = endIndex + 6;
        }
    }
    return blocks;
}

function htmlBlockToPlainText(blockHtml) {
    let text = blockHtml
        .replace(/<div\b[^>]*data-exclude-from-selection\s*=\s*["']true["'][^>]*>[\s\S]*?<\/div>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|h\d)>/gi, "\n")
        .replace(/<[^>]+>/g, "");
    text = decodeHtmlEntities(text);
    const lines = text.split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].replace(/\s+/g, " ").trim();
        out.push(line);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function pickBestGeniusSong(sections, title, artist) {
    if (!Array.isArray(sections)) return null;
    for (let i = 0; i < sections.length; i++) {
        const sec = sections[i];
        if (!sec || !Array.isArray(sec.hits)) continue;
        if (sec.type && sec.type !== "song" && sec.type !== "top_hit") continue;
        for (let j = 0; j < sec.hits.length; j++) {
            const hit = sec.hits[j];
            if (!hit || (hit.type && hit.type !== "song")) continue;
            const res = hit.result;
            if (!res || typeof res.title !== "string") continue;
            const candArtist = res.primary_artist && typeof res.primary_artist.name === "string"
                ? res.primary_artist.name
                : (typeof res.artist_names === "string" ? res.artist_names : "");
            if (!tokensMatch(title, res.title)) continue;
            if (artist && !artistMatches(artist, candArtist)) continue;

            const path = typeof res.path === "string" ? res.path.trim() : "";
            const url = typeof res.url === "string" ? res.url.trim() : "";
            if (url && url.indexOf("https://genius.com/") === 0) return url;
            if (path && path.charAt(0) === "/") return "https://genius.com" + path;
        }
    }
    return null;
}

const Plugin = {
    async getLyrics(request) {
        try {
            if (!request || typeof request !== "object") return null;
            const title = typeof request.title === "string" ? request.title.trim() : "";
            const artist = typeof request.artist === "string" ? request.artist.trim() : "";
            if (!title) return null;

            const q = artist ? (artist + " " + title) : title;
            const searchRes = await host.httpFetch({
                url: "https://genius.com/api/search/multi?q=" + encodeURIComponent(q),
                method: "GET",
                headers: Object.assign({}, GENIUS_HEADERS, {
                    "Accept": "application/json"
                })
            });
            if (!searchRes || !searchRes.ok || !searchRes.body) return null;

            const searchJson = JSON.parse(searchRes.body);
            const sections = searchJson && searchJson.response && searchJson.response.sections;
            const songUrl = pickBestGeniusSong(sections, title, artist);
            if (!songUrl) return null;

            const pageRes = await host.httpFetch({
                url: songUrl,
                method: "GET",
                headers: Object.assign({}, GENIUS_HEADERS, {
                    "Accept": "text/html,application/xhtml+xml"
                })
            });
            if (!pageRes || !pageRes.ok || !pageRes.body) return null;

            const html = pageRes.body;
            if (html.indexOf("cf-browser-verification") >= 0 || html.indexOf("Just a moment...") >= 0) {
                return null;
            }

            const containers = extractLyricsContainers(html);
            if (containers.length === 0) return null;

            const parts = [];
            for (let i = 0; i < containers.length; i++) {
                const plain = htmlBlockToPlainText(containers[i]);
                if (plain) parts.push(plain);
            }
            const combined = parts.join("\n\n").trim();
            if (!combined) return null;

            return {
                plainLyrics: combined,
                source: "genius"
            };
        } catch (err) {
            return null;
        }
    }
};
