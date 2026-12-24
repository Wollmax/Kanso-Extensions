"use strict";

const LIBRIVOX_BASE = "https://librivox.org/api/feed";
const MAX_LIMIT = 100;
const API_MAX_LIMIT = 500;
const USER_AGENT = "Kanso/3.9 (LibriVox Plugin)";

const sectionUrlCache = Object.create(null);

function decodeHtmlEntities(text) {
    if (typeof text !== "string" || !text) return "";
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

function stripHtml(raw) {
    if (typeof raw !== "string" || !raw) return null;
    const text = decodeHtmlEntities(
        raw
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/p>/gi, "\n\n")
            .replace(/<[^>]+>/g, " ")
    )
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n[ \t]+/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
    return text || null;
}

function upgradeToHttps(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (/^https:\/\//i.test(trimmed)) return trimmed;
    if (/^http:\/\/(?:[a-z0-9-]+\.)?(?:archive\.org|librivox\.org)(?:\/|$)/i.test(trimmed)) {
        return "https://" + trimmed.slice(7);
    }
    return null;
}

function parseSecondsToMs(raw) {
    if (raw === null || raw === undefined) return 0;
    if (typeof raw === "number" && isFinite(raw) && raw > 0) {
        return Math.round(raw * 1000);
    }
    const text = String(raw).trim();
    if (!text) return 0;
    if (/^\d+(?:\.\d+)?$/.test(text)) {
        const secs = parseFloat(text);
        return isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : 0;
    }
    const parts = text.split(":").map(function (p) { return parseInt(p, 10); });
    if (parts.some(function (n) { return !isFinite(n) || n < 0; })) return 0;
    let totalSecs = 0;
    for (let i = 0; i < parts.length; i++) {
        totalSecs = totalSecs * 60 + parts[i];
    }
    return totalSecs * 1000;
}

function buildQueryString(params) {
    const pairs = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = params[k];
        if (v !== undefined && v !== null && String(v).trim() !== "") {
            pairs.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
        }
    }
    return pairs.join("&");
}

function formatAuthorName(authorObj) {
    if (!authorObj || typeof authorObj !== "object") return null;
    const first = typeof authorObj.first_name === "string" ? authorObj.first_name.trim() : "";
    const last = typeof authorObj.last_name === "string" ? authorObj.last_name.trim() : "";
    const joined = (first + " " + last).trim();
    return joined || null;
}

function formatAuthorsList(authors) {
    if (!Array.isArray(authors) || authors.length === 0) return null;
    const names = [];
    for (let i = 0; i < authors.length; i++) {
        const n = formatAuthorName(authors[i]);
        if (n && names.indexOf(n) < 0) names.push(n);
    }
    return names.length > 0 ? names.join(", ") : null;
}

function formatNarratorsFromSections(sections) {
    if (!Array.isArray(sections) || sections.length === 0) return null;
    const names = [];
    for (let i = 0; i < sections.length; i++) {
        const readers = sections[i] && Array.isArray(sections[i].readers) ? sections[i].readers : [];
        for (let j = 0; j < readers.length; j++) {
            const dn = readers[j] && typeof readers[j].display_name === "string" ? readers[j].display_name.trim() : "";
            if (dn && names.indexOf(dn) < 0) names.push(dn);
        }
        if (names.length >= 3) break;
    }
    return names.length > 0 ? names.join(", ") : null;
}

function extractCoverUri(book) {
    if (!book || typeof book !== "object") return null;
    return (
        upgradeToHttps(book.coverart_jpg) ||
        upgradeToHttps(book.coverart_thumbnail) ||
        upgradeToHttps(book.cover_url) ||
        null
    );
}

function parseReleaseYear(book) {
    if (!book || typeof book !== "object") return null;
    const raw = book.copyright_year;
    if (raw === null || raw === undefined) return null;
    const num = parseInt(String(raw).trim(), 10);
    return isFinite(num) && num >= 1000 && num <= 2100 ? num : null;
}

