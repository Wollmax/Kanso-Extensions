"use strict";

const VK_API_BASE = "https://api.vk.com/method/";
const VK_API_VERSION = "5.131";
const KATE_USER_AGENT = "KateMobileAndroid/56 lite-460 (Android 4.4.2; SDK 19; x86; unknown Android SDK built for x86; en)";

function requireVkToken() {
    const raw = host.kvGet("access_token");
    const token = raw ? String(raw).trim() : "";
    if (!token) {
        throw new Error("Укажите VK access_token в настройках плагина VK Музыки");
    }
    return token;
}

async function vkCall(method, params) {
    const token = requireVkToken();
    const parts = [
        "access_token=" + encodeURIComponent(token),
        "v=" + encodeURIComponent(VK_API_VERSION)
    ];
    if (params) {
        const keys = Object.keys(params);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const v = params[k];
            if (v !== undefined && v !== null && v !== "") {
                parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
            }
        }
    }
    const resp = await host.httpFetch(VK_API_BASE + method, {
        method: "POST",
        headers: {
            "User-Agent": KATE_USER_AGENT,
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json"
        },
        body: parts.join("&")
    });
    if (!resp || !resp.ok) {
        const status = resp ? resp.status : 0;
        throw new Error("VK API HTTP " + status);
    }
    const parsed = JSON.parse(resp.body);
    if (parsed && parsed.error) {
        const msg = parsed.error.error_msg || ("VK error " + parsed.error.error_code);
        throw new Error(msg);
    }
    return parsed ? parsed.response : null;
}

function parseVkPlaylistUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!/^https?:\/\/(?:m\.)?vk\.(?:com|ru)\//i.test(clean)) return null;
    const direct = /\/music\/(?:playlist|album)\/(-?\d+)_(\d+)(?:_([a-zA-Z0-9]+))?/i.exec(clean);
    if (direct) {
        return {
            ownerId: direct[1],
            playlistId: direct[2],
            accessKey: direct[3] || ""
        };
    }
    const zMatch = /audio_playlist(-?\d+)_(\d+)(?:%2F|\/|_)([a-zA-Z0-9]+)?/i.exec(clean);
    if (zMatch) {
        return {
            ownerId: zMatch[1],
            playlistId: zMatch[2],
            accessKey: zMatch[3] || ""
        };
    }
    return null;
}

function mapVkAudio(item) {
    if (!item || !item.title) return null;
    const title = String(item.title).trim();
    if (!title) return null;
    const fullTitle = item.subtitle ? (title + " (" + String(item.subtitle).trim() + ")") : title;
    const artist = item.artist ? String(item.artist).trim() : "Unknown Artist";
    const durationSec = typeof item.duration === "number" ? item.duration : 0;
    const thumb = item.album && item.album.thumb;
    const cover = thumb && (thumb.photo_600 || thumb.photo_300 || thumb.photo_270 || thumb.photo_135) || null;
    const albumTitle = item.album && item.album.title ? String(item.album.title).trim() : null;
    const idStr = (item.owner_id !== undefined && item.id !== undefined)
        ? (String(item.owner_id) + "_" + String(item.id))
        : null;
    return {
        title: fullTitle,
        artist: artist || "Unknown Artist",
        albumTitle: albumTitle,
        durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : 0,
        coverUri: cover,
        sourcePlatform: "VK_MUSIC",
        sourceExternalId: idStr,
        sourceUrl: idStr ? ("https://vk.com/audio" + idStr) : null
    };
}

