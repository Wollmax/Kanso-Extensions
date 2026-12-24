"use strict";

const ARCHIVE_BASE = "https://archive.org";
const MAX_LIMIT = 100;
const USER_AGENT = "Kanso/3.9 (InternetArchive Plugin)";

const FORMAT_PRIORITY = [
    { match: "vbr mp3", codec: "MP3", mime: "audio/mpeg", defaultBitrate: 128 },
    { match: "128kbps mp3", codec: "MP3", mime: "audio/mpeg", defaultBitrate: 128 },
    { match: "ogg vorbis", codec: "OGG", mime: "audio/ogg", defaultBitrate: 96 },
    { match: "mpeg-4 audio", codec: "AAC", mime: "audio/mp4", defaultBitrate: 128 },
    { match: "flac", codec: "FLAC", mime: "audio/flac", defaultBitrate: 512 },
    { match: "64kbps mp3", codec: "MP3", mime: "audio/mpeg", defaultBitrate: 64 }
];

const IGNORED_EXTENSIONS = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
    ".xml", ".sqlite", ".torrent", ".m3u", ".m3u8", ".pls",
    ".zip", ".tar", ".gz", ".afpk", ".txt", ".pdf", ".epub",
    ".json", ".srt", ".vtt", ".lrc"
];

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
        .replace(/&nbsp;/g, " ");
}

function stripHtml(raw) {
    if (Array.isArray(raw)) raw = raw.join("\n\n");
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

function joinMetaValue(value) {
    if (Array.isArray(value)) {
        const cleaned = value.map(function (v) { return String(v || "").trim(); }).filter(Boolean);
        return cleaned.length > 0 ? cleaned.join(", ") : null;
    }
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && isFinite(value)) return String(value);
    return null;
}

function parseLengthToMs(raw) {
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
    const parts = text.split(":").map(function (p) { return parseFloat(p); });
    if (parts.some(function (n) { return !isFinite(n) || n < 0; })) return 0;
    let total = 0;
    for (let i = 0; i < parts.length; i++) {
        total = total * 60 + parts[i];
    }
    return Math.round(total * 1000);
}

function parseYear(raw) {
    const str = joinMetaValue(raw);
    if (!str) return null;
    const match = str.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
    return match ? parseInt(match[1], 10) : null;
}

function naturalCompare(a, b) {
    const sa = String(a || "");
    const sb = String(b || "");
    const re = /(\d+)|(\D+)/g;
    const ta = sa.match(re) || [];
    const tb = sb.match(re) || [];
    const len = Math.min(ta.length, tb.length);
    for (let i = 0; i < len; i++) {
        const pa = ta[i];
        const pb = tb[i];
        const na = /^\d+$/.test(pa);
        const nb = /^\d+$/.test(pb);
        if (na && nb) {
            const diff = parseInt(pa, 10) - parseInt(pb, 10);
            if (diff !== 0) return diff;
            if (pa.length !== pb.length) return pa.length - pb.length;
        } else {
            const la = pa.toLowerCase();
            const lb = pb.toLowerCase();
            if (la < lb) return -1;
            if (la > lb) return 1;
        }
    }
    return ta.length - tb.length;
}

function encodePathSegments(path) {
    return String(path || "")
        .split("/")
        .filter(function (s) { return s.length > 0 && s !== "." && s !== ".."; })
        .map(encodeURIComponent)
        .join("/");
}

function buildDownloadUrl(identifier, fileName) {
    return ARCHIVE_BASE + "/download/" + encodeURIComponent(identifier) + "/" + encodePathSegments(fileName);
}

function hasIgnoredExtension(lowerName) {
    for (let i = 0; i < IGNORED_EXTENSIONS.length; i++) {
        if (lowerName.endsWith(IGNORED_EXTENSIONS[i])) return true;
    }
    return false;
}

