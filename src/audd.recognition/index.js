"use strict";

const AUDD_ENDPOINT = "https://api.audd.io/";

function sanitizeHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    let trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.indexOf("{w}") !== -1 || trimmed.indexOf("{h}") !== -1) {
        trimmed = trimmed.split("{w}").join("600").split("{h}").join("600");
    }
    if (trimmed.indexOf("https://") === 0) return trimmed;
    if (trimmed.indexOf("http://") === 0) {
        return "https://" + trimmed.slice("http://".length);
    }
    return null;
}

function extractIsrc(result) {
    if (!result) return null;
    const candidates = [
        result.spotify && result.spotify.external_ids && result.spotify.external_ids.isrc,
        result.apple_music && result.apple_music.isrc,
        result.isrc
    ];
    for (let i = 0; i < candidates.length; i++) {
        const val = candidates[i];
        if (typeof val === "string" && val.trim().length > 0) {
            return val.trim().toUpperCase();
        }
    }
    return null;
}

function extractCoverUri(result) {
    if (!result) return null;
    const spotifyImages = result.spotify && result.spotify.album && Array.isArray(result.spotify.album.images)
        ? result.spotify.album.images
        : null;
    const spotifyUrl = spotifyImages && spotifyImages.length > 0 && spotifyImages[0]
        ? spotifyImages[0].url
        : null;

    const candidates = [
        result.apple_music && result.apple_music.artwork && result.apple_music.artwork.url,
        spotifyUrl,
        result.deezer && result.deezer.album && result.deezer.album.cover_xl,
        result.deezer && result.deezer.album && result.deezer.album.cover_big,
        result.deezer && result.deezer.album && result.deezer.album.cover_medium,
        result.deezer && result.deezer.album && result.deezer.album.cover
    ];
    for (let i = 0; i < candidates.length; i++) {
        const clean = sanitizeHttpsUrl(candidates[i]);
        if (clean) return clean;
    }
    return null;
}

function extractReleaseYear(result) {
    if (!result) return null;
    const candidates = [
        result.release_date,
        result.apple_music && result.apple_music.releaseDate,
        result.spotify && result.spotify.album && result.spotify.album.release_date,
        result.deezer && result.deezer.release_date
    ];
    for (let i = 0; i < candidates.length; i++) {
        const raw = candidates[i];
        if (typeof raw !== "string") continue;
        const match = /\b(19\d{2}|20\d{2}|2100)\b/.exec(raw);
        if (match) {
            const year = parseInt(match[1], 10);
            if (year >= 1900 && year <= 2100) return year;
        }
    }
    return null;
}

const Plugin = {
    async recognize(request) {
        const wavBase64 = request && (typeof request.data === "string" ? request.data : request.payload);
        if (!wavBase64 || typeof wavBase64 !== "string" || wavBase64.trim().length === 0) {
            return { status: "error", message: "Missing wav_pcm16_16k_base64 payload" };
        }

        const params = [];
        const rawApiKey = host.kvGet("apiKey");
        if (typeof rawApiKey === "string" && rawApiKey.trim().length > 0) {
            params.push("api_token=" + encodeURIComponent(rawApiKey.trim()));
        }
        params.push("audio=" + encodeURIComponent(wavBase64.trim()));
        params.push("return=" + encodeURIComponent("apple_music,spotify,deezer"));

        let response;
        try {
            response = await host.httpFetch({
                url: AUDD_ENDPOINT,
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Accept": "application/json"
                },
                body: params.join("&")
            });
        } catch (err) {
            const msg = err && err.message ? String(err.message) : "Network error";
            host.log("WARN", "AudD request failed: " + msg);
            return { status: "error", message: "AudD network error: " + msg };
        }

        if (!response || response.status !== 200) {
            const code = response ? response.status : "unknown";
            host.log("WARN", "AudD HTTP status " + code);
            return { status: "error", message: "AudD HTTP error " + code };
        }

        let parsed;
        try {
            parsed = JSON.parse(response.body || "{}");
        } catch (err) {
            host.log("WARN", "AudD returned invalid JSON");
            return { status: "error", message: "AudD returned invalid JSON" };
        }

        if (parsed && parsed.status === "error") {
            const errObj = parsed.error || {};
            const errMsg = typeof errObj.error_message === "string" && errObj.error_message.trim().length > 0
                ? errObj.error_message.trim()
                : "AudD API returned an error";
            const errCode = errObj.error_code !== undefined ? " (code " + errObj.error_code + ")" : "";
            host.log("WARN", "AudD API error" + errCode);
            return { status: "error", message: errMsg + errCode };
        }

        if (!parsed || parsed.status !== "success") {
            return { status: "error", message: "Unexpected AudD response status" };
        }

        if (parsed.result === null || parsed.result === undefined) {
            return { status: "no_match" };
        }

        const result = parsed.result;
        const title = typeof result.title === "string" ? result.title.trim() : "";
        const artist = typeof result.artist === "string" ? result.artist.trim() : "";
        if (!title || !artist) {
            return { status: "no_match" };
        }

        const album = typeof result.album === "string" && result.album.trim().length > 0
            ? result.album.trim()
            : null;

        return {
            status: "found",
            title: title,
            artist: artist,
            album: album,
            isrc: extractIsrc(result),
            coverUri: extractCoverUri(result),
            releaseYear: extractReleaseYear(result)
        };
    }
};
