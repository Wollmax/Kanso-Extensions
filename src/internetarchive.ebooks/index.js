"use strict";

const ARCHIVE_BASE = "https://archive.org";
const USER_AGENT = "Kanso/5.0 (InternetArchive Ebooks Plugin)";
const MAX_ITEMS = 50;

const LANG_TO_IA = {
    ru: "rus",
    rus: "rus",
    en: "eng",
    eng: "eng",
    de: "deu",
    deu: "deu",
    ger: "deu",
    fr: "fra",
    fra: "fra",
    fre: "fra",
    es: "spa",
    spa: "spa",
    it: "ita",
    ita: "ita",
    pt: "por",
    por: "por",
    uk: "ukr",
    ukr: "ukr",
    pl: "pol",
    pol: "pol",
    ja: "jpn",
    jpn: "jpn",
    zh: "zho",
    zho: "zho",
    chi: "zho"
};

function getHost(ctx) {
    return (ctx && ctx.host) || (typeof host !== "undefined" ? host : null);
}

function getSetting(ctx, key) {
    const h = getHost(ctx);
    if (!h || typeof h.kvGet !== "function") return "";
    const val = h.kvGet(key);
    return typeof val === "string" ? val.trim() : "";
}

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
    const cleaned = decodeHtmlEntities(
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
    return cleaned || null;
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

function normalizeLang(raw) {
    const v = Array.isArray(raw) ? raw[0] : raw;
    if (typeof v !== "string") return null;
    const low = v.trim().toLowerCase();
    if (!low) return null;
    if (low === "rus" || low === "russian") return "ru";
    if (low === "eng" || low === "english") return "en";
    if (low === "deu" || low === "ger" || low === "german") return "de";
    if (low === "fra" || low === "fre" || low === "french") return "fr";
    if (low === "spa" || low === "spanish") return "es";
    if (low === "ukr" || low === "ukrainian") return "uk";
    if (low === "ita" || low === "italian") return "it";
    return low.length <= 3 ? low : null;
}

function mapLanguageForQuery(raw) {
    if (typeof raw !== "string") return "";
    const low = raw.trim().toLowerCase();
    return LANG_TO_IA[low] || (low.length === 3 ? low : "");
}

function parseYear(raw) {
    const str = joinMetaValue(raw);
    if (!str) return null;
    const m = str.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
    return m ? parseInt(m[1], 10) : null;
}

function parseTags(raw) {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : String(raw).split(/[;,]/);
    const seen = {};
    const out = [];
    for (let i = 0; i < arr.length && out.length < 16; i++) {
        const t = String(arr[i] || "").replace(/[\r\n\u0000]/g, " ").trim();
        if (!t || t.length > 48) continue;
        const k = t.toLowerCase();
        if (seen[k]) continue;
        seen[k] = true;
        out.push(t);
    }
    return out;
}

function sanitizeQueryToken(raw) {
    return String(raw || "")
        .replace(/[()\[\]{}"\\^~*?:]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function encodePathSegments(path) {
    return String(path || "")
        .split("/")
        .filter(function (s) { return s.length > 0 && s !== "." && s !== ".."; })
        .map(encodeURIComponent)
        .join("/");
}

function buildCoverUrl(identifier) {
    return ARCHIVE_BASE + "/services/img/" + encodeURIComponent(String(identifier));
}

function buildDownloadUrl(identifier, fileName) {
    return ARCHIVE_BASE + "/download/" + encodeURIComponent(String(identifier)) + "/" + encodePathSegments(fileName);
}

function buildQuery(params) {
    const out = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = params[k];
        if (Array.isArray(v)) {
            for (let j = 0; j < v.length; j++) {
                out.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v[j])));
            }
        } else if (v !== undefined && v !== null && String(v) !== "") {
            out.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
        }
    }
    return out.join("&");
}

