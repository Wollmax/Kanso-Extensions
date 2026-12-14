"use strict";

const SC_API_V2 = "https://api-v2.soundcloud.com";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function getOptionalOAuth() {
    const raw = host.kvGet("oauth_token");
    return raw ? String(raw).trim() : "";
}

function buildHeaders() {
    const headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json"
    };
    const token = getOptionalOAuth();
    if (token) {
        headers["Authorization"] = "OAuth " + token;
    }
    return headers;
}

async function getClientId(forceRefresh) {
    if (!forceRefresh) {
        const cached = host.kvGet("sc_client_id");
        if (cached && String(cached).trim().length >= 16) {
            return String(cached).trim();
        }
    }
    const home = await host.httpFetch("https://soundcloud.com/discover", {
        method: "GET",
        headers: { "User-Agent": USER_AGENT }
    });
    if (!home || !home.ok) {
        throw new Error("Не удалось загрузить soundcloud.com для получения client_id");
    }
    const html = home.body || "";
    const scriptUrls = [];
    const re = /src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        scriptUrls.push(m[1]);
    }
    for (let i = scriptUrls.length - 1; i >= Math.max(0, scriptUrls.length - 6); i--) {
        const jsResp = await host.httpFetch(scriptUrls[i], {
            method: "GET",
            headers: { "User-Agent": USER_AGENT }
        });
        if (!jsResp || !jsResp.ok || !jsResp.body) continue;
        const cidMatch = /client_id\s*:\s*"([a-zA-Z0-9]{20,40})"/.exec(jsResp.body);
        if (cidMatch) {
            host.kvSet("sc_client_id", cidMatch[1]);
            return cidMatch[1];
        }
    }
    throw new Error("Не удалось извлечь client_id SoundCloud");
}

async function scGetJson(pathWithQuery) {
    let clientId = await getClientId(false);
    const sep = pathWithQuery.indexOf("?") === -1 ? "?" : "&";
    let resp = await host.httpFetch(SC_API_V2 + pathWithQuery + sep + "client_id=" + encodeURIComponent(clientId), {
        method: "GET",
        headers: buildHeaders()
    });
    if (resp && (resp.status === 401 || resp.status === 403)) {
        clientId = await getClientId(true);
        resp = await host.httpFetch(SC_API_V2 + pathWithQuery + sep + "client_id=" + encodeURIComponent(clientId), {
            method: "GET",
            headers: buildHeaders()
        });
    }
    if (!resp || !resp.ok) {
        const status = resp ? resp.status : 0;
        throw new Error("SoundCloud API HTTP " + status);
    }
    return JSON.parse(resp.body);
}

function mapScTrack(t) {
    if (!t || !t.title) return null;
    const title = String(t.title).trim();
    if (!title) return null;
    const artist = (t.publisher_metadata && t.publisher_metadata.artist)
        || (t.user && t.user.username)
        || "Unknown Artist";
    const cover = t.artwork_url ? String(t.artwork_url).replace("-large.", "-t500x500.") : null;
    return {
        title: title,
        artist: String(artist).trim(),
        albumTitle: (t.publisher_metadata && t.publisher_metadata.album_title) || null,
        durationMs: typeof t.duration === "number" ? Math.max(0, Math.round(t.duration)) : 0,
        coverUri: cover,
        sourcePlatform: "SOUNDCLOUD",
        sourceExternalId: t.id ? String(t.id) : null,
        sourceUrl: t.permalink_url || null
    };
}

async function hydratePlaylistTracks(rawTracks) {
    const ready = {};
    const missingIds = [];
    for (let i = 0; i < rawTracks.length; i++) {
        const tr = rawTracks[i];
        if (!tr || !tr.id) continue;
        if (tr.title) {
            ready[String(tr.id)] = tr;
        } else {
            missingIds.push(String(tr.id));
        }
    }
    for (let offset = 0; offset < missingIds.length; offset += 50) {
        const batch = missingIds.slice(offset, offset + 50);
        const fetched = await scGetJson("/tracks?ids=" + encodeURIComponent(batch.join(",")));
        if (Array.isArray(fetched)) {
            for (let j = 0; j < fetched.length; j++) {
                const item = fetched[j];
                if (item && item.id) ready[String(item.id)] = item;
            }
        }
    }
    const out = [];
    for (let i = 0; i < rawTracks.length; i++) {
        const tr = rawTracks[i];
        const full = tr && tr.id ? ready[String(tr.id)] : tr;
        const mapped = mapScTrack(full);
        if (mapped) out.push(mapped);
    }
    return out;
}