const Plugin = {
    canHandleImportUrl(url) {
        return Boolean(parseVkPlaylistUrl(url));
    },

    async resolveImportUrl(url) {
        const parsed = parseVkPlaylistUrl(url);
        if (!parsed) {
            throw new Error("Некорректная ссылка VK. Ожидается vk.com/music/playlist/<owner>_<id>");
        }
        let playlistTitle = "Плейлист VK";
        let playlistDesc = null;
        try {
            const plInfo = await vkCall("audio.getPlaylistById", {
                owner_id: parsed.ownerId,
                playlist_id: parsed.playlistId,
                access_key: parsed.accessKey
            });
            if (plInfo && plInfo.title) playlistTitle = String(plInfo.title).trim();
            if (plInfo && plInfo.description) playlistDesc = String(plInfo.description).trim();
        } catch (_ignored) {
            // Fallback to default title
        }

        const audioRes = await vkCall("audio.get", {
            owner_id: parsed.ownerId,
            album_id: parsed.playlistId,
            access_key: parsed.accessKey,
            count: 200,
            offset: 0
        });
        const items = audioRes && Array.isArray(audioRes.items) ? audioRes.items : [];
        const tracks = [];
        for (let i = 0; i < items.length; i++) {
            const mapped = mapVkAudio(items[i]);
            if (mapped) tracks.push(mapped);
        }
        return {
            collections: [
                {
                    id: parsed.ownerId + ":" + parsed.playlistId + ":" + parsed.accessKey,
                    kind: "PLAYLIST",
                    platform: "VK_MUSIC",
                    name: playlistTitle,
                    description: playlistDesc,
                    tracks: tracks,
                    totalCount: typeof audioRes.count === "number" ? audioRes.count : tracks.length
                }
            ]
        };
    },

    async listImportCollections() {
        const users = await vkCall("users.get", {});
        const uid = Array.isArray(users) && users.length > 0 && users[0].id ? String(users[0].id) : null;
        if (!uid) {
            throw new Error("Не удалось определить пользователя VK");
        }
        let likesCount = null;
        try {
            const cnt = await vkCall("audio.getCount", { owner_id: uid });
            if (typeof cnt === "number") likesCount = cnt;
        } catch (_ignored) {
            // Optional
        }

        const collections = [
            {
                id: "likes:" + uid,
                kind: "LIKED_TRACKS",
                platform: "VK_MUSIC",
                name: "Моя музыка (VK)",
                trackCount: likesCount
            }
        ];

        const plRes = await vkCall("audio.getPlaylists", {
            owner_id: uid,
            count: 50,
            offset: 0
        });
        const items = plRes && Array.isArray(plRes.items) ? plRes.items : [];
        for (let i = 0; i < items.length; i++) {
            const pl = items[i];
            if (!pl || pl.id === undefined) continue;
            collections.push({
                id: String(pl.owner_id || uid) + ":" + String(pl.id) + ":" + String(pl.access_key || ""),
                kind: "PLAYLIST",
                platform: "VK_MUSIC",
                name: pl.title ? String(pl.title).trim() : ("Плейлист #" + pl.id),
                description: pl.description || null,
                trackCount: typeof pl.count === "number" ? pl.count : null
            });
        }
        return { collections: collections };
    },

    async fetchImportCollection(collectionId, cursor) {
        const offset = Math.max(0, parseInt(cursor || "0", 10) || 0);
        const pageSize = 100;
        const rawId = String(collectionId || "");

        if (rawId.indexOf("likes:") === 0) {
            const uid = rawId.slice("likes:".length);
            const res = await vkCall("audio.get", {
                owner_id: uid,
                count: pageSize,
                offset: offset
            });
            const items = res && Array.isArray(res.items) ? res.items : [];
            const tracks = [];
            for (let i = 0; i < items.length; i++) {
                const mapped = mapVkAudio(items[i]);
                if (mapped) tracks.push(mapped);
            }
            const total = typeof res.count === "number" ? res.count : (offset + items.length);
            const nextOffset = offset + items.length;
            return {
                id: collectionId,
                kind: "LIKED_TRACKS",
                platform: "VK_MUSIC",
                name: "Моя музыка (VK)",
                tracks: tracks,
                nextCursor: (items.length > 0 && nextOffset < total) ? String(nextOffset) : null,
                totalCount: total
            };
        }

        const parts = rawId.split(":");
        if (parts.length < 2) {
            throw new Error("Некорректный идентификатор плейлиста VK");
        }
        const ownerId = parts[0];
        const playlistId = parts[1];
        const accessKey = parts[2] || "";
        const res = await vkCall("audio.get", {
            owner_id: ownerId,
            album_id: playlistId,
            access_key: accessKey,
            count: pageSize,
            offset: offset
        });
        const items = res && Array.isArray(res.items) ? res.items : [];
        const tracks = [];
        for (let i = 0; i < items.length; i++) {
            const mapped = mapVkAudio(items[i]);
            if (mapped) tracks.push(mapped);
        }
        const total = typeof res.count === "number" ? res.count : (offset + items.length);
        const nextOffset = offset + items.length;
        return {
            id: collectionId,
            kind: "PLAYLIST",
            platform: "VK_MUSIC",
            name: "Плейлист VK",
            tracks: tracks,
            nextCursor: (items.length > 0 && nextOffset < total) ? String(nextOffset) : null,
            totalCount: total
        };
    }
};
