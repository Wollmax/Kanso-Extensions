"use strict";

const ZVUK_BASE = "https://zvuk.com";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function getOptionalToken() {
    const raw = host.kvGet("x_auth_token");
    return raw ? String(raw).trim() : "";
}

function requireToken() {
    const token = getOptionalToken();
    if (!token) {
        throw new Error("Укажите x_auth_token в настройках плагина Звука");
    }
    return token;
}

function buildHeaders(useAuth) {
    const headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json"
    };
    const token = getOptionalToken();
    if (useAuth && token) {
        headers["x-auth-token"] = token;
    }
    return headers;
}

async function zvukGetJson(pathWithQuery, useAuth) {
    const resp = await host.httpFetch(ZVUK_BASE + pathWithQuery, {
        method: "GET",
        headers: buildHeaders(useAuth)
    });
    if (!resp || !resp.ok) {
        const status = resp ? resp.status : 0;
        if (status === 401 || status === 403) {
            throw new Error("Ошибка авторизации Звук (HTTP " + status + "). Проверьте x_auth_token.");
        }
        throw new Error("Zvuk API HTTP " + status);
    }
    return JSON.parse(resp.body);
}

function parseZvukUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    const plMatch = /^https?:\/\/(?:sber-)?zvuk\.com\/playlist\/(\d+)/i.exec(clean);
    if (plMatch) return { kind: "playlist", id: plMatch[1] };
    const relMatch = /^https?:\/\/(?:sber-)?zvuk\.com\/release\/(\d+)/i.exec(clean);
    if (relMatch) return { kind: "release", id: relMatch[1] };
    return null;
}

function formatZvukImage(raw) {
    if (!raw) return null;
    const str = typeof raw === "string" ? raw : (raw.src || raw.url || "");
    if (!str) return null;
    return String(str)
        .replace("{size}", "600x600")
        .replace("&size={size}", "");
}

function mapZvukTrack(tr, fallbackAlbum) {
    if (!tr || !tr.title) return null;
    const title = String(tr.title).trim();
    if (!title) return null;
    let artist = "Unknown Artist";
    if (Array.isArray(tr.artist_names) && tr.artist_names.length > 0) {
        artist = tr.artist_names.join(", ");
    } else if (tr.credits) {
        artist = String(tr.credits).trim();
    }
    const durationSec = typeof tr.duration === "number" ? tr.duration : 0;
    const idStr = tr.id !== undefined && tr.id !== null ? String(tr.id) : null;
    return {
        title: title,
        artist: artist || "Unknown Artist",
        albumTitle: tr.release_title || fallbackAlbum || null,
        durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : 0,
        coverUri: formatZvukImage(tr.image),
        sourcePlatform: "ZVUK",
        sourceExternalId: idStr,
        sourceUrl: idStr ? ("https://zvuk.com/track/" + idStr) : null
    };
}

async function fetchZvukTracksByIds(ids) {
    if (!ids || ids.length === 0) return [];
    const out = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
        const chunk = ids.slice(offset, offset + 100);
        const data = await zvukGetJson("/api/tiny/tracks?ids=" + encodeURIComponent(chunk.join(",")), true);
        const tracksMap = (data && data.result && data.result.tracks) || {};
        for (let i = 0; i < chunk.length; i++) {
            const tr = tracksMap[chunk[i]];
            const mapped = mapZvukTrack(tr, null);
            if (mapped) out.push(mapped);
        }
    }
    return out;
}

