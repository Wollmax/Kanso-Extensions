"use strict";

const PI_BASE = "https://api.podcastindex.org/api/1.0";
const ITUNES_BASE = "https://itunes.apple.com/search";
const USER_AGENT = "Kanso/3.9 (PodcastIndex Plugin)";
const MAX_ITEMS = 100;

const episodeCache = Object.create(null);

function getCredentials() {
    const rawKey = host.kvGet("apiKey");
    const rawSecret = host.kvGet("apiSecret");
    const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
    const apiSecret = typeof rawSecret === "string" ? rawSecret.trim() : "";
    if (!apiKey || !apiSecret) return null;
    return { apiKey: apiKey, apiSecret: apiSecret };
}

function buildAuthHeaders(creds) {
    const authDate = String(Math.floor(Date.now() / 1000));
    const authHash = host.sha1(creds.apiKey + creds.apiSecret + authDate);
    return {
        "X-Auth-Key": creds.apiKey,
        "X-Auth-Date": authDate,
        "Authorization": authHash,
        "User-Agent": USER_AGENT,
        "Accept": "application/json"
    };
}

function httpsOrNull(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function parseDurationMs(raw) {
    const n = typeof raw === "number" ? raw : parseInt(String(raw || 0), 10);
    return isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
}

function stripHtml(raw) {
    if (typeof raw !== "string" || !raw) return null;
    const text = raw
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>/gi, "\n\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    return text || null;
}

async function piFetch(path, creds) {
    const res = await host.httpFetch(PI_BASE + path, {
        method: "GET",
        headers: buildAuthHeaders(creds)
    });
    if (res.status === 401 || res.status === 403) {
        const err = new Error("Podcast Index unauthorized (HTTP " + res.status + ")");
        err.isAuthError = true;
        throw err;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("Podcast Index HTTP " + res.status);
    const body = typeof res.body === "string" ? res.body.trim() : "";
    if (!body) return null;
    return JSON.parse(body);
}

async function searchItunesFallback(query, limit, language) {
    let url = ITUNES_BASE + "?media=podcast&entity=podcast&limit=" + encodeURIComponent(String(limit))
        + "&term=" + encodeURIComponent(query);
    if (language) {
        const country = language.toLowerCase().startsWith("ru") ? "RU" : "US";
        url += "&country=" + country;
    }
    const res = await host.httpFetch(url, {
        method: "GET",
        headers: {
            "Accept": "application/json",
            "User-Agent": USER_AGENT
        }
    });
    if (!res.ok) throw new Error("iTunes fallback HTTP " + res.status);
    const data = JSON.parse(res.body || "{}");
    const results = Array.isArray(data.results) ? data.results : [];
    const items = [];
    for (let i = 0; i < results.length && items.length < MAX_ITEMS; i++) {
        const r = results[i];
        if (!r || !r.collectionName) continue;
        items.push({
            externalId: r.collectionId ? ("itunes:" + r.collectionId) : String(r.feedUrl || i),
            title: String(r.collectionName).trim(),
            author: typeof r.artistName === "string" ? r.artistName.trim() : null,
            feedUrl: httpsOrNull(r.feedUrl),
            coverUri: httpsOrNull(r.artworkUrl600 || r.artworkUrl100),
            episodeCount: typeof r.trackCount === "number" ? r.trackCount : null
        });
    }
    return { items: items, hasMore: false };
}

function mapPiFeed(feed) {
    if (!feed || feed.id === undefined || feed.id === null || !feed.title) return null;
    return {
        externalId: String(feed.id),
        title: String(feed.title).trim(),
        author: typeof feed.author === "string" && feed.author.trim() ? feed.author.trim() : null,
        description: stripHtml(feed.description),
        feedUrl: httpsOrNull(feed.url || feed.originalUrl),
        coverUri: httpsOrNull(feed.artwork || feed.image),
        languageCode: typeof feed.language === "string" && feed.language.trim() ? feed.language.trim() : null,
        episodeCount: typeof feed.episodeCount === "number" ? feed.episodeCount : null
    };
}

function extractTranscriptInfo(ep) {
    if (!ep || typeof ep !== "object") return { url: null, mime: null };
    if (Array.isArray(ep.transcripts) && ep.transcripts.length > 0) {
        const first = ep.transcripts[0];
        if (first && first.url) {
            return {
                url: httpsOrNull(first.url),
                mime: typeof first.type === "string" ? first.type.trim() : null
            };
        }
    }
    return {
        url: httpsOrNull(ep.transcriptUrl),
        mime: typeof ep.transcriptType === "string" ? ep.transcriptType.trim() : null
    };
}

function cacheEpisode(ep) {
    if (!ep || ep.id === undefined || ep.id === null) return;
    const tr = extractTranscriptInfo(ep);
    episodeCache[String(ep.id)] = {
        enclosureUrl: httpsOrNull(ep.enclosureUrl),
        enclosureType: typeof ep.enclosureType === "string" ? ep.enclosureType : null,
        transcriptUrl: tr.url,
        transcriptMime: tr.mime
    };
}

function mapPiEpisode(ep) {
    if (!ep || ep.id === undefined || ep.id === null || !ep.title) return null;
    cacheEpisode(ep);
    const tr = extractTranscriptInfo(ep);
    const pubSec = typeof ep.datePublished === "number" ? ep.datePublished : null;
    return {
        episodeId: String(ep.id),
        title: String(ep.title).trim(),
        description: stripHtml(ep.description),
        durationMs: parseDurationMs(ep.duration),
        publishedAtEpochMs: pubSec && pubSec > 0 ? pubSec * 1000 : null,
        coverUri: httpsOrNull(ep.image || ep.feedImage),
        chaptersUrl: httpsOrNull(ep.chaptersUrl),
        transcriptUrl: tr.url,
        transcriptMimeType: tr.mime,
        seasonNumber: typeof ep.season === "number" && ep.season > 0 ? ep.season : null,
        episodeNumber: typeof ep.episode === "number" && ep.episode > 0 ? ep.episode : null
    };
}

globalThis.Plugin = {
    async testConnection() {
        const creds = getCredentials();
        if (!creds) {
            const fallback = await searchItunesFallback("technology", 1, null);
            return {
                ok: fallback.items.length > 0,
                serverName: "iTunes Fallback",
                serverVersion: "no-key",
                message: "No Podcast Index keys set; using iTunes Search fallback"
            };
        }
        try {
            const data = await piFetch("/recent/feeds?max=1", creds);
            return {
                ok: !!(data && data.status === "true"),
                serverName: "Podcast Index",
                serverVersion: "v1.0",
                message: "Connected with signed API credentials"
            };
        } catch (err) {
            if (err && err.isAuthError) {
                return {
                    ok: false,
                    serverName: "Podcast Index",
                    message: err.message
                };
            }
            throw err;
        }
    },

    async getHomeShelves() {
        const creds = getCredentials();
        if (!creds) return [];
        const data = await piFetch("/podcasts/trending?max=20", creds);
        const feeds = data && Array.isArray(data.feeds) ? data.feeds : [];
        const items = [];
        for (let i = 0; i < feeds.length && items.length < MAX_ITEMS; i++) {
            const f = feeds[i];
            if (!f || !f.id || !f.title) continue;
            items.push({
                externalId: String(f.id),
                title: String(f.title).trim(),
                author: typeof f.author === "string" ? f.author.trim() : null,
                coverUri: httpsOrNull(f.artwork || f.image),
                languageCode: typeof f.language === "string" ? f.language.trim() : null,
                kind: "PODCAST_SHOW"
            });
        }
        if (items.length === 0) return [];
        return [{ id: "pi_trending", title: "Trending Podcasts", items: items }];
    },

    async searchPodcasts(query, opts) {
        const q = typeof query === "string" ? query.trim() : "";
        if (!q) return { items: [], hasMore: false };
        const options = opts && typeof opts === "object" ? opts : {};
        const limit = Math.max(1, Math.min(typeof options.limit === "number" ? Math.floor(options.limit) : 25, MAX_ITEMS));
        const language = typeof options.language === "string" && options.language.trim() ? options.language.trim() : null;
        const creds = getCredentials();

        if (!creds) {
            return searchItunesFallback(q, limit, language);
        }

        try {
            let data;
            if (/^itunes:\d+$/i.test(q)) {
                const itunesId = q.split(":")[1];
                data = await piFetch("/podcasts/byitunesid?id=" + encodeURIComponent(itunesId), creds);
                const single = data && data.feed ? mapPiFeed(data.feed) : null;
                return { items: single ? [single] : [], hasMore: false };
            }
            data = await piFetch("/search/byterm?q=" + encodeURIComponent(q) + "&max=" + limit, creds);
            const feeds = data && Array.isArray(data.feeds) ? data.feeds : [];
            const items = [];
            for (let i = 0; i < feeds.length && items.length < MAX_ITEMS; i++) {
                const mapped = mapPiFeed(feeds[i]);
                if (mapped) items.push(mapped);
            }
            return { items: items, hasMore: false };
        } catch (err) {
            if (err && err.isAuthError) {
                host.log("WARN", "Podcast Index auth failed; falling back to iTunes Search");
                return searchItunesFallback(q, limit, language);
            }
            throw err;
        }
    },

    async getPodcastEpisodes(externalId, opts) {
        const rawId = String(externalId || "").trim();
        if (!rawId) return { items: [], hasMore: false };
        const creds = getCredentials();
        if (!creds) return { items: [], hasMore: false };

        const options = opts && typeof opts === "object" ? opts : {};
        const limit = Math.max(1, Math.min(typeof options.limit === "number" ? Math.floor(options.limit) : 50, MAX_ITEMS));

        let path;
        if (/^itunes:\d+$/i.test(rawId)) {
            path = "/episodes/byitunesid?id=" + encodeURIComponent(rawId.split(":")[1]) + "&max=" + limit;
        } else if (/^https:\/\//i.test(rawId)) {
            path = "/episodes/byfeedurl?url=" + encodeURIComponent(rawId) + "&max=" + limit;
        } else {
            path = "/episodes/byfeedid?id=" + encodeURIComponent(rawId) + "&max=" + limit;
        }

        const data = await piFetch(path, creds);
        const episodes = data && Array.isArray(data.items) ? data.items : [];
        const mapped = [];
        for (let i = 0; i < episodes.length && mapped.length < MAX_ITEMS; i++) {
            const ep = mapPiEpisode(episodes[i]);
            if (ep) mapped.push(ep);
        }
        if (options.sort && String(options.sort).toLowerCase() === "oldest") {
            mapped.reverse();
        }
        return { items: mapped, hasMore: false };
    },

    async getTranscript(externalId, episodeId) {
        const epId = String(episodeId || externalId || "").trim();
        if (!epId) return null;
        const cached = episodeCache[epId];
        if (cached && cached.transcriptUrl) {
            return {
                format: cached.transcriptMime || "text/vtt",
                url: cached.transcriptUrl
            };
        }
        const creds = getCredentials();
        if (!creds) return null;
        const data = await piFetch("/episodes/byid?id=" + encodeURIComponent(epId), creds);
        const ep = data && data.episode ? data.episode : null;
        if (!ep) return null;
        cacheEpisode(ep);
        const tr = extractTranscriptInfo(ep);
        if (!tr.url) return null;
        return {
            format: tr.mime || "text/vtt",
            url: tr.url
        };
    },

    async resolvePodcastStream(externalId, episodeId) {
        const epId = String(episodeId || externalId || "").trim();
        if (!epId) throw new Error("Missing podcast episode id");
        const cached = episodeCache[epId];
        if (cached && cached.enclosureUrl) {
            return {
                url: cached.enclosureUrl,
                streamType: /\.m3u8(?:$|\?)/i.test(cached.enclosureUrl) ? "HLS" : "PROGRESSIVE"
            };
        }
        const creds = getCredentials();
        if (!creds) throw new Error("Podcast Index API keys required to resolve episode by id");
        const data = await piFetch("/episodes/byid?id=" + encodeURIComponent(epId), creds);
        const ep = data && data.episode ? data.episode : null;
        if (!ep) throw new Error("Podcast episode not found: " + epId);
        cacheEpisode(ep);
        const url = httpsOrNull(ep.enclosureUrl);
        if (!url) throw new Error("Episode has no valid HTTPS enclosure URL");
        return {
            url: url,
            streamType: /\.m3u8(?:$|\?)/i.test(url) ? "HLS" : "PROGRESSIVE"
        };
    }
};