function mapBookSummary(book) {
    if (!book || book.id === undefined || book.id === null || !book.title) return null;
    const rawTitle = decodeHtmlEntities(String(book.title)).trim();
    if (!rawTitle) return null;
    return {
        externalId: String(book.id),
        title: rawTitle,
        author: formatAuthorsList(book.authors),
        narrator: formatNarratorsFromSections(book.sections),
        durationMs: parseSecondsToMs(book.totaltimesecs),
        coverUri: extractCoverUri(book),
        languageCode: typeof book.language === "string" && book.language.trim() ? book.language.trim() : null,
        releaseYear: parseReleaseYear(book),
        kind: "AUDIOBOOK"
    };
}

function cacheSections(bookId, sections) {
    if (!Array.isArray(sections)) return;
    for (let i = 0; i < sections.length; i++) {
        const sec = sections[i];
        if (!sec || sec.id === undefined || sec.id === null) continue;
        const url = upgradeToHttps(sec.listen_url);
        if (url) {
            sectionUrlCache[String(bookId) + ":" + String(sec.id)] = url;
        }
    }
}

async function fetchJson(url) {
    const res = await host.httpFetch(url, {
        method: "GET",
        headers: {
            "Accept": "application/json",
            "User-Agent": USER_AGENT
        }
    });
    if (res.status === 429) {
        const retryAfter = (res.headers && res.headers["retry-after"]) || "";
        const suffix = retryAfter ? (" Retry-After: " + retryAfter + "s") : "";
        throw new Error("LibriVox rate limit (HTTP 429)." + suffix);
    }
    if (res.status === 404) {
        return null;
    }
    if (!res.ok) {
        throw new Error("LibriVox HTTP " + res.status);
    }
    const text = typeof res.body === "string" ? res.body.trim() : "";
    if (!text) return null;
    return JSON.parse(text);
}

function parseOffsetFromOpts(opts, safeLimit) {
    const options = opts && typeof opts === "object" ? opts : {};
    if (options.cursor !== undefined && options.cursor !== null && String(options.cursor).trim() !== "") {
        const parsed = parseInt(String(options.cursor), 10);
        if (isFinite(parsed) && parsed >= 0) return parsed;
    }
    const page = typeof options.page === "number" && isFinite(options.page) && options.page >= 1
        ? Math.floor(options.page)
        : 1;
    return (page - 1) * safeLimit;
}

function resolveLimit(opts, fallback) {
    const raw = opts && typeof opts.limit === "number" && isFinite(opts.limit) ? Math.floor(opts.limit) : fallback;
    return Math.max(1, Math.min(raw, MAX_LIMIT, API_MAX_LIMIT));
}

function getEffectiveLanguage(opts) {
    if (opts && typeof opts.language === "string" && opts.language.trim()) {
        return opts.language.trim();
    }
    const saved = host.kvGet("defaultLanguage");
    return typeof saved === "string" && saved.trim() ? saved.trim() : null;
}

function filterByLanguage(books, language) {
    if (!language) return books;
    const needle = language.toLowerCase();
    return books.filter(function (b) {
        const lang = typeof b.language === "string" ? b.language.toLowerCase() : "";
        return lang.indexOf(needle) >= 0;
    });
}

