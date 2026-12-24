"use strict";

const USER_AGENT = "Kanso/3.9 (Audiobookshelf Plugin)";
const MAX_ITEMS = 100;

function getServerConfig() {
    const rawUrl = host.kvGet("serverUrl");
    const token = host.kvGet("apiToken");
    const baseUrl = typeof rawUrl === "string" ? rawUrl.trim().replace(/\/+$/, "") : "";
    const apiToken = typeof token === "string" ? token.trim() : "";
    if (!baseUrl) {
        throw new Error("Audiobookshelf serverUrl is not configured");
    }
    if (!apiToken) {
        throw new Error("Audiobookshelf apiToken is not configured");
    }
    return { baseUrl: baseUrl, apiToken: apiToken };
}

function authHeaders(apiToken) {
    return {
        "Authorization": "Bearer " + apiToken,
        "Accept": "application/json",
        "User-Agent": USER_AGENT
    };
}

function buildCoverUrl(baseUrl, itemId, hasCover) {
    if (!itemId || hasCover === false) return null;
    // Never append Bearer token to cover URLs.
    return baseUrl + "/api/items/" + encodeURIComponent(String(itemId)) + "/cover";
}

function joinAuthors(meta) {
    if (!meta || typeof meta !== "object") return null;
    if (typeof meta.authorName === "string" && meta.authorName.trim()) return meta.authorName.trim();
    if (Array.isArray(meta.authors) && meta.authors.length > 0) {
        const names = meta.authors
            .map(function (a) { return typeof a === "string" ? a.trim() : (a && a.name ? String(a.name).trim() : ""); })
            .filter(Boolean);
        if (names.length > 0) return names.join(", ");
    }
    if (typeof meta.author === "string" && meta.author.trim()) return meta.author.trim();
    return null;
}

function joinNarrators(meta) {
    if (!meta || typeof meta !== "object") return null;
    if (typeof meta.narratorName === "string" && meta.narratorName.trim()) return meta.narratorName.trim();
    if (Array.isArray(meta.narrators) && meta.narrators.length > 0) {
        const names = meta.narrators
            .map(function (n) { return typeof n === "string" ? n.trim() : (n && n.name ? String(n.name).trim() : ""); })
            .filter(Boolean);
        if (names.length > 0) return names.join(", ");
    }
    return null;
}