const Plugin = {
    canHandleImportUrl(url) {
        return /^https?:\/\/(?:m\.|on\.)?soundcloud\.com\/.+/i.test(String(url || "").trim());
    },

    async resolveImportUrl(url) {
        const cleanUrl = String(url || "").trim();
        const isLikesUrl = /\/likes\/?(?:\?.*)?$/i.test(cleanUrl);
        const targetResolveUrl = isLikesUrl ? cleanUrl.replace(/\/likes\/?(?:\?.*)?$/i, "") : cleanUrl;
        const resolved = await scGetJson("/resolve?url=" + encodeURIComponent(targetResolveUrl));
        if (!resolved || !resolved.kind) {
            throw new Error("Не удалось распознать объект SoundCloud");
        }
        if (resolved.kind === "playlist") {
            const tracks = await hydratePlaylistTracks(Array.isArray(resolved.tracks) ? resolved.tracks : []);
            return {
                collections: [
                    {
                        id: "sc_pl:" + String(resolved.id),
                        kind: "PLAYLIST",
                        platform: "SOUNDCLOUD",
                        name: resolved.title ? String(resolved.title).trim() : "SoundCloud Плейлист",
                        description: resolved.description || null,
                        tracks: tracks,
                        totalCount: tracks.length
                    }
                ]
            };
        }
        if (resolved.kind === "track") {
            const mapped = mapScTrack(resolved);
            return {
                collections: mapped ? [{
                    id: "sc_tr:" + String(resolved.id),
                    kind: "PLAYLIST",
                    platform: "SOUNDCLOUD",
                    name: mapped.title,
                    tracks: [mapped],
                    totalCount: 1
                }] : []
            };
        }
        if (resolved.kind === "user") {
            const likesRes = await scGetJson("/users/" + encodeURIComponent(String(resolved.id)) + "/track_likes?limit=100");
            const items = Array.isArray(likesRes.collection) ? likesRes.collection : [];
            const tracks = [];
            for (let i = 0; i < items.length; i++) {
                const mapped = mapScTrack(items[i] && items[i].track ? items[i].track : items[i]);
                if (mapped) tracks.push(mapped);
            }
            return {
                collections: [
                    {
                        id: "sc_likes:" + String(resolved.id),
                        kind: "LIKED_TRACKS",
                        platform: "SOUNDCLOUD",
                        name: "SoundCloud — Лайки (" + (resolved.username || "Профиль") + ")",
                        tracks: tracks,
                        totalCount: tracks.length
                    }
                ]
            };
        }
        throw new Error("Неподдерживаемый тип ссылки SoundCloud: " + resolved.kind);
    },

    async listImportCollections() {
        const profileUrl = String(host.kvGet("profile_url") || "").trim();
        let user = null;
        if (profileUrl) {
            user = await scGetJson("/resolve?url=" + encodeURIComponent(profileUrl));
        } else if (getOptionalOAuth()) {
            user = await scGetJson("/me");
        } else {
            throw new Error("Укажите ссылку на профиль SoundCloud или OAuth-токен в настройках плагина");
        }
        if (!user || !user.id) {
            throw new Error("Профиль SoundCloud не найден");
        }
        const uid = String(user.id);
        const collections = [
            {
                id: "likes:" + uid,
                kind: "LIKED_TRACKS",
                platform: "SOUNDCLOUD",
                name: "Мне нравится (SoundCloud)",
                trackCount: typeof user.likes_count === "number" ? user.likes_count : null
            }
        ];
        const plRes = await scGetJson("/users/" + encodeURIComponent(uid) + "/playlists?limit=50");
        const plItems = Array.isArray(plRes.collection) ? plRes.collection : [];
        for (let i = 0; i < plItems.length; i++) {
            const pl = plItems[i];
            if (!pl || !pl.id) continue;
            collections.push({
                id: "playlist:" + String(pl.id),
                kind: "PLAYLIST",
                platform: "SOUNDCLOUD",
                name: pl.title ? String(pl.title).trim() : ("Playlist " + pl.id),
                trackCount: typeof pl.track_count === "number" ? pl.track_count : null
            });
        }
        return { collections: collections };
    },

    async fetchImportCollection(collectionId, cursor) {
        const rawId = String(collectionId || "");
        if (rawId.indexOf("likes:") === 0) {
            const uid = rawId.slice("likes:".length);
            const path = cursor
                ? cursor
                : ("/users/" + encodeURIComponent(uid) + "/track_likes?limit=50");
            const cleanPath = path.indexOf(SC_API_V2) === 0 ? path.slice(SC_API_V2.length) : path;
            const res = await scGetJson(cleanPath);
            const items = Array.isArray(res.collection) ? res.collection : [];
            const tracks = [];
            for (let i = 0; i < items.length; i++) {
                const mapped = mapScTrack(items[i] && items[i].track ? items[i].track : items[i]);
                if (mapped) tracks.push(mapped);
            }
            const nextHref = res.next_href ? String(res.next_href) : null;
            return {
                id: collectionId,
                kind: "LIKED_TRACKS",
                platform: "SOUNDCLOUD",
                name: "Мне нравится (SoundCloud)",
                tracks: tracks,
                nextCursor: nextHref
            };
        }
        if (rawId.indexOf("playlist:") === 0) {
            const pid = rawId.slice("playlist:".length);
            const pl = await scGetJson("/playlists/" + encodeURIComponent(pid));
            const tracks = await hydratePlaylistTracks(Array.isArray(pl.tracks) ? pl.tracks : []);
            return {
                id: collectionId,
                kind: "PLAYLIST",
                platform: "SOUNDCLOUD",
                name: pl.title ? String(pl.title).trim() : "SoundCloud Плейлист",
                tracks: tracks,
                nextCursor: null,
                totalCount: tracks.length
            };
        }
        throw new Error("Неизвестный идентификатор коллекции SoundCloud");
    }
};