function detectFormatMeta(file) {
    const fmt = String(file.format || "").trim().toLowerCase();
    const lowerName = String(file.name || "").toLowerCase();
    if (!lowerName || hasIgnoredExtension(lowerName)) return null;
    if (lowerName.indexOf("spectrogram") >= 0 || fmt.indexOf("spectrogram") >= 0) return null;
    if (lowerName.indexOf("_thumb") >= 0) return null;
    if (fmt.indexOf("64kbps") >= 0 || /_64kb\.mp3$/i.test(lowerName)) {
        return { priority: 5, codec: "MP3", mime: "audio/mpeg", defaultBitrate: 64 };
    }
    for (let i = 0; i < FORMAT_PRIORITY.length; i++) {
        if (fmt === FORMAT_PRIORITY[i].match || fmt.indexOf(FORMAT_PRIORITY[i].match) >= 0) {
            return {
                priority: i,
                codec: FORMAT_PRIORITY[i].codec,
                mime: FORMAT_PRIORITY[i].mime,
                defaultBitrate: FORMAT_PRIORITY[i].defaultBitrate
            };
        }
    }
    if (lowerName.endsWith(".mp3")) return { priority: 1, codec: "MP3", mime: "audio/mpeg", defaultBitrate: 128 };
    if (lowerName.endsWith(".ogg") || lowerName.endsWith(".opus")) {
        return { priority: 2, codec: "OGG", mime: "audio/ogg", defaultBitrate: 96 };
    }
    if (lowerName.endsWith(".m4b") || lowerName.endsWith(".m4a")) {
        return { priority: 3, codec: "AAC", mime: "audio/mp4", defaultBitrate: 128 };
    }
    if (lowerName.endsWith(".flac")) return { priority: 4, codec: "FLAC", mime: "audio/flac", defaultBitrate: 512 };
    return null;
}

function parseTrackOrder(file) {
    const raw = file && file.track !== undefined ? String(file.track).trim() : "";
    const match = raw.match(/^(\d+)/);
    return match ? parseInt(match[1], 10) : null;
}

function baseTrackStem(fileName) {
    return String(fileName || "")
        .replace(/_(?:64|128|vbr)kb?(?:ps)?(?=\.[^.]+$)/i, "")
        .replace(/\.[^.]+$/, "")
        .toLowerCase();
}

function selectAudioFiles(files) {
    if (!Array.isArray(files) || files.length === 0) return [];
    const byStem = Object.create(null);

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file || typeof file.name !== "string") continue;
        const meta = detectFormatMeta(file);
        if (!meta) continue;
        const stem = baseTrackStem(file.name);
        const existing = byStem[stem];
        if (!existing || meta.priority < existing.meta.priority) {
            byStem[stem] = { file: file, meta: meta };
        }
    }

    const keys = Object.keys(byStem);
    const chosen = keys.map(function (k) { return byStem[k]; });
    chosen.sort(function (a, b) {
        const ta = parseTrackOrder(a.file);
        const tb = parseTrackOrder(b.file);
        if (ta !== null && tb !== null && ta !== tb) return ta - tb;
        return naturalCompare(a.file.name, b.file.name);
    });
    return chosen;
}