async function fetchJson(ctx, url) {
    const h = getHost(ctx);
    if (!h || typeof h.httpFetch !== "function") {
        throw new Error("host.httpFetch is unavailable");
    }
    const res = await h.httpFetch(url, {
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

function mapDocToSummary(doc) {
    if (!doc || !doc.identifier || !doc.title) return null;
    const id = String(doc.identifier).trim();
    const title = joinMetaValue(doc.title);
    if (!id || !title) return null;
    const formats = ["epub"];
    if (Array.isArray(doc.format)) {
        const joined = doc.format.join(" ").toLowerCase();
        if (joined.indexOf("djvutxt") !== -1 || joined.indexOf("text") !== -1) {
            formats.push("txt");
        }
    }
    return {
        externalId: id,
        title: title,
        author: joinMetaValue(doc.creator),
        languageCode: normalizeLang(doc.language),
        releaseYear: parseYear(doc.year || doc.date),
        coverUri: buildCoverUrl(id),
        availableFormats: formats
    };
}

async function advancedSearch(ctx, q, rows, page, sort) {
    const params = {
        "q": q,
        "fl[]": ["identifier", "title", "creator", "year", "date", "language", "format", "subject"],
        "rows": Math.max(1, Math.min(MAX_ITEMS, rows || 20)),
        "page": Math.max(1, page || 1),
        "output": "json"
    };
    if (sort) params["sort[]"] = sort;
    const data = await fetchJson(ctx, ARCHIVE_BASE + "/advancedsearch.php?" + buildQuery(params));
    const response = data && data.response ? data.response : null;
    const docs = response && Array.isArray(response.docs) ? response.docs : [];
    const numFound = response && typeof response.numFound === "number" ? response.numFound : docs.length;
    return { docs: docs, numFound: numFound };
}

function extractBookFiles(files) {
    if (!Array.isArray(files)) return [];
    const epubs = [];
    const txts = [];
    for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (!f || !f.name) continue;
        if (String(f.private || "").toLowerCase() === "true") continue;
        const name = String(f.name);
        const low = name.toLowerCase();
        // Skip DRM / encrypted / access-restricted files
        if (low.indexOf("encrypted") !== -1 || low.indexOf("_lcp") !== -1 || low.indexOf("acs") !== -1) continue;
        if (low.indexOf("_jp2") !== -1 || low.indexOf("_hocr") !== -1) continue;

        const sizeNum = f.size !== undefined ? parseInt(String(f.size), 10) : 0;
        const fileSizeBytes = isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined;

        if (low.endsWith(".epub")) {
            epubs.push({
                name: name,
                format: "epub",
                label: "EPUB" + (fileSizeBytes ? " (" + Math.max(1, Math.round(fileSizeBytes / 1024)) + " KB)" : ""),
                fileSizeBytes: fileSizeBytes
            });
        } else if (low.endsWith("_djvu.txt") || low.endsWith(".txt")) {
            txts.push({
                name: name,
                format: "txt",
                label: "TXT" + (fileSizeBytes ? " (" + Math.max(1, Math.round(fileSizeBytes / 1024)) + " KB)" : ""),
                fileSizeBytes: fileSizeBytes
            });
        }
    }
    const out = [];
    if (epubs.length > 0) {
        epubs.sort(function (a, b) { return (a.fileSizeBytes || 0) - (b.fileSizeBytes || 0); });
        const bestEpub = epubs[0];
        out.push({
            format: "epub",
            label: bestEpub.label,
            fileSizeBytes: bestEpub.fileSizeBytes,
            downloadToken: bestEpub.name
        });
    }
    if (txts.length > 0) {
        txts.sort(function (a, b) { return (b.fileSizeBytes || 0) - (a.fileSizeBytes || 0); });
        const bestTxt = txts[0];
        out.push({
            format: "txt",
            label: bestTxt.label,
            fileSizeBytes: bestTxt.fileSizeBytes,
            downloadToken: bestTxt.name
        });
    }
    return out;
}

globalThis.Plugin = {
    async getBookShelves(ctx) {
        const defaultLang = mapLanguageForQuery(getSetting(ctx, "defaultLanguage"));
        const baseFilter = "mediatype:texts AND format:EPUB AND NOT collection:inlibrary";
        const popularQuery = defaultLang ? (baseFilter + " AND language:" + defaultLang) : baseFilter;

        const shelves = [];
        try {
            const pop = await advancedSearch(ctx, popularQuery, 12, 1, "downloads desc");
            const items = pop.docs.map(mapDocToSummary).filter(Boolean);
            if (items.length > 0) {
                shelves.push({
                    id: "ia_popular",
                    title: defaultLang ? ("Популярные (" + defaultLang.toUpperCase() + ") — Archive.org") : "Популярные книги — Archive.org",
                    items: items
                });
            }
        } catch (_) {}

        if (defaultLang !== "rus") {
            try {
                const ru = await advancedSearch(ctx, baseFilter + " AND language:rus", 12, 1, "downloads desc");
                const items = ru.docs.map(mapDocToSummary).filter(Boolean);
                if (items.length > 0) {
                    shelves.push({
                        id: "ia_russian",
                        title: "Русская классика — Archive.org",
                        items: items
                    });
                }
            } catch (_) {}
        }
        return shelves;
    },

    async searchBooks(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const query = sanitizeQueryToken(p.query);
        if (!query) return { items: [], hasMore: false };

        const limit = Math.max(1, Math.min(MAX_ITEMS, parseInt(String(p.limit || 25), 10) || 25));
        const page = p.cursor ? (parseInt(String(p.cursor), 10) || 1) : (parseInt(String(p.page || 1), 10) || 1);
        const lang = mapLanguageForQuery(p.language || getSetting(ctx, "defaultLanguage"));

        let q = "mediatype:texts AND format:EPUB AND NOT collection:inlibrary AND (" + query + ")";
        if (lang) {
            q += " AND language:" + lang;
        }
        const res = await advancedSearch(ctx, q, limit, page, "downloads desc");
        const items = res.docs.map(mapDocToSummary).filter(Boolean);
        const hasMore = page * limit < res.numFound && items.length > 0;
        return {
            items: items,
            nextCursor: hasMore ? String(page + 1) : undefined,
            hasMore: hasMore
        };
    },

    async getBookDetail(ctx, params) {
        const externalId = params && params.externalId ? String(params.externalId).trim() : "";
        if (!externalId) return null;

        const data = await fetchJson(ctx, ARCHIVE_BASE + "/metadata/" + encodeURIComponent(externalId));
        if (!data || typeof data !== "object") return null;
        const meta = data.metadata || {};
        const title = joinMetaValue(meta.title);
        if (!title) return null;

        const downloadOptions = extractBookFiles(data.files);
        const formats = [];
        for (let i = 0; i < downloadOptions.length; i++) {
            if (formats.indexOf(downloadOptions[i].format) === -1) {
                formats.push(downloadOptions[i].format);
            }
        }
        const isbn = Array.isArray(meta.isbn) ? String(meta.isbn[0]).trim() : (typeof meta.isbn === "string" ? meta.isbn.trim() : null);

        return {
            externalId: externalId,
            title: title,
            author: joinMetaValue(meta.creator),
            description: stripHtml(meta.description),
            isbn: isbn || undefined,
            languageCode: normalizeLang(meta.language),
            releaseYear: parseYear(meta.year || meta.date),
            tags: parseTags(meta.subject),
            coverUri: buildCoverUrl(externalId),
            availableFormats: formats,
            downloadOptions: downloadOptions
        };
    },

    async resolveBookDownload(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const externalId = p.externalId ? String(p.externalId).trim() : "";
        const requestedFormat = p.format ? String(p.format).trim().toLowerCase() : "epub";
        const token = p.downloadToken ? String(p.downloadToken).trim() : "";
        if (!externalId) throw new Error("Missing externalId");

        let fileName = token;
        let resolvedFormat = requestedFormat;
        let fileSizeBytes = undefined;

        if (!fileName) {
            const data = await fetchJson(ctx, ARCHIVE_BASE + "/metadata/" + encodeURIComponent(externalId));
            const options = extractBookFiles(data && data.files);
            const match = options.find(function (o) { return o.format === requestedFormat; }) || options[0];
            if (!match) throw new Error("No downloadable EPUB/TXT file found on Archive.org");
            fileName = match.downloadToken;
            resolvedFormat = match.format;
            fileSizeBytes = match.fileSizeBytes;
        }

        const safeFile = fileName.replace(/\\/g, "/").split("/").pop() || (externalId + "." + resolvedFormat);
        return {
            url: buildDownloadUrl(externalId, fileName),
            format: resolvedFormat,
            fileName: safeFile,
            fileSizeBytes: fileSizeBytes,
            headers: { "User-Agent": USER_AGENT }
        };
    },

    async enrichBookMetadata(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const title = sanitizeQueryToken(p.title);
        const author = sanitizeQueryToken(p.author);
        const isbn = sanitizeQueryToken(p.isbn);
        if (!title && !isbn) return null;

        let q = "mediatype:texts AND ";
        if (isbn) {
            q += "isbn:" + isbn;
        } else {
            q += "title:(" + title + ")" + (author ? (" AND creator:(" + author + ")") : "");
        }
        const res = await advancedSearch(ctx, q, 3, 1, "downloads desc");
        if (res.docs.length === 0) return null;
        const top = res.docs[0];
        const detail = await globalThis.Plugin.getBookDetail(ctx, { externalId: top.identifier });
        if (!detail) return null;
        return {
            title: detail.title,
            author: detail.author,
            description: detail.description,
            isbn: detail.isbn,
            releaseYear: detail.releaseYear,
            languageCode: detail.languageCode,
            tags: detail.tags,
            coverUri: detail.coverUri
        };
    }
};
