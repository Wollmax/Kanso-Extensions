"use strict";

const USER_AGENT = "Kanso/5.0 (Calibre-Web OPDS Plugin)";
const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
        let code = str.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
        } else if (code < 0xD800 || code >= 0xE000) {
            out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
        } else {
            i++;
            code = 0x10000 + (((code & 0x3FF) << 10) | (str.charCodeAt(i) & 0x3FF));
            out.push(
                0xF0 | (code >> 18),
                0x80 | ((code >> 12) & 0x3F),
                0x80 | ((code >> 6) & 0x3F),
                0x80 | (code & 0x3F)
            );
        }
    }
    return out;
}

function base64Encode(str) {
    const bytes = utf8Bytes(String(str || ""));
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
        const b1 = bytes[i];
        const b2 = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const b3 = i + 2 < bytes.length ? bytes[i + 2] : 0;
        out += B64_CHARS[b1 >> 2];
        out += B64_CHARS[((b1 & 3) << 4) | (b2 >> 4)];
        out += i + 1 < bytes.length ? B64_CHARS[((b2 & 15) << 2) | (b3 >> 6)] : "=";
        out += i + 2 < bytes.length ? B64_CHARS[b3 & 63] : "=";
    }
    return out;
}

function getHost(ctx) {
    return (ctx && ctx.host) || (typeof host !== "undefined" ? host : null);
}

function getSetting(ctx, key) {
    const h = getHost(ctx);
    if (!h || typeof h.kvGet !== "function") return "";
    const val = h.kvGet(key);
    return typeof val === "string" ? val.trim() : "";
}