function escapeQueryTerm(raw) {
    return String(raw || "")
        .replace(/\\/g, " ")
        .replace(/"/g, " ")
        .replace(/[():]/g, " ")
        .trim();
}

function getCollectionFilter(opts) {
    const saved = host.kvGet("collection");
    const col = (opts && typeof opts.collection === "string" && opts.collection.trim())
        ? opts.collection.trim()
        : (typeof saved === "string" && saved.trim() ? saved.trim() : "audio_bookspoetry");
    if (col === "all") return "";
    return " AND collection:" + col;
}

function mapDocToSummary(doc) {
    if (!doc || !doc.identifier || !doc.title) return null;
    const id = String(doc.identifier).trim();
    if (!id) return null;
    return {
        externalId: id,
        title: decodeHtmlEntities(String(Array.isArray(doc.title) ? doc.title[0] : doc.title)).trim(),
        author: joinMetaValue(doc.creator),
        durationMs: 0,
        coverUri: ARCHIVE_BASE + "/services/img/" + encodeURIComponent(id),
        languageCode: joinMetaValue(doc.language),
        releaseYear: parseYear(doc.year || doc.date),
        kind: "AUDIOBOOK"
    };
}

async function fetchJson(url) {
    const res = await host.httpFetch(url, {
        method: "GET",
        headers: {
            "Accept": "application/json",
            "User-Agent": USER_AGENT
        }
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("Internet Archive HTTP " + res.status);
    const body = typeof res.body === "string" ? res.body.trim() : "";
    if (!body) return null;
    return JSON.parse(body);
}

function buildSearchUrl(q, rows, page, sortDesc) {
    let url = ARCHIVE_BASE + "/advancedsearch.php?q=" + encodeURIComponent(q)
        + "&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=language&fl[]=year&fl[]=date&fl[]=downloads"
        + "&rows=" + encodeURIComponent(String(rows))
        + "&page=" + encodeURIComponent(String(page))
        + "&output=json";
    if (sortDesc) {
        url += "&sort[]=downloads+desc";
    }
    return url;
}

function cleanPartTitle(file) {
    const title = joinMetaValue(file.title);
    if (title) return decodeHtmlEntities(title);
    return String(file.name || "")
        .replace(/^.*\//, "")
        .replace(/\.[^.]+$/, "")
        .replace(/_/g, " ")
        .trim() || "Track";
}

globalThis.Plugin = {
    async testConnection() {
        const url = ARCHIVE_BASE + "/advancedsearch.php?q=mediatype:audio&fl[]=identifier&rows=1&output=json";
        const data = await fetchJson(url);
        const ok = !!(data && data.response && Array.isArray(data.response.docs));
        return {
            ok: ok,
            serverName: "Internet Archive",
            serverVersion: "advancedsearch",
            message: ok ? "Connected to archive.org" : "Unexpected response"
        };
    },

    async getHomeShelves() {
        const q = "mediatype:audio" + getCollectionFilter(null);
        const data = await fetchJson(buildSearchUrl(q, 20, 1, true));
        const docs = data && data.response && Array.isArray(data.response.docs) ? data.response.docs : [];
        const items = [];
        for (let i = 0; i < docs.length && items.length < MAX_LIMIT; i++) {
            const s = mapDocToSummary(docs[i]);
            if (s) items.push(s);
        }
        if (items.length === 0) return [];
        return [
            {
                id: "ia_popular",
                title: "Popular on Internet Archive",
                items: items
            }
        ];
    },

    async searchAudiobooks(query, opts) {
        const raw = escapeQueryTerm(query);
        if (!raw) return { items: [], hasMore: false };
        const options = opts && typeof opts === "object" ? opts : {};
        const limit = Math.max(1, Math.min(typeof options.limit === "number" ? Math.floor(options.limit) : 25, MAX_LIMIT));
        let page = typeof options.page === "number" && options.page >= 1 ? Math.floor(options.page) : 1;
        if (options.cursor !== undefined && options.cursor !== null && String(options.cursor).trim()) {
            const c = parseInt(String(options.cursor), 10);
            if (isFinite(c) && c >= 1) page = c;
        }
        let q = "(" + raw + ") AND mediatype:audio" + getCollectionFilter(options);
        if (typeof options.language === "string" && options.language.trim()) {
            q += " AND language:" + escapeQueryTerm(options.language);
        }

        const data = await fetchJson(buildSearchUrl(q, limit, page, false));
        const resp = data && data.response ? data.response : {};
        const docs = Array.isArray(resp.docs) ? resp.docs : [];
        const numFound = typeof resp.numFound === "number" ? resp.numFound : 0;

        const items = [];
        for (let i = 0; i < docs.length && items.length < MAX_LIMIT; i++) {
            const s = mapDocToSummary(docs[i]);
            if (s) items.push(s);
        }
        const hasMore = page * limit < numFound;
        return {
            items: items,
            nextCursor: hasMore ? String(page + 1) : null,
            hasMore: hasMore
        };
    },

    async getAuthorOrNarrator(creatorId, opts) {
        const creator = escapeQueryTerm(creatorId);
        if (!creator) return null;
        const options = opts && typeof opts === "object" ? opts : {};
        const limit = Math.max(1, Math.min(typeof options.limit === "number" ? Math.floor(options.limit) : 25, MAX_LIMIT));
        const page = options.cursor ? (parseInt(String(options.cursor), 10) || 1) : 1;
        const q = 'creator:"' + creator + '" AND mediatype:audio' + getCollectionFilter(options);
        const data = await fetchJson(buildSearchUrl(q, limit, page, false));
        const resp = data && data.response ? data.response : {};
        const docs = Array.isArray(resp.docs) ? resp.docs : [];
        const numFound = typeof resp.numFound === "number" ? resp.numFound : 0;
        const books = [];
        for (let i = 0; i < docs.length && books.length < MAX_LIMIT; i++) {
            const s = mapDocToSummary(docs[i]);
            if (s) books.push(s);
        }
        const hasMore = page * limit < numFound;
        return {
            id: creator,
            name: creator,
            role: options.role || "author",
            books: books,
            nextCursor: hasMore ? String(page + 1) : null
        };
    },

    async getAudiobookDetail(externalId) {
        const id = String(externalId || "").trim();
        if (!id) return null;
        const data = await fetchJson(ARCHIVE_BASE + "/metadata/" + encodeURIComponent(id));
        if (!data || !data.metadata) return null;
        const meta = data.metadata;
        const selected = selectAudioFiles(data.files);

        const parts = [];
        const chapters = [];
        let cursorMs = 0;
        for (let i = 0; i < selected.length && parts.length < 1000; i++) {
            const entry = selected[i];
            const f = entry.file;
            const partId = String(f.name);
            const title = cleanPartTitle(f);
            const durationMs = parseLengthToMs(f.length);
            const sizeBytes = f.size !== undefined ? parseInt(String(f.size), 10) : null;
            const bitrateKbps = durationMs > 0 && sizeBytes && isFinite(sizeBytes)
                ? Math.max(16, Math.round((sizeBytes * 8) / durationMs))
                : entry.meta.defaultBitrate;
            parts.push({
                partId: partId,
                title: title,
                unitIndex: i,
                durationMs: durationMs,
                mimeType: entry.meta.mime,
                codec: entry.meta.codec,
                bitrateKbps: bitrateKbps,
                fileSizeBytes: sizeBytes && isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null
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
            externalId: id,
            title: decodeHtmlEntities(joinMetaValue(meta.title) || id),
            author: joinMetaValue(meta.creator),
            narrator: joinMetaValue(meta.reader || meta.narrator),
            durationMs: cursorMs,
            coverUri: ARCHIVE_BASE + "/services/img/" + encodeURIComponent(id),
            languageCode: joinMetaValue(meta.language),
            releaseYear: parseYear(meta.year || meta.date),
            kind: "AUDIOBOOK",
            description: stripHtml(meta.description),
            parts: parts,
            chapters: chapters
        };
    },

    async resolveAudiobookStream(externalId, partId) {
        const id = String(externalId || "").trim();
        if (!id) throw new Error("Missing Internet Archive identifier");
        let fileName = partId !== undefined && partId !== null ? String(partId).trim() : "";
        let codec = "MP3";
        let bitrateKbps = 128;

        if (!fileName) {
            const data = await fetchJson(ARCHIVE_BASE + "/metadata/" + encodeURIComponent(id));
            const selected = selectAudioFiles(data && data.files);
            if (selected.length === 0) {
                throw new Error("No playable audio files found in " + id);
            }
            fileName = String(selected[0].file.name);
            codec = selected[0].meta.codec;
            bitrateKbps = selected[0].meta.defaultBitrate;
        } else {
            const lower = fileName.toLowerCase();
            if (lower.endsWith(".ogg") || lower.endsWith(".opus")) {
                codec = "OGG";
                bitrateKbps = 96;
            } else if (lower.endsWith(".m4b") || lower.endsWith(".m4a")) {
                codec = "AAC";
                bitrateKbps = 128;
            } else if (lower.endsWith(".flac")) {
                codec = "FLAC";
                bitrateKbps = 512;
            }
        }

        return {
            url: buildDownloadUrl(id, fileName),
            streamType: "PROGRESSIVE",
            codec: codec,
            bitrateKbps: bitrateKbps
        };
    }
};
