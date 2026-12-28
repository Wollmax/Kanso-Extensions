"use strict";

const SE_BASE = "https://standardebooks.org";
const USER_AGENT = "Kanso/5.0 (StandardEbooks Plugin)";

function getHost(ctx) {
    return (ctx && ctx.host) || (typeof host !== "undefined" ? host : null);
}

function decodeXmlEntities(text) {
    if (typeof text !== "string" || !text) return "";
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&apos;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/gi, "'")
        .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 10)); });
}

function stripTags(raw) {
    if (typeof raw !== "string" || !raw) return "";
    return decodeXmlEntities(
        raw
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/p>/gi, "\n\n")
            .replace(/<[^>]+>/g, " ")
    )
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}

function resolveUrl(href) {
    if (!href) return "";
    const clean = decodeXmlEntities(String(href).trim());
    if (clean.indexOf("https://") === 0 || clean.indexOf("http://") === 0) return clean;
    if (clean.indexOf("/") === 0) return SE_BASE + clean;
    return SE_BASE + "/" + clean;
}

function extractTagText(xml, tagName) {
    const re = new RegExp("<" + tagName + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + tagName + ">", "i");
    const m = xml.match(re);
    return m ? stripTags(m[1]) : "";
}

function extractAttr(tag, attrName) {
    const re = new RegExp(attrName + "\\s*=\\s*[\"']([^\"']*)[\"']", "i");
    const m = tag.match(re);
    return m ? decodeXmlEntities(m[1].trim()) : "";
}