function getConfig(ctx) {
    const serverUrl = getSetting(ctx, "serverUrl").replace(/\/+$/, "");
    if (!serverUrl) {
        throw new Error("OPDS serverUrl is not configured");
    }
    const username = getSetting(ctx, "username");
    const password = getSetting(ctx, "password");
    const headers = {
        "Accept": "application/atom+xml, application/xml, text/xml;q=0.9",
        "User-Agent": USER_AGENT
    };
    if (username && password) {
        headers["Authorization"] = "Basic " + base64Encode(username + ":" + password);
    }
    return { serverUrl: serverUrl, headers: headers };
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
        .replace(/&#x27;/gi, "'");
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

function extractOrigin(url) {
    const m = String(url).match(/^(https?:\/\/[^/?#]+)/i);
    return m ? m[1] : String(url);
}

function resolveUrl(baseUrl, href) {
    if (!href) return "";
    const clean = decodeXmlEntities(String(href).trim());
    if (clean.indexOf("https://") === 0 || clean.indexOf("http://") === 0) return clean;
    if (clean.indexOf("/") === 0) return extractOrigin(baseUrl) + clean;
    return baseUrl.replace(/\/+$/, "") + "/" + clean;
}

function mapMimeToFormat(type) {
    const t = String(type || "").toLowerCase();
    if (t.indexOf("epub") !== -1) return "epub";
    if (t.indexOf("fictionbook") !== -1 || t.indexOf("fb2") !== -1) return "fb2";
    if (t.indexOf("text/plain") !== -1) return "txt";
    return null;
}

function parseEntries(xml, baseUrl) {
    const entries = [];
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let match;
    while ((match = entryRe.exec(xml)) !== null) {
        const block = match[1];
        const rawId = extractTagText(block, "id");
        const title = extractTagText(block, "title");
        if (!title) continue;

        const authors = [];
        const authorRe = /<author\b[^>]*>([\s\S]*?)<\/author>/gi;
        let am;
        while ((am = authorRe.exec(block)) !== null) {
            const name = extractTagText(am[1], "name");
            if (name) authors.push(name);
        }

        const summary = extractTagText(block, "summary") || extractTagText(block, "content");
        const lang = extractTagText(block, "dcterms:language") || undefined;

        let coverUri = undefined;
        const options = [];
        const available = [];
        const linkRe = /<link\b([^>]*)\/?>/gi;
        let lm;
        while ((lm = linkRe.exec(block)) !== null) {
            const attrs = lm[1];
            const rel = extractAttr(attrs, "rel").toLowerCase();
            const type = extractAttr(attrs, "type");
            const href = extractAttr(attrs, "href");
            if (!href) continue;

            if (!coverUri && (rel === "http://opds-spec.org/image" || rel === "http://opds-spec.org/image/thumbnail")) {
                coverUri = resolveUrl(baseUrl, href);
            }
            if (rel.indexOf("acquisition") !== -1) {
                const fmt = mapMimeToFormat(type);
                if (fmt) {
                    const resolved = resolveUrl(baseUrl, href);
                    if (available.indexOf(fmt) === -1) available.push(fmt);
                    options.push({
                        format: fmt,
                        label: fmt.toUpperCase(),
                        directUrl: resolved,
                        downloadToken: resolved
                    });
                }
            }
        }

        if (options.length === 0) continue;
        const id = rawId || title;
        entries.push({
            externalId: id,
            title: title,
            author: authors.length > 0 ? authors.join(", ") : null,
            description: summary || undefined,
            languageCode: lang,
            coverUri: coverUri,
            availableFormats: available,
            downloadOptions: options
        });
    }
    return entries;
}

async function fetchXml(ctx, url, headers) {
    const h = getHost(ctx);
    if (!h || typeof h.httpFetch !== "function") {
        throw new Error("host.httpFetch is unavailable");
    }
    const res = await h.httpFetch(url, { method: "GET", headers: headers });
    if (res.status === 404) return "";
    if (!res.ok) throw new Error("OPDS HTTP " + res.status);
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
    async testConnection(ctx) {
        const cfg = getConfig(ctx);
        const xml = await fetchXml(ctx, cfg.serverUrl, cfg.headers);
        const ok = xml.indexOf("<feed") !== -1;
        return {
            ok: ok,
            serverName: extractTagText(xml, "title") || "OPDS Server",
            serverVersion: "OPDS 1.2",
            message: ok ? "Connected to OPDS catalog" : "Response is not an Atom OPDS feed"
        };
    },

    async getBookShelves(ctx) {
        const cfg = getConfig(ctx);
        const xml = await fetchXml(ctx, cfg.serverUrl, cfg.headers);
        const entries = parseEntries(xml, cfg.serverUrl).slice(0, 16);
        if (entries.length === 0) return [];
        const feedTitle = extractTagText(xml, "title") || "OPDS Каталог";
        return [
            {
                id: "opds_root",
                title: feedTitle,
                items: entries.map(toSummary)
            }
        ];
    },

    async searchBooks(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const query = p.query ? String(p.query).trim() : "";
        if (!query) return { items: [], hasMore: false };

        const cfg = getConfig(ctx);
        const rootXml = await fetchXml(ctx, cfg.serverUrl, cfg.headers);
        let searchUrl = "";
        const linkRe = /<link\b([^>]*)\/?>/gi;
        let lm;
        while ((lm = linkRe.exec(rootXml)) !== null) {
            const rel = extractAttr(lm[1], "rel").toLowerCase();
            if (rel === "search") {
                const href = extractAttr(lm[1], "href");
                if (href) {
                    const resolved = resolveUrl(cfg.serverUrl, href);
                    if (resolved.indexOf("{searchTerms}") !== -1) {
                        searchUrl = resolved.replace("{searchTerms}", encodeURIComponent(query));
                    } else {
                        searchUrl = resolved + (resolved.indexOf("?") === -1 ? "?" : "&") + "query=" + encodeURIComponent(query);
                    }
                    break;
                }
            }
        }
        if (!searchUrl) {
            searchUrl = cfg.serverUrl + "/search/" + encodeURIComponent(query);
        }
        const xml = await fetchXml(ctx, searchUrl, cfg.headers);
        const entries = parseEntries(xml, cfg.serverUrl);
        return { items: entries.map(toSummary), hasMore: false };
    },

    async getBookDetail(ctx, params) {
        const externalId = params && params.externalId ? String(params.externalId).trim() : "";
        if (!externalId) return null;
        const cfg = getConfig(ctx);
        const rootXml = await fetchXml(ctx, cfg.serverUrl, cfg.headers);
        const found = parseEntries(rootXml, cfg.serverUrl).find(function (e) { return e.externalId === externalId; });
        return found || null;
    },

    async resolveBookDownload(ctx, params) {
        const p = params && typeof params === "object" ? params : {};
        const requestedFormat = p.format ? String(p.format).trim().toLowerCase() : "epub";
        const token = p.downloadToken ? String(p.downloadToken).trim() : "";
        const cfg = getConfig(ctx);
        if (!token) throw new Error("Missing OPDS download URL token");
        const downloadHeaders = { "User-Agent": USER_AGENT };
        if (cfg.headers["Authorization"]) {
            downloadHeaders["Authorization"] = cfg.headers["Authorization"];
        }
        const fileName = "book." + requestedFormat;
        return {
            url: token,
            format: requestedFormat,
            fileName: fileName,
            headers: downloadHeaders
        };
    }
};
