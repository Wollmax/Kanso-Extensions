"use strict";

const DEFAULT_API_BASE = "https://gutendex.com";
const USER_AGENT = "Kanso/5.0 (Project Gutenberg Gutendex Plugin)";

function getHost(ctx) {
    return (ctx && ctx.host) || (typeof host !== "undefined" ? host : null);
}

function getSetting(ctx, key) {
    const h = getHost(ctx);
    if (!h || typeof h.kvGet !== "function") return "";
    const val = h.kvGet(key);
    return typeof val === "string" ? val.trim() : "";
}

function getBaseUrl(ctx) {
    const custom = getSetting(ctx, "apiBaseUrl").replace(/\/+$/, "");
    return custom || DEFAULT_API_BASE;
}

function buildQuery(params) {
    const out = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
        const v = params[keys[i]];
        if (v !== undefined && v !== null && String(v).trim() !== "") {
            out.push(encodeURIComponent(keys[i]) + "=" + encodeURIComponent(String(v).trim()));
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
    if (!res.ok) throw new Error("Gutendex HTTP " + res.status);
    const body = typeof res.body === "string" ? res.body.trim() : "";
    if (!body) return null;
    return JSON.parse(body);
}

function formatAuthors(authors) {
    if (!Array.isArray(authors) || authors.length === 0) return null;
    const names = [];
    for (let i = 0; i < authors.length; i++) {
        const a = authors[i];
        if (!a || !a.name) continue;
        const raw = String(a.name).trim();
        // Gutendex returns "Tolstoy, Leo" -> normalize to "Leo Tolstoy"
        const parts = raw.split(",");
        if (parts.length === 2 && parts[1].trim()) {
            names.push(parts[1].trim() + " " + parts[0].trim());
        } else {
            names.push(raw);
        }
    }
    return names.length > 0 ? names.join(", ") : null;
}

function extractFormats(formatsObj) {
    const options = [];
    const available = [];
    if (!formatsObj || typeof formatsObj !== "object") {
        return { options: options, available: available };
    }

    const epubUrl = formatsObj["application/epub+zip"];
    if (typeof epubUrl === "string" && epubUrl.trim()) {
        available.push("epub");
        options.push({
            format: "epub",
            label: "EPUB",
            directUrl: epubUrl.trim(),
            downloadToken: epubUrl.trim()
        });
    }

    const txtUtf8 = formatsObj["text/plain; charset=utf-8"] || formatsObj["text/plain; charset=us-ascii"] || formatsObj["text/plain"];
    if (typeof txtUtf8 === "string" && txtUtf8.trim()) {
        available.push("txt");
        options.push({
            format: "txt",
            label: "TXT (UTF-8)",
            directUrl: txtUtf8.trim(),
            downloadToken: txtUtf8.trim()
        });
    }

    return { options: options, available: available };
}

function extractCover(formatsObj) {
    if (!formatsObj || typeof formatsObj !== "object") return undefined;
    const jpeg = formatsObj["image/jpeg"];
    if (typeof jpeg === "string" && jpeg.trim()) return jpeg.trim();
    return undefined;
}

function extractTags(book) {
    const out = [];
    const seen = {};
    const pools = [book.bookshelves, book.subjects];
    for (let p = 0; p < pools.length; p++) {
        const arr = pools[p];
        if (!Array.isArray(arr)) continue;
        for (let i = 0; i < arr.length && out.length < 16; i++) {
            const raw = String(arr[i] || "").replace(/^(Category:|Browsing:)\s*/i, "").trim();
            if (!raw || raw.length > 48) continue;
            const k = raw.toLowerCase();
            if (seen[k]) continue;
            seen[k] = true;
            out.push(raw);
        }
    }
    return out;
}

function mapBookToSummary(book) {
    if (!book || book.id === undefined || !book.title) return null;
    const parsed = extractFormats(book.formats);
    if (parsed.available.length === 0) return null;
    const lang = Array.isArray(book.languages) && book.languages.length > 0 ? String(book.languages[0]).trim() : undefined;
    return {
        externalId: String(book.id),
        title: String(book.title).trim(),
        author: formatAuthors(book.authors),
        languageCode: lang,
        coverUri: extractCover(book.formats),
        availableFormats: parsed.available
    };
}

function safeFileNameFromTitle(title, id, ext) {
    const cleaned = String(title || ("gutenberg_" + id))
        .replace(/[^a-zA-Z0-9а-яА-ЯёЁ _.-]+/g, "")
        .trim()
        .replace(/\s+/g, "_")
        .slice(0, 80);
    return (cleaned || ("gutenberg_" + id)) + "." + ext;
}

globalThis.Plugin = {
    async getBookShelves(ctx) {
        const base = getBaseUrl(ctx);
        const defaultLang = getSetting(ctx, "defaultLanguage").toLowerCase();
        const shelves = [];

        try {
            const params = { sort: "popular" };
            if (defaultLang) params.languages = defaultLang;
            const data = await fetchJson(ctx, base + "/books?" + buildQuery(params));
            const items = (data && Array.isArray(data.results) ? data.results : []).slice(0, 12).map(mapBookToSummary).filter(Boolean);
            if (items.length > 0) {
                shelves.push({
                    id: "pg_popular",
                    title: defaultLang ? ("Популярная классика (" + defaultLang.toUpperCase() + ") — Gutenberg") : "Популярная классика — Gutenberg",
                    items: items
                });
            }
        } catch (_) {}

        if (defaultLang !== "ru") {
            try {
                const ru = await fetchJson(ctx, base + "/books?" + buildQuery({ languages: "ru", sort: "popular" }));
                const items = (ru && Array.isArray(ru.results) ? ru.results : []).slice(0, 12).map(mapBookToSummary).filter(Boolean);
                if (items.length > 0) {
                    shelves.push({
                        id: "pg_russian",
                        title: "Русская классика — Gutenberg",
                        items: items
                    });
                }
            } catch (_) {}
        }

        try {
            const sf = await fetchJson(ctx, base + "/books?" + buildQuery({ topic: "science fiction", sort: "popular" }));
            const items = (sf && Array.isArray(sf.results) ? sf.results : []).slice(0, 12).map(mapBookToSummary).filter(Boolean);
            if (items.length > 0) {
                shelves.push({
                    id: "pg_scifi",
                    title: "Научная фантастика — Gutenberg",
                    items: items
                });
            }
        } catch (_) {}

        return shelves;
    },

    async searchBooks(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const query = p.query ? String(p.query).trim() : "";
        if (!query) return { items: [], hasMore: false };

        const base = getBaseUrl(ctx);
        const page = p.cursor ? (parseInt(String(p.cursor), 10) || 1) : (parseInt(String(p.page || 1), 10) || 1);
        const lang = (p.language ? String(p.language).trim() : getSetting(ctx, "defaultLanguage")).toLowerCase();

        const qs = { search: query, page: page };
        if (lang) qs.languages = lang;
        const data = await fetchJson(ctx, base + "/books?" + buildQuery(qs));
        const results = data && Array.isArray(data.results) ? data.results : [];
        const items = results.map(mapBookToSummary).filter(Boolean);
        const hasMore = !!(data && data.next);
        return {
            items: items,
            nextCursor: hasMore ? String(page + 1) : undefined,
            hasMore: hasMore
        };
    },

    async getBookDetail(ctx, params) {
        const externalId = params && params.externalId ? String(params.externalId).trim() : "";
        if (!externalId) return null;

        const base = getBaseUrl(ctx);
        const book = await fetchJson(ctx, base + "/books/" + encodeURIComponent(externalId));
        if (!book || book.id === undefined || !book.title) return null;

        const parsed = extractFormats(book.formats);
        const lang = Array.isArray(book.languages) && book.languages.length > 0 ? String(book.languages[0]).trim() : undefined;
        const summary = Array.isArray(book.summaries) && book.summaries.length > 0 ? String(book.summaries[0]).trim() : undefined;

        return {
            externalId: String(book.id),
            title: String(book.title).trim(),
            author: formatAuthors(book.authors),
            description: summary,
            languageCode: lang,
            tags: extractTags(book),
            coverUri: extractCover(book.formats),
            availableFormats: parsed.available,
            downloadOptions: parsed.options
        };
    },

    async resolveBookDownload(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const externalId = p.externalId ? String(p.externalId).trim() : "";
        const requestedFormat = p.format ? String(p.format).trim().toLowerCase() : "epub";
        const token = p.downloadToken ? String(p.downloadToken).trim() : "";
        if (!externalId) throw new Error("Missing externalId");

        let url = token && (token.indexOf("https://") === 0 || token.indexOf("http://") === 0) ? token : "";
        let resolvedFormat = requestedFormat;
        let title = "";

        if (!url) {
            const detail = await globalThis.Plugin.getBookDetail(ctx, { externalId: externalId });
            if (!detail || !Array.isArray(detail.downloadOptions) || detail.downloadOptions.length === 0) {
                throw new Error("No downloadable EPUB/TXT found for Gutenberg #" + externalId);
            }
            const opt = detail.downloadOptions.find(function (o) { return o.format === requestedFormat; }) || detail.downloadOptions[0];
            url = opt.directUrl || opt.downloadToken || "";
            resolvedFormat = opt.format;
            title = detail.title;
        }
        if (!url) throw new Error("Download URL missing");

        return {
            url: url,
            format: resolvedFormat,
            fileName: safeFileNameFromTitle(title, externalId, resolvedFormat),
            headers: { "User-Agent": USER_AGENT }
        };
    },

    async enrichBookMetadata(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const title = p.title ? String(p.title).trim() : "";
        if (!title) return null;
        const page = await globalThis.Plugin.searchBooks(ctx, { query: title, page: 1 });
        if (!page || !Array.isArray(page.items) || page.items.length === 0) return null;
        const detail = await globalThis.Plugin.getBookDetail(ctx, { externalId: page.items[0].externalId });
        if (!detail) return null;
        return {
            title: detail.title,
            author: detail.author,
            description: detail.description,
            languageCode: detail.languageCode,
            tags: detail.tags,
            coverUri: detail.coverUri
        };
    }
};