function parseOpdsEntries(xml) {
    const entries = [];
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let match;
    while ((match = entryRe.exec(xml)) !== null) {
        const block = match[1];
        const rawId = extractTagText(block, "id");
        const title = extractTagText(block, "title");
        if (!rawId || !title) continue;

        const authors = [];
        const authorRe = /<author\b[^>]*>([\s\S]*?)<\/author>/gi;
        let am;
        while ((am = authorRe.exec(block)) !== null) {
            const name = extractTagText(am[1], "name");
            if (name) authors.push(name);
        }

        const summary = extractTagText(block, "summary") || extractTagText(block, "content");
        const lang = extractTagText(block, "dcterms:language") || "en";
        const tags = [];
        const catRe = /<category\b([^>]*)\/?>/gi;
        let cm;
        while ((cm = catRe.exec(block)) !== null && tags.length < 16) {
            const label = extractAttr(cm[1], "label") || extractAttr(cm[1], "term");
            if (label) tags.push(label);
        }

        let coverUri = null;
        let epubUrl = null;
        const linkRe = /<link\b([^>]*)\/?>/gi;
        let lm;
        while ((lm = linkRe.exec(block)) !== null) {
            const attrs = lm[1];
            const rel = extractAttr(attrs, "rel").toLowerCase();
            const type = extractAttr(attrs, "type").toLowerCase();
            const href = extractAttr(attrs, "href");
            if (!href) continue;

            if (!coverUri && (rel === "http://opds-spec.org/image" || rel === "http://opds-spec.org/image/thumbnail") && type.indexOf("image/") === 0) {
                coverUri = resolveUrl(href);
            }
            if (!epubUrl && rel.indexOf("acquisition") !== -1 && type.indexOf("application/epub+zip") !== -1) {
                epubUrl = resolveUrl(href);
            }
        }

        if (!epubUrl) continue;
        // Stable compact ID from URL or raw Atom id
        const slug = rawId.replace(/^https?:\/\/standardebooks\.org\/ebooks\//i, "").replace(/[^\w.-]+/g, "_");
        entries.push({
            externalId: slug || rawId,
            title: title,
            author: authors.length > 0 ? authors.join(", ") : null,
            description: summary || undefined,
            languageCode: lang || "en",
            tags: tags,
            coverUri: coverUri || undefined,
            availableFormats: ["epub"],
            downloadOptions: [
                {
                    format: "epub",
                    label: "EPUB (Standard Ebooks)",
                    directUrl: epubUrl,
                    downloadToken: epubUrl
                }
            ]
        });
    }
    return entries;
}

async function fetchText(ctx, url) {
    const h = getHost(ctx);
    if (!h || typeof h.httpFetch !== "function") {
        throw new Error("host.httpFetch is unavailable");
    }
    const res = await h.httpFetch(url, {
        method: "GET",
        headers: {
            "Accept": "application/atom+xml, application/xml, text/xml;q=0.9",
            "User-Agent": USER_AGENT
        }
    });
    if (res.status === 404) return "";
    if (!res.ok) throw new Error("Standard Ebooks HTTP " + res.status);
    return typeof res.body === "string" ? res.body : "";
}

function toSummary(entry) {
    return {
        externalId: entry.externalId,
        title: entry.title,
        author: entry.author,
        languageCode: entry.languageCode,
        coverUri: entry.coverUri,
        availableFormats: entry.availableFormats
    };
}

globalThis.Plugin = {
    async getBookShelves(ctx) {
        const shelves = [];
        try {
            const xml = await fetchText(ctx, SE_BASE + "/feeds/opds/new-releases");
            const entries = parseOpdsEntries(xml).slice(0, 12);
            if (entries.length > 0) {
                shelves.push({
                    id: "se_new_releases",
                    title: "Новые издания — Standard Ebooks",
                    items: entries.map(toSummary)
                });
            }
        } catch (_) {}

        try {
            const xml = await fetchText(ctx, SE_BASE + "/feeds/opds/popular");
            const entries = parseOpdsEntries(xml).slice(0, 12);
            if (entries.length > 0) {
                shelves.push({
                    id: "se_popular",
                    title: "Популярная классика — Standard Ebooks",
                    items: entries.map(toSummary)
                });
            }
        } catch (_) {}

        return shelves;
    },

    async searchBooks(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const query = p.query ? String(p.query).trim() : "";
        if (!query) return { items: [], hasMore: false };

        const page = parseInt(String(p.page || 1), 10) || 1;
        const url = SE_BASE + "/feeds/opds/all?query=" + encodeURIComponent(query) + "&page=" + page;
        const xml = await fetchText(ctx, url);
        const entries = parseOpdsEntries(xml);
        const hasMore = /rel=["']next["']/i.test(xml) && entries.length > 0;
        return {
            items: entries.map(toSummary),
            nextCursor: hasMore ? String(page + 1) : undefined,
            hasMore: hasMore
        };
    },

    async getBookDetail(ctx, params) {
        const externalId = params && params.externalId ? String(params.externalId).trim() : "";
        if (!externalId) return null;

        const queryHint = externalId.replace(/_/g, " ");
        const xml = await fetchText(ctx, SE_BASE + "/feeds/opds/all?query=" + encodeURIComponent(queryHint));
        const entries = parseOpdsEntries(xml);
        const found = entries.find(function (e) { return e.externalId === externalId; }) || entries[0];
        return found || null;
    },

    async resolveBookDownload(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const externalId = p.externalId ? String(p.externalId).trim() : "";
        const token = p.downloadToken ? String(p.downloadToken).trim() : "";
        let url = token.indexOf("https://") === 0 ? token : "";

        if (!url) {
            const detail = await globalThis.Plugin.getBookDetail(ctx, { externalId: externalId });
            if (!detail || !detail.downloadOptions || detail.downloadOptions.length === 0) {
                throw new Error("EPUB link not found on Standard Ebooks");
            }
            url = detail.downloadOptions[0].directUrl || detail.downloadOptions[0].downloadToken || "";
        }
        if (!url) throw new Error("Missing EPUB URL");
        const safeName = (externalId || "standardebook").replace(/[^\w.-]+/g, "_") + ".epub";
        return {
            url: url,
            format: "epub",
            fileName: safeName,
            headers: { "User-Agent": USER_AGENT }
        };
    }
};