const Plugin = {
    canHandleImportUrl(url) {
        return Boolean(parseZvukUrl(url));
    },

    async resolveImportUrl(url) {
        const parsed = parseZvukUrl(url);
        if (!parsed) {
            throw new Error("Некорректная ссылка Звука. Ожидается zvuk.com/playlist/<id> или /release/<id>");
        }
        if (parsed.kind === "playlist") {
            const data = await zvukGetJson(
                "/api/tiny/playlists?ids=" + encodeURIComponent(parsed.id) + "&include=track",
                Boolean(getOptionalToken())
            );
            const result = data && data.result ? data.result : {};
            const pl = result.playlists ? result.playlists[parsed.id] : null;
            if (!pl) {
                throw new Error("Плейлист Звука не найден или недоступен");
            }
            const tracksMap = result.tracks || {};
            const trackIds = Array.isArray(pl.track_ids) ? pl.track_ids : [];
            const tracks = [];
            for (let i = 0; i < trackIds.length; i++) {
                const tr = tracksMap[String(trackIds[i])];
                const mapped = mapZvukTrack(tr, null);
                if (mapped) tracks.push(mapped);
            }
            return {
                collections: [
                    {
                        id: "zvuk_pl:" + parsed.id,
                        kind: "PLAYLIST",
                        platform: "ZVUK",
                        name: pl.title ? String(pl.title).trim() : ("Звук Плейлист #" + parsed.id),
                        description: pl.description || null,
                        tracks: tracks,
                        totalCount: tracks.length
                    }
                ]
            };
        }

        const data = await zvukGetJson(
            "/api/tiny/releases?ids=" + encodeURIComponent(parsed.id) + "&include=track",
            Boolean(getOptionalToken())
        );
        const result = data && data.result ? data.result : {};
        const rel = result.releases ? result.releases[parsed.id] : null;
        if (!rel) {
            throw new Error("Релиз Звука не найден");
        }
        const tracksMap = result.tracks || {};
        const trackIds = Array.isArray(rel.track_ids) ? rel.track_ids : [];
        const tracks = [];
        for (let i = 0; i < trackIds.length; i++) {
            const tr = tracksMap[String(trackIds[i])];
            const mapped = mapZvukTrack(tr, rel.title || null);
            if (mapped) tracks.push(mapped);
        }
        return {
            collections: [
                {
                    id: "zvuk_rel:" + parsed.id,
                    kind: "PLAYLIST",
                    platform: "ZVUK",
                    name: rel.title ? String(rel.title).trim() : ("Релиз #" + parsed.id),
                    tracks: tracks,
                    totalCount: tracks.length
                }
            ]
        };
    },

    async listImportCollections() {
        requireToken();
        const colData = await zvukGetJson("/api/tiny/collection", true);
        const result = colData && colData.result ? colData.result : {};
        const likedIds = Array.isArray(result.tracks) ? result.tracks : [];
        const playlistIds = Array.isArray(result.playlists) ? result.playlists : [];

        const collections = [
            {
                id: "likes",
                kind: "LIKED_TRACKS",
                platform: "ZVUK",
                name: "Мне нравится (Звук)",
                trackCount: likedIds.length
            }
        ];

        if (playlistIds.length > 0) {
            const plData = await zvukGetJson("/api/tiny/playlists?ids=" + encodeURIComponent(playlistIds.join(",")), true);
            const plMap = (plData && plData.result && plData.result.playlists) || {};
            for (let i = 0; i < playlistIds.length; i++) {
                const pid = String(playlistIds[i]);
                const pl = plMap[pid];
                if (!pl) continue;
                collections.push({
                    id: "playlist:" + pid,
                    kind: "PLAYLIST",
                    platform: "ZVUK",
                    name: pl.title ? String(pl.title).trim() : ("Плейлист #" + pid),
                    trackCount: Array.isArray(pl.track_ids) ? pl.track_ids.length : null
                });
            }
        }
        return { collections: collections };
    },

    async fetchImportCollection(collectionId, cursor) {
        requireToken();
        const offset = Math.max(0, parseInt(cursor || "0", 10) || 0);
        const pageSize = 100;

        if (collectionId === "likes") {
            const colData = await zvukGetJson("/api/tiny/collection", true);
            const likedIds = (colData && colData.result && Array.isArray(colData.result.tracks))
                ? colData.result.tracks.map(function (item) {
                    return typeof item === "object" && item !== null ? String(item.id) : String(item);
                })
                : [];
            const slice = likedIds.slice(offset, offset + pageSize);
            const tracks = await fetchZvukTracksByIds(slice);
            const nextOffset = offset + slice.length;
            return {
                id: "likes",
                kind: "LIKED_TRACKS",
                platform: "ZVUK",
                name: "Мне нравится (Звук)",
                tracks: tracks,
                nextCursor: nextOffset < likedIds.length ? String(nextOffset) : null,
                totalCount: likedIds.length
            };
        }

        if (String(collectionId).indexOf("playlist:") === 0) {
            const pid = String(collectionId).slice("playlist:".length);
            const plData = await zvukGetJson("/api/tiny/playlists?ids=" + encodeURIComponent(pid), true);
            const pl = plData && plData.result && plData.result.playlists ? plData.result.playlists[pid] : null;
            if (!pl) {
                throw new Error("Плейлист Звука не найден");
            }
            const allIds = Array.isArray(pl.track_ids) ? pl.track_ids.map(String) : [];
            const slice = allIds.slice(offset, offset + pageSize);
            const tracks = await fetchZvukTracksByIds(slice);
            const nextOffset = offset + slice.length;
            return {
                id: collectionId,
                kind: "PLAYLIST",
                platform: "ZVUK",
                name: pl.title ? String(pl.title).trim() : ("Плейлист #" + pid),
                description: pl.description || null,
                tracks: tracks,
                nextCursor: nextOffset < allIds.length ? String(nextOffset) : null,
                totalCount: allIds.length
            };
        }

        throw new Error("Неизвестная коллекция Звука");
    }
};