function extractSeries(meta) {
    if (!meta || typeof meta !== "object") return { name: null, index: null };
    if (Array.isArray(meta.series) && meta.series.length > 0) {
        const s = meta.series[0];
        if (s && s.name) {
            const idx = s.sequence !== undefined && s.sequence !== null ? parseFloat(String(s.sequence)) : NaN;
            return { name: String(s.name).trim(), index: isFinite(idx) ? idx : null };
        }
    }
    if (typeof meta.seriesName === "string" && meta.seriesName.trim()) {
        const m = meta.seriesName.trim().match(/^(.*?)\s*#\s*(\d+(?:\.\d+)?)$/);
        if (m) {
            return { name: m[1].trim(), index: parseFloat(m[2]) };
        }
        return { name: meta.seriesName.trim(), index: null };
    }
    return { name: null, index: null };
}

function parseYear(raw) {
    if (raw === null || raw === undefined) return null;
    const m = String(raw).match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
    return m ? parseInt(m[1], 10) : null;
}

function secToMs(sec) {
    const n = typeof sec === "number" ? sec : parseFloat(String(sec || 0));
    return isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
}

async function absFetch(path, options) {
    const cfg = getServerConfig();
    const opts = options || {};
    const headers = authHeaders(cfg.apiToken);
    if (opts.body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    const res = await host.httpFetch(cfg.baseUrl + path, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    if (res.status === 401 || res.status === 403) {
        throw new Error("Audiobookshelf authentication failed (HTTP " + res.status + ")");
    }
    if (res.status === 404) {
        if (opts.allowNotFound) return null;
        throw new Error("Audiobookshelf resource not found (HTTP 404)");
    }
    if (!res.ok) {
        throw new Error("Audiobookshelf HTTP " + res.status);
    }
    const body = typeof res.body === "string" ? res.body.trim() : "";
    if (!body) return {};
    return JSON.parse(body);
}

function mapLibraryItemToBookSummary(baseUrl, item) {
    if (!item || !item.id) return null;
    const media = item.media || {};
    const meta = media.metadata || {};
    const seriesInfo = extractSeries(meta);
    const hasCover = meta.coverPath !== null && meta.coverPath !== undefined
        ? Boolean(meta.coverPath)
        : (media.coverPath !== null && media.coverPath !== undefined ? Boolean(media.coverPath) : true);
    const durationMs = secToMs(media.duration || item.duration || 0);
    return {
        externalId: String(item.id),
        title: String(meta.title || item.name || item.id).trim(),
        author: joinAuthors(meta),
        narrator: joinNarrators(meta),
        series: seriesInfo.name,
        seriesIndex: seriesInfo.index,
        durationMs: durationMs,
        coverUri: buildCoverUrl(baseUrl, item.id, hasCover),
        languageCode: typeof meta.language === "string" && meta.language.trim() ? meta.language.trim() : null,
        releaseYear: parseYear(meta.publishedYear || meta.publishedDate),
        kind: item.mediaType === "podcast" ? "PODCAST_SHOW" : "AUDIOBOOK"
    };
}

function mapLibraryItemToPodcastSummary(baseUrl, item) {
    if (!item || !item.id) return null;
    const media = item.media || {};
    const meta = media.metadata || {};
    const hasCover = Boolean(media.coverPath || meta.coverPath || meta.imageUrl);
    return {
        externalId: String(item.id),
        title: String(meta.title || item.id).trim(),
        author: typeof meta.author === "string" && meta.author.trim() ? meta.author.trim() : null,
        description: typeof meta.description === "string" && meta.description.trim() ? meta.description.trim() : null,
        feedUrl: typeof meta.feedUrl === "string" && meta.feedUrl.trim() ? meta.feedUrl.trim() : null,
        coverUri: buildCoverUrl(baseUrl, item.id, hasCover),
        languageCode: typeof meta.language === "string" && meta.language.trim() ? meta.language.trim() : null,
        episodeCount: Array.isArray(media.episodes)
            ? media.episodes.length
            : (typeof media.numEpisodes === "number" ? media.numEpisodes : null)
    };
}

async function resolveLibraryId(requestedId, mediaType) {
    if (requestedId && String(requestedId).trim()) return String(requestedId).trim();
    const defaultLib = host.kvGet("defaultLibraryId");
    if (mediaType === "book" && typeof defaultLib === "string" && defaultLib.trim()) {
        return defaultLib.trim();
    }
    const data = await absFetch("/api/libraries");
    const libs = data && Array.isArray(data.libraries) ? data.libraries : [];
    for (let i = 0; i < libs.length; i++) {
        if (!mediaType || libs[i].mediaType === mediaType) {
            return String(libs[i].id);
        }
    }
    return libs.length > 0 ? String(libs[0].id) : null;
}

function resolveAbsoluteUrl(baseUrl, rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return baseUrl + (trimmed.startsWith("/") ? trimmed : ("/" + trimmed));
}

globalThis.Plugin = {
    async testConnection() {
        const me = await absFetch("/api/me");
        let version = null;
        try {
            const status = await absFetch("/status", { allowNotFound: true });
            if (status && status.serverVersion) version = String(status.serverVersion);
        } catch (_) {
            // /status is optional on some reverse proxy setups.
        }
        return {
            ok: !!(me && (me.id || me.username)),
            serverName: "Audiobookshelf",
            serverVersion: version,
            username: me && me.username ? String(me.username) : null,
            message: "Connected"
        };
    },

    async listLibraries() {
        const data = await absFetch("/api/libraries");
        const libs = data && Array.isArray(data.libraries) ? data.libraries : [];
        return libs.slice(0, MAX_ITEMS).map(function (lib) {
            return {
                id: String(lib.id),
                name: String(lib.name || lib.id),
                mediaType: lib.mediaType === "podcast" ? "PODCAST_SHOW" : "AUDIOBOOK",
                itemCount: typeof lib.stats === "object" && lib.stats && typeof lib.stats.totalItems === "number"
                    ? lib.stats.totalItems
                    : null
            };
        });
    },

    async getHomeShelves(libraryId) {
        const cfg = getServerConfig();
        const libId = await resolveLibraryId(libraryId, "book");
        if (!libId) return [];
        const rawShelves = await absFetch("/api/libraries/" + encodeURIComponent(libId) + "/personalized");
        const shelvesList = Array.isArray(rawShelves) ? rawShelves : (rawShelves.shelves || []);
        const out = [];
        for (let i = 0; i < shelvesList.length && out.length < MAX_ITEMS; i++) {
            const shelf = shelvesList[i];
            if (!shelf) continue;
            const entities = Array.isArray(shelf.entities) ? shelf.entities : [];
            const items = [];
            for (let j = 0; j < entities.length && items.length < MAX_ITEMS; j++) {
                const s = mapLibraryItemToBookSummary(cfg.baseUrl, entities[j]);
                if (s) items.push(s);
            }
            if (items.length > 0) {
                out.push({
                    id: String(shelf.id || ("shelf_" + i)),
                    title: String(shelf.label || shelf.id || "Shelf"),
                    items: items
                });
            }
        }
        return out;
    },

    async searchAudiobooks(query, opts) {
        const q = typeof query === "string" ? query.trim() : "";
        if (!q) return { items: [], hasMore: false };
        const cfg = getServerConfig();
        const options = opts && typeof opts === "object" ? opts : {};
        const libId = await resolveLibraryId(options.libraryId, "book");
        if (!libId) return { items: [], hasMore: false };
        const limit = Math.max(1, Math.min(typeof options.limit === "number" ? Math.floor(options.limit) : 25, MAX_ITEMS));
        const data = await absFetch(
            "/api/libraries/" + encodeURIComponent(libId) + "/search?q=" + encodeURIComponent(q) + "&limit=" + limit
        );
        const books = data && Array.isArray(data.book) ? data.book : [];
        const items = [];
        for (let i = 0; i < books.length && items.length < MAX_ITEMS; i++) {
            const itemObj = books[i] && books[i].libraryItem ? books[i].libraryItem : books[i];
            const summary = mapLibraryItemToBookSummary(cfg.baseUrl, itemObj);
            if (summary) items.push(summary);
        }
        return { items: items, hasMore: false };
    },

    async getSeries(seriesId, opts) {
        const id = String(seriesId || "").trim();
        if (!id) return null;
        const cfg = getServerConfig();
        const libId = await resolveLibraryId(opts && opts.libraryId, "book");
        if (!libId) return null;
        const seriesData = await absFetch(
            "/api/libraries/" + encodeURIComponent(libId) + "/series/" + encodeURIComponent(id),
            { allowNotFound: true }
        );
        if (!seriesData) return null;
        const rawItems = Array.isArray(seriesData.books)
            ? seriesData.books
            : (Array.isArray(seriesData.items) ? seriesData.items : []);
        const books = [];
        for (let i = 0; i < rawItems.length && books.length < MAX_ITEMS; i++) {
            const s = mapLibraryItemToBookSummary(cfg.baseUrl, rawItems[i]);
            if (s) books.push(s);
        }
        return {
            id: String(seriesData.id || id),
            name: String(seriesData.name || id),
            description: typeof seriesData.description === "string" ? seriesData.description : null,
            books: books
        };
    },

    async getAuthorOrNarrator(creatorId, opts) {
        const id = String(creatorId || "").trim();
        if (!id) return null;
        const cfg = getServerConfig();
        const data = await absFetch("/api/authors/" + encodeURIComponent(id) + "?include=items", { allowNotFound: true });
        if (!data) return null;
        const rawItems = Array.isArray(data.libraryItems) ? data.libraryItems : [];
        const books = [];
        for (let i = 0; i < rawItems.length && books.length < MAX_ITEMS; i++) {
            const s = mapLibraryItemToBookSummary(cfg.baseUrl, rawItems[i]);
            if (s) books.push(s);
        }
        return {
            id: String(data.id || id),
            name: String(data.name || id),
            role: (opts && opts.role) || "author",
            bio: typeof data.description === "string" ? data.description : null,
            imageUrl: data.imagePath ? (cfg.baseUrl + "/api/authors/" + encodeURIComponent(id) + "/image") : null,
            books: books
        };
    },

    async getAudiobookDetail(externalId) {
        const id = String(externalId || "").trim();
        if (!id) return null;
        const cfg = getServerConfig();
        const item = await absFetch("/api/items/" + encodeURIComponent(id) + "?expanded=1", { allowNotFound: true });
        if (!item) return null;
        const summary = mapLibraryItemToBookSummary(cfg.baseUrl, item);
        if (!summary) return null;
        const media = item.media || {};
        const meta = media.metadata || {};
        const rawTracks = Array.isArray(media.tracks) ? media.tracks : [];
        const parts = rawTracks.slice(0, 1000).map(function (t, idx) {
            return {
                partId: String(t.ino !== undefined ? t.ino : (t.index !== undefined ? t.index : idx)),
                title: String(t.title || (t.metadata && t.metadata.filename) || ("Part " + (idx + 1))),
                unitIndex: typeof t.index === "number" ? t.index : idx,
                durationMs: secToMs(t.duration),
                mimeType: typeof t.mimeType === "string" ? t.mimeType : null,
                codec: typeof t.codec === "string" ? t.codec.toUpperCase() : null,
                bitrateKbps: typeof t.bitRate === "number" ? Math.round(t.bitRate / 1000) : null,
                fileSizeBytes: t.metadata && typeof t.metadata.size === "number" ? t.metadata.size : null
            };
        });
        const rawChapters = Array.isArray(media.chapters) ? media.chapters : [];
        const chapters = rawChapters.slice(0, 2000).map(function (ch, idx) {
            return {
                title: String(ch.title || ("Chapter " + (idx + 1))),
                startMs: secToMs(ch.start),
                endMs: secToMs(ch.end)
            };
        });
        return {
            externalId: summary.externalId,
            title: summary.title,
            author: summary.author,
            narrator: summary.narrator,
            series: summary.series,
            seriesIndex: summary.seriesIndex,
            durationMs: summary.durationMs,
            coverUri: summary.coverUri,
            languageCode: summary.languageCode,
            releaseYear: summary.releaseYear,
            kind: "AUDIOBOOK",
            description: typeof meta.description === "string" ? meta.description.trim() : null,
            isbn: typeof meta.isbn === "string" ? meta.isbn.trim() : null,
            parts: parts,
            chapters: chapters
        };
    },

    async getChapters(externalId) {
        const id = String(externalId || "").trim();
        if (!id) return [];
        const item = await absFetch("/api/items/" + encodeURIComponent(id) + "?expanded=1", { allowNotFound: true });
        const rawChapters = item && item.media && Array.isArray(item.media.chapters) ? item.media.chapters : [];
        return rawChapters.slice(0, 2000).map(function (ch, idx) {
            return {
                title: String(ch.title || ("Chapter " + (idx + 1))),
                startMs: secToMs(ch.start),
                endMs: secToMs(ch.end)
            };
        });
    },

    async resolveAudiobookStream(externalId, partId) {
        const id = String(externalId || "").trim();
        if (!id) throw new Error("Missing Audiobookshelf item id");
        const cfg = getServerConfig();
        const session = await absFetch("/api/items/" + encodeURIComponent(id) + "/play", {
            method: "POST",
            body: {
                deviceInfo: { clientName: "Kanso" },
                forceDirectPlay: true,
                supportedMimeTypes: ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/flac", "audio/webm"]
            }
        });
        const tracks = session && Array.isArray(session.audioTracks) ? session.audioTracks : [];
        let chosen = null;
        const targetPart = partId !== undefined && partId !== null ? String(partId) : "";
        if (targetPart) {
            for (let i = 0; i < tracks.length; i++) {
                const t = tracks[i];
                if (t && (String(t.ino) === targetPart || String(t.index) === targetPart)) {
                    chosen = t;
                    break;
                }
            }
        }
        if (!chosen && tracks.length > 0) chosen = tracks[0];

        let streamUrl = chosen ? resolveAbsoluteUrl(cfg.baseUrl, chosen.contentUrl) : null;
        if (!streamUrl && targetPart) {
            streamUrl = cfg.baseUrl + "/api/items/" + encodeURIComponent(id) + "/file/" + encodeURIComponent(targetPart);
        }
        if (!streamUrl) {
            throw new Error("Audiobookshelf play session returned no audio URL");
        }
        const isHls = /\.m3u8(?:$|\?)/i.test(streamUrl) || (chosen && chosen.mimeType === "application/vnd.apple.mpegurl");
        return {
            url: streamUrl,
            headers: { "Authorization": "Bearer " + cfg.apiToken },
            streamType: isHls ? "HLS" : "PROGRESSIVE",
            codec: chosen && chosen.codec ? String(chosen.codec).toUpperCase() : null,
            bitrateKbps: chosen && typeof chosen.bitRate === "number" ? Math.round(chosen.bitRate / 1000) : null
        };
    },

    async searchPodcasts(query, opts) {
        const q = typeof query === "string" ? query.trim() : "";
        if (!q) return { items: [], hasMore: false };
        const cfg = getServerConfig();
        const libId = await resolveLibraryId(opts && opts.libraryId, "podcast");
        if (!libId) return { items: [], hasMore: false };
        const limit = Math.max(1, Math.min(opts && typeof opts.limit === "number" ? Math.floor(opts.limit) : 25, MAX_ITEMS));
        const data = await absFetch(
            "/api/libraries/" + encodeURIComponent(libId) + "/search?q=" + encodeURIComponent(q) + "&limit=" + limit
        );
        const podcasts = data && Array.isArray(data.podcast) ? data.podcast : [];
        const items = [];
        for (let i = 0; i < podcasts.length && items.length < MAX_ITEMS; i++) {
            const obj = podcasts[i] && podcasts[i].libraryItem ? podcasts[i].libraryItem : podcasts[i];
            const summary = mapLibraryItemToPodcastSummary(cfg.baseUrl, obj);
            if (summary) items.push(summary);
        }
        return { items: items, hasMore: false };
    },

    async getPodcastEpisodes(externalId, opts) {
        const id = String(externalId || "").trim();
        if (!id) return { items: [], hasMore: false };
        const cfg = getServerConfig();
        const item = await absFetch("/api/items/" + encodeURIComponent(id) + "?expanded=1", { allowNotFound: true });
        const episodes = item && item.media && Array.isArray(item.media.episodes) ? item.media.episodes : [];
        const sort = opts && typeof opts.sort === "string" ? opts.sort.toLowerCase() : "newest";
        const sorted = episodes.slice().sort(function (a, b) {
            const pa = typeof a.publishedAt === "number" ? a.publishedAt : 0;
            const pb = typeof b.publishedAt === "number" ? b.publishedAt : 0;
            return sort === "oldest" ? (pa - pb) : (pb - pa);
        });
        const limit = Math.max(1, Math.min(opts && typeof opts.limit === "number" ? Math.floor(opts.limit) : 50, MAX_ITEMS));
        const offset = opts && opts.cursor ? (parseInt(String(opts.cursor), 10) || 0) : 0;
        const pageItems = sorted.slice(offset, offset + limit).map(function (ep) {
            return {
                episodeId: String(ep.id),
                title: String(ep.title || ep.id),
                description: typeof ep.description === "string" ? ep.description.trim() : null,
                durationMs: secToMs(ep.duration || (ep.audioFile && ep.audioFile.duration) || 0),
                publishedAtEpochMs: typeof ep.publishedAt === "number" ? ep.publishedAt : null,
                coverUri: buildCoverUrl(cfg.baseUrl, id, true),
                seasonNumber: ep.season ? parseInt(String(ep.season), 10) || null : null,
                episodeNumber: ep.episode ? parseInt(String(ep.episode), 10) || null : null
            };
        });
        const hasMore = offset + pageItems.length < sorted.length;
        return {
            items: pageItems,
            nextCursor: hasMore ? String(offset + pageItems.length) : null,
            hasMore: hasMore
        };
    },

    async resolvePodcastStream(externalId, episodeId) {
        const id = String(externalId || "").trim();
        const epId = String(episodeId || "").trim();
        if (!id || !epId) throw new Error("Missing podcast itemId or episodeId");
        const cfg = getServerConfig();
        const session = await absFetch("/api/items/" + encodeURIComponent(id) + "/play/" + encodeURIComponent(epId), {
            method: "POST",
            body: {
                deviceInfo: { clientName: "Kanso" },
                forceDirectPlay: true
            }
        });
        const tracks = session && Array.isArray(session.audioTracks) ? session.audioTracks : [];
        const chosen = tracks.length > 0 ? tracks[0] : null;
        const streamUrl = chosen ? resolveAbsoluteUrl(cfg.baseUrl, chosen.contentUrl) : null;
        if (!streamUrl) throw new Error("Audiobookshelf podcast play session returned no stream URL");
        return {
            url: streamUrl,
            headers: { "Authorization": "Bearer " + cfg.apiToken },
            streamType: /\.m3u8(?:$|\?)/i.test(streamUrl) ? "HLS" : "PROGRESSIVE"
        };
    },

    async pullProgress(opts) {
        const since = opts && typeof opts.sinceEpochMs === "number" ? opts.sinceEpochMs : 0;
        const me = await absFetch("/api/me");
        const list = me && Array.isArray(me.mediaProgress) ? me.mediaProgress : [];
        const out = [];
        for (let i = 0; i < list.length && out.length < MAX_ITEMS; i++) {
            const p = list[i];
            if (!p || !p.libraryItemId) continue;
            const lastUpdate = typeof p.lastUpdate === "number" ? p.lastUpdate : 0;
            if (since > 0 && lastUpdate < since) continue;
            out.push({
                externalItemId: String(p.libraryItemId),
                externalUnitId: p.episodeId ? String(p.episodeId) : null,
                positionMs: secToMs(p.currentTime),
                durationMs: secToMs(p.duration),
                isCompleted: Boolean(p.isFinished),
                updatedAtEpochMs: lastUpdate
            });
        }
        return out;
    },

    async syncProgress(payload) {
        if (!payload || !payload.externalItemId) {
            throw new Error("syncProgress missing externalItemId");
        }
        const itemId = encodeURIComponent(String(payload.externalItemId));
        const unitSuffix = payload.externalUnitId
            ? ("/" + encodeURIComponent(String(payload.externalUnitId)))
            : "";
        const durationSec = (payload.durationMs || 0) / 1000;
        const currentSec = (payload.positionMs || 0) / 1000;
        const progress = durationSec > 0 ? Math.max(0, Math.min(1, currentSec / durationSec)) : (payload.isCompleted ? 1 : 0);

        await absFetch("/api/me/progress/" + itemId + unitSuffix, {
            method: "PATCH",
            body: {
                duration: durationSec,
                currentTime: currentSec,
                progress: progress,
                isFinished: Boolean(payload.isCompleted),
                lastUpdate: payload.updatedAtEpochMs || Date.now()
            }
        });
        return { ok: true };
    },

    async listBookmarks(externalItemId) {
        const id = String(externalItemId || "").trim();
        if (!id) return [];
        const me = await absFetch("/api/me");
        const list = me && Array.isArray(me.bookmarks) ? me.bookmarks : [];
        const out = [];
        for (let i = 0; i < list.length && out.length < MAX_ITEMS; i++) {
            const bm = list[i];
            if (!bm || String(bm.libraryItemId) !== id) continue;
            const timeSec = typeof bm.time === "number" ? bm.time : parseFloat(String(bm.time || 0));
            out.push({
                remoteId: String(timeSec),
                externalItemId: id,
                positionMs: secToMs(timeSec),
                title: String(bm.title || ""),
                createdAtEpochMs: typeof bm.createdAt === "number" ? bm.createdAt : 0
            });
        }
        return out;
    },

    async createBookmark(payload) {
        if (!payload || !payload.externalItemId) {
            throw new Error("createBookmark missing externalItemId");
        }
        const id = String(payload.externalItemId);
        const timeSec = Math.max(0, Math.floor((payload.positionMs || 0) / 1000));
        const res = await absFetch("/api/me/item/" + encodeURIComponent(id) + "/bookmark", {
            method: "POST",
            body: {
                time: timeSec,
                title: String(payload.title || "Bookmark")
            }
        });
        const actualTime = res && typeof res.time === "number" ? res.time : timeSec;
        return {
            remoteId: String(actualTime),
            externalItemId: id,
            positionMs: secToMs(actualTime),
            title: String((res && res.title) || payload.title || "Bookmark"),
            createdAtEpochMs: (res && typeof res.createdAt === "number") ? res.createdAt : Date.now()
        };
    },

    async deleteBookmark(externalItemId, remoteBookmarkId) {
        const id = String(externalItemId || "").trim();
        const bmTime = String(remoteBookmarkId || "").trim();
        if (!id || !bmTime) throw new Error("deleteBookmark missing item or bookmark id");
        await absFetch(
            "/api/me/item/" + encodeURIComponent(id) + "/bookmark/" + encodeURIComponent(bmTime),
            { method: "DELETE", allowNotFound: true }
        );
        return { ok: true };
    }
};
