"use strict";

const OL_BASE = "https://openlibrary.org";
const COVERS_BASE = "https://covers.openlibrary.org/b";
const USER_AGENT = "Kanso/3.9 (OpenLibrary Metadata Plugin)";

const LANG_MAP = {
    eng: "en",
    rus: "ru",
    deu: "de",
    ger: "de",
    fra: "fr",
    fre: "fr",
    spa: "es",
    ita: "it",
    por: "pt",
    jpn: "ja",
    zho: "zh",
    chi: "zh",
    pol: "pl",
    ukr: "uk",
    nld: "nl",
    dut: "nl",
    swe: "sv",
    nor: "no",
    dan: "da",
    fin: "fi",
    ces: "cs",
    cze: "cs",
    tur: "tr",
    ara: "ar",
    hin: "hi"
};

function normalizeLang(raw) {
    if (Array.isArray(raw)) raw = raw[0];
    if (typeof raw === "object" && raw && typeof raw.key === "string") {
        raw = raw.key;
    }
    if (typeof raw !== "string") return null;
    const cleaned = raw.trim().toLowerCase().replace(/^\/languages\//, "");
    if (!cleaned) return null;
    return LANG_MAP[cleaned] || (cleaned.length <= 3 ? cleaned : null);
}

function extractDescription(raw) {
    if (!raw) return null;
    if (typeof raw === "string") {
        const t = raw.replace(/\r\n/g, "\n").trim();
        return t || null;
    }
    if (typeof raw === "object" && typeof raw.value === "string") {
        const t = raw.value.replace(/\r\n/g, "\n").trim();
        return t || null;
    }
    if (Array.isArray(raw) && raw.length > 0) {
        return extractDescription(raw[0]);
    }
    return null;
}

function parseYear(raw) {
    if (typeof raw === "number" && isFinite(raw) && raw >= 1000 && raw <= 2100) {
        return Math.floor(raw);
    }
    if (typeof raw === "string") {
        const m = raw.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
        if (m) return parseInt(m[1], 10);
    }
    return null;
}

function cleanIsbn(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = raw.replace(/[^0-9Xx]/g, "").toUpperCase();
    return cleaned.length === 10 || cleaned.length === 13 ? cleaned : null;
}

function coverById(coverId) {
    if (coverId === undefined || coverId === null) return null;
    const num = parseInt(String(coverId), 10);
    return isFinite(num) && num > 0 ? (COVERS_BASE + "/id/" + num + "-L.jpg") : null;
}

function coverByIsbn(isbn) {
    return isbn ? (COVERS_BASE + "/isbn/" + isbn + "-L.jpg") : null;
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

async function fetchJson(url) {
    const res = await host.httpFetch(url, {
        method: "GET",
        headers: {
            "Accept": "application/json",
            "User-Agent": USER_AGENT
        }
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("Open Library HTTP " + res.status);
    const body = typeof res.body === "string" ? res.body.trim() : "";
    if (!body) return null;
    return JSON.parse(body);
}

async function fetchWorkDetails(workKey) {
    if (typeof workKey !== "string" || !workKey.startsWith("/works/")) return null;
    try {
        return await fetchJson(OL_BASE + workKey + ".json");
    } catch (_) {
        return null;
    }
}

async function resolveByIsbn(isbn, fallbackAuthor) {
    const edition = await fetchJson(OL_BASE + "/isbn/" + isbn + ".json");
    if (!edition) return null;

    let work = null;
    if (Array.isArray(edition.works) && edition.works[0] && edition.works[0].key) {
        work = await fetchWorkDetails(edition.works[0].key);
    }

    const description = extractDescription(edition.description)
        || (work ? extractDescription(work.description) : null);

    let authorName = fallbackAuthor || null;
    if (!authorName && Array.isArray(edition.by_statement)) {
        authorName = edition.by_statement[0] || null;
    } else if (!authorName && typeof edition.by_statement === "string" && edition.by_statement.trim()) {
        authorName = edition.by_statement.trim();
    }

    const coverId = Array.isArray(edition.covers) && edition.covers.length > 0
        ? edition.covers[0]
        : (work && Array.isArray(work.covers) && work.covers.length > 0 ? work.covers[0] : null);

    const series = Array.isArray(edition.series) && edition.series.length > 0
        ? String(edition.series[0]).trim() || null
        : null;

    return {
        title: typeof edition.title === "string" ? edition.title.trim() : (work && work.title ? String(work.title).trim() : null),
        author: authorName,
        description: description,
        series: series,
        isbn: isbn,
        releaseYear: parseYear(edition.publish_date) || (work ? parseYear(work.first_publish_date) : null),
        languageCode: normalizeLang(edition.languages),
        coverUri: coverById(coverId) || coverByIsbn(isbn)
    };
}

globalThis.Plugin = {
    async testConnection() {
        const data = await fetchJson(OL_BASE + "/search.json?q=dune&limit=1&fields=key,title");
        const ok = !!(data && Array.isArray(data.docs));
        return {
            ok: ok,
            serverName: "Open Library",
            serverVersion: "REST API",
            message: ok ? "Connected to openlibrary.org" : "Unexpected response"
        };
    },

    async enrichBookMetadata(query) {
        const q = query && typeof query === "object" ? query : {};
        const title = typeof q.title === "string" ? q.title.trim() : "";
        const author = typeof q.author === "string" ? q.author.trim() : "";
        const isbn = cleanIsbn(q.isbn);

        const results = [];
        if (isbn) {
            const byIsbn = await resolveByIsbn(isbn, author || null);
            if (byIsbn) {
                results.push(byIsbn);
                return results;
            }
        }

        if (!title && !author) return [];

        const params = {
            limit: 5,
            fields: "key,title,author_name,first_publish_year,isbn,cover_i,language,first_sentence"
        };
        if (title) params.title = title;
        if (author) params.author = author;
        if (typeof q.language === "string" && q.language.trim()) {
            params.language = q.language.trim().toLowerCase();
        }

        const data = await fetchJson(OL_BASE + "/search.json?" + buildQuery(params));
        const docs = data && Array.isArray(data.docs) ? data.docs : [];
        if (docs.length === 0) return [];

        for (let i = 0; i < docs.length && results.length < 5; i++) {
            const doc = docs[i];
            if (!doc) continue;
            let description = null;
            if (i === 0 && doc.key) {
                const work = await fetchWorkDetails(doc.key);
                if (work) {
                    description = extractDescription(work.description);
                }
            }
            if (!description) {
                description = extractDescription(doc.first_sentence);
            }
            const docIsbn = Array.isArray(doc.isbn) && doc.isbn.length > 0 ? cleanIsbn(String(doc.isbn[0])) : null;
            const authors = Array.isArray(doc.author_name) && doc.author_name.length > 0
                ? doc.author_name.map(function (a) { return String(a).trim(); }).filter(Boolean).join(", ")
                : null;
            results.push({
                title: typeof doc.title === "string" ? doc.title.trim() : null,
                author: authors,
                description: description,
                isbn: docIsbn,
                releaseYear: parseYear(doc.first_publish_year),
                languageCode: normalizeLang(doc.language),
                coverUri: coverById(doc.cover_i) || coverByIsbn(docIsbn)
            });
        }
        return results;
    }
};