globalThis.Plugin = {
    async testConnection() {
        const url = LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
            format: "json",
            limit: 1
        });
        const data = await fetchJson(url);
        const ok = !!(data && Array.isArray(data.books) && data.books.length > 0);
        return {
            ok: ok,
            serverName: "LibriVox",
            serverVersion: "API v1",
            message: ok ? "Connected to LibriVox" : "Unexpected empty response"
        };
    },

    async getHomeShelves() {
        const limit = 20;
        const lang = getEffectiveLanguage(null);
        const url = LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
            format: "json",
            extended: 1,
            coverart: 1,
            limit: limit
        });
        const data = await fetchJson(url);
        let rawBooks = data && Array.isArray(data.books) ? data.books : [];
        rawBooks = filterByLanguage(rawBooks, lang);
        const items = [];
        for (let i = 0; i < rawBooks.length && items.length < MAX_LIMIT; i++) {
            const summary = mapBookSummary(rawBooks[i]);
            if (summary) items.push(summary);
        }
        if (items.length === 0) return [];
        return [
            {
                id: "librivox_recent",
                title: lang ? ("LibriVox (" + lang + ")") : "New on LibriVox",
                items: items
            }
        ];
    },

    async searchAudiobooks(query, opts) {
        const q = typeof query === "string" ? query.trim() : "";
        if (!q) return { items: [], hasMore: false };

        const limit = resolveLimit(opts, 25);
        const offset = parseOffsetFromOpts(opts, limit);
        const lang = getEffectiveLanguage(opts);

        const titleUrl = LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
            format: "json",
            extended: 1,
            coverart: 1,
            limit: limit,
            offset: offset,
            title: "^" + q
        });
        let data = await fetchJson(titleUrl);
        let rawBooks = data && Array.isArray(data.books) ? data.books : [];

        if (rawBooks.length === 0 && offset === 0) {
            const authorUrl = LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
                format: "json",
                extended: 1,
                coverart: 1,
                limit: limit,
                offset: offset,
                author: "^" + q
            });
            data = await fetchJson(authorUrl);
            rawBooks = data && Array.isArray(data.books) ? data.books : [];
        }

        const filtered = filterByLanguage(rawBooks, lang);
        const items = [];
        for (let i = 0; i < filtered.length && items.length < MAX_LIMIT; i++) {
            cacheSections(filtered[i].id, filtered[i].sections);
            const summary = mapBookSummary(filtered[i]);
            if (summary) items.push(summary);
        }

        const hasMore = rawBooks.length >= limit;
        return {
            items: items,
            nextCursor: hasMore ? String(offset + rawBooks.length) : null,
            hasMore: hasMore
        };
    },

    async getAuthorOrNarrator(creatorId, opts) {
        const rawId = typeof creatorId === "string" ? creatorId.trim() : String(creatorId || "").trim();
        if (!rawId) return null;

        let authorName = rawId;
        let queryLastName = rawId;
        if (/^\d+$/.test(rawId)) {
            const authorData = await fetchJson(
                LIBRIVOX_BASE + "/authors/?" + buildQueryString({ id: rawId, format: "json" })
            );
            const authorObj = authorData && Array.isArray(authorData.authors) ? authorData.authors[0] : null;
            if (authorObj) {
                authorName = formatAuthorName(authorObj) || rawId;
                queryLastName = (typeof authorObj.last_name === "string" && authorObj.last_name.trim())
                    ? authorObj.last_name.trim()
                    : authorName;
            }
        }

        const limit = resolveLimit(opts, 25);
        const offset = parseOffsetFromOpts(opts, limit);
        const data = await fetchJson(
            LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
                format: "json",
                extended: 1,
                coverart: 1,
                limit: limit,
                offset: offset,
                author: queryLastName
            })
        );
        const rawBooks = data && Array.isArray(data.books) ? data.books : [];
        const books = [];
        for (let i = 0; i < rawBooks.length && books.length < MAX_LIMIT; i++) {
            const summary = mapBookSummary(rawBooks[i]);
            if (summary) books.push(summary);
        }
        const hasMore = rawBooks.length >= limit;
        return {
            id: rawId,
            name: authorName,
            role: (opts && opts.role) || "author",
            books: books,
            nextCursor: hasMore ? String(offset + rawBooks.length) : null
        };
    },

    async getAudiobookDetail(externalId) {
        const id = String(externalId || "").trim();
        if (!id) return null;
        const url = LIBRIVOX_BASE + "/audiobooks/?" + buildQueryString({
            format: "json",
            extended: 1,
            coverart: 1,
            id: id
        });
        const data = await fetchJson(url);
        const book = data && Array.isArray(data.books) ? data.books[0] : null;
        if (!book) return null;

        const summary = mapBookSummary(book);
        if (!summary) return null;

        const sections = Array.isArray(book.sections) ? book.sections : [];
        cacheSections(id, sections);

        const parts = [];
        const chapters = [];
        let cursorMs = 0;
        for (let i = 0; i < sections.length && parts.length < 1000; i++) {
            const sec = sections[i];
            if (!sec) continue;
            const partId = sec.id !== undefined && sec.id !== null ? String(sec.id) : ("sec_" + (i + 1));
            const title = decodeHtmlEntities(String(sec.title || ("Section " + (i + 1)))).trim();
            const durationMs = parseSecondsToMs(sec.playtime);
            parts.push({
                partId: partId,
                title: title,
                unitIndex: i,
                durationMs: durationMs,
                mimeType: "audio/mpeg",
                codec: "MP3",
                bitrateKbps: 64
            });
            if (chapters.length < 2000) {
                chapters.push({
                    title: title,
                    startMs: cursorMs,
                    endMs: cursorMs + durationMs,
                    partId: partId
                });
            }
            cursorMs += durationMs;
        }

        return {
            externalId: summary.externalId,
            title: summary.title,
            author: summary.author,
            narrator: summary.narrator,
            durationMs: summary.durationMs > 0 ? summary.durationMs : cursorMs,
            coverUri: summary.coverUri,
            languageCode: summary.languageCode,
            releaseYear: summary.releaseYear,
            kind: "AUDIOBOOK",
            description: stripHtml(book.description),
            parts: parts,
            chapters: chapters
        };
    },

    async getChapters(externalId, partId) {
        const id = String(externalId || "").trim();
        if (!id) return [];
        const url = LIBRIVOX_BASE + "/audiotracks/?" + buildQueryString({
            format: "json",
            project_id: id
        });
        const data = await fetchJson(url);
        const tracks = data && Array.isArray(data.sections) ? data.sections : [];
        cacheSections(id, tracks);

        const chapters = [];
        let cursorMs = 0;
        for (let i = 0; i < tracks.length && chapters.length < 2000; i++) {
            const sec = tracks[i];
            if (!sec) continue;
            const secId = sec.id !== undefined && sec.id !== null ? String(sec.id) : ("sec_" + (i + 1));
            const durationMs = parseSecondsToMs(sec.playtime);
            if (!partId || secId === String(partId)) {
                chapters.push({
                    title: decodeHtmlEntities(String(sec.title || ("Section " + (i + 1)))).trim(),
                    startMs: partId ? 0 : cursorMs,
                    endMs: partId ? durationMs : (cursorMs + durationMs),
                    partId: secId
                });
            }
            cursorMs += durationMs;
        }
        return chapters;
    },

    async resolveAudiobookStream(externalId, partId) {
        const id = String(externalId || "").trim();
        if (!id) throw new Error("Missing audiobook id");
        const targetPart = partId !== undefined && partId !== null ? String(partId).trim() : "";

        if (targetPart) {
            const cached = sectionUrlCache[id + ":" + targetPart];
            if (cached) {
                return {
                    url: cached,
                    streamType: "PROGRESSIVE",
                    codec: "MP3",
                    bitrateKbps: 64
                };
            }
        }

        const url = LIBRIVOX_BASE + "/audiotracks/?" + buildQueryString({
            format: "json",
            project_id: id
        });
        const data = await fetchJson(url);
        const tracks = data && Array.isArray(data.sections) ? data.sections : [];
        cacheSections(id, tracks);

        let matched = null;
        if (targetPart) {
            for (let i = 0; i < tracks.length; i++) {
                if (tracks[i] && String(tracks[i].id) === targetPart) {
                    matched = tracks[i];
                    break;
                }
            }
        }
        if (!matched && tracks.length > 0) {
            matched = tracks[0];
        }
        const streamUrl = matched ? upgradeToHttps(matched.listen_url) : null;
        if (!streamUrl) {
            throw new Error("Stream URL not found for LibriVox item " + id);
        }
        return {
            url: streamUrl,
            streamType: "PROGRESSIVE",
            codec: "MP3",
            bitrateKbps: 64
        };
    }
};
