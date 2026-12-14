"use strict";

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function parseSpotifyUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    const m = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|track)\/([a-zA-Z0-9]+)/i.exec(clean);
    if (!m) return null;
    return {
        kind: m[1].toLowerCase(),
        id: m[2]
    };
}

function extractNextDataJson(html) {
    const marker = '<script id="__NEXT_DATA__" type="application/json">';
    const startIdx = html.indexOf(marker);
    if (startIdx === -1) return null;
    const jsonStart = startIdx + marker.length;
    const endIdx = html.indexOf("</script>", jsonStart);
    if (endIdx === -1) return null;
    const rawJson = html.slice(jsonStart, endIdx).trim();
    if (!rawJson) return null;
    return JSON.parse(rawJson);
}

function pickCoverUrl(entity) {
    if (!entity) return null;
    const sources = (entity.coverArt && Array.isArray(entity.coverArt.sources))
        ? entity.coverArt.sources
        : (entity.visualIdentity && Array.isArray(entity.visualIdentity.image) ? entity.visualIdentity.image : []);
    if (sources.length > 0) {
        const last = sources[sources.length - 1];
        if (last && typeof last.url === "string" && last.url.indexOf("http") === 0) {
            return last.url;
        }
    }
    return null;
}

function mapEmbedTrack(raw, fallbackCover, fallbackAlbum) {
    if (!raw || !raw.title) return null;
    const title = String(raw.title).trim();
    if (!title) return null;
    const artist = raw.subtitle ? String(raw.subtitle).trim() : "Unknown Artist";
    const durationMs = typeof raw.duration === "number" ? Math.max(0, Math.round(raw.duration)) : 0;
    const uri = raw.uri ? String(raw.uri) : null;
    const trackId = uri && uri.indexOf("spotify:track:") === 0 ? uri.slice("spotify:track:".length) : null;
    return {
        title: title,
        artist: artist || "Unknown Artist",
        albumTitle: fallbackAlbum || null,
        durationMs: durationMs,
        coverUri: fallbackCover || null,
        sourcePlatform: "SPOTIFY",
        sourceExternalId: uri || trackId,
        sourceUrl: trackId ? ("https://open.spotify.com/track/" + trackId) : null
    };
}

const Plugin = {
    canHandleImportUrl(url) {
        return Boolean(parseSpotifyUrl(url));
    },

    async resolveImportUrl(url) {
        const parsed = parseSpotifyUrl(url);
        if (!parsed) {
            throw new Error("Некорректная ссылка Spotify. Ожидается open.spotify.com/playlist/... или /album/...");
        }
        const embedUrl = "https://open.spotify.com/embed/" + parsed.kind + "/" + parsed.id;
        const response = await host.httpFetch(embedUrl, {
            method: "GET",
            headers: {
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml"
            }
        });
        if (!response || !response.ok) {
            const status = response ? response.status : 0;
            throw new Error("Spotify Embed HTTP " + status);
        }
        const nextData = extractNextDataJson(response.body || "");
        const entity = nextData &&
            nextData.props &&
            nextData.props.pageProps &&
            nextData.props.pageProps.state &&
            nextData.props.pageProps.state.data &&
            nextData.props.pageProps.state.data.entity;

        if (!entity) {
            throw new Error("Не удалось извлечь данные из Spotify Embed (возможно, плейлист приватный). Для личных плейлистов используйте Exportify CSV или GDPR ZIP.");
        }

        const cover = pickCoverUrl(entity);
        const name = entity.name || entity.title || ("Spotify " + parsed.kind);
        const albumFallback = parsed.kind === "album" ? String(name).trim() : null;
        const tracks = [];

        if (parsed.kind === "track") {
            const single = mapEmbedTrack({
                title: entity.name || entity.title,
                subtitle: entity.artists ? entity.artists.map(function (a) { return a.name; }).join(", ") : entity.subtitle,
                duration: entity.duration,
                uri: entity.uri
            }, cover, null);
            if (single) tracks.push(single);
        } else {
            const trackList = Array.isArray(entity.trackList) ? entity.trackList : [];
            for (let i = 0; i < trackList.length; i++) {
                const mapped = mapEmbedTrack(trackList[i], cover, albumFallback);
                if (mapped) tracks.push(mapped);
            }
        }

        if (tracks.length === 0) {
            throw new Error("Плейлист Spotify пуст или ограничен (для больших плейлистов используйте Exportify CSV / GDPR ZIP)");
        }

        return {
            collections: [
                {
                    id: "spotify:" + parsed.kind + ":" + parsed.id,
                    kind: "PLAYLIST",
                    platform: "SPOTIFY",
                    name: String(name).trim(),
                    description: entity.subtitle ? String(entity.subtitle).trim() : null,
                    tracks: tracks,
                    totalCount: tracks.length
                }
            ]
        };
    }
};
