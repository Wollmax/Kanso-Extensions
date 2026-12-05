"use strict";

function sanitizeHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.indexOf("https://") === 0 || trimmed.indexOf("http://") === 0) {
        return trimmed;
    }
    return null;
}

const Plugin = {
    async recognize(request) {
        const wavBase64 = request && (typeof request.data === "string" ? request.data : request.payload);
        if (!wavBase64 || typeof wavBase64 !== "string" || wavBase64.trim().length === 0) {
            return { status: "error", message: "Missing wav_pcm16_16k_base64 payload" };
        }

        const endpointUrl = (host.kvGet("endpointUrl") || "").trim();
        if (!endpointUrl || (endpointUrl.indexOf("https://") !== 0 && endpointUrl.indexOf("http://") !== 0)) {
            return {
                status: "error",
                message: "Configure a valid http:// or https:// endpointUrl in plugin settings"
            };
        }

        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json"
        };
        const apiKey = (host.kvGet("apiKey") || "").trim();
        if (apiKey.length > 0) {
            headers["Authorization"] = "Bearer " + apiKey;
        }

        const payload = JSON.stringify({
            format: "wav_pcm16_16k_base64",
            audioBase64: wavBase64.trim(),
            sampleRateHz: (request && typeof request.sampleRateHz === "number") ? request.sampleRateHz : 16000,
            durationMs: (request && typeof request.durationMs === "number") ? request.durationMs : 4000
        });

        let response;
        try {
            response = await host.httpFetch({
                url: endpointUrl,
                method: "POST",
                headers: headers,
                body: payload
            });
        } catch (err) {
            const msg = err && err.message ? String(err.message) : "Network error";
            host.log("WARN", "Custom recognition request failed: " + msg);
            return { status: "error", message: "Custom webhook network error: " + msg };
        }

        if (!response || response.status < 200 || response.status >= 300) {
            const code = response ? response.status : "unknown";
            host.log("WARN", "Custom recognition HTTP status " + code);
            return { status: "error", message: "Custom webhook HTTP error " + code };
        }

        let parsed;
        try {
            parsed = JSON.parse(response.body || "{}");
        } catch (err) {
            host.log("WARN", "Custom recognition returned invalid JSON");
            return { status: "error", message: "Custom webhook returned invalid JSON" };
        }

        if (!parsed || typeof parsed !== "object") {
            return { status: "error", message: "Unexpected response shape" };
        }

        const status = typeof parsed.status === "string" ? parsed.status.trim().toLowerCase() : "";
        if (status === "no_match" || status === "nomatch" || status === "not_found" || parsed.found === false) {
            return { status: "no_match" };
        }
        if (status === "error") {
            const errMsg = typeof parsed.message === "string" && parsed.message.trim().length > 0
                ? parsed.message.trim()
                : "Recognition endpoint returned error";
            return { status: "error", message: errMsg };
        }

        const match = (parsed.match && typeof parsed.match === "object")
            ? parsed.match
            : ((parsed.track && typeof parsed.track === "object") ? parsed.track : parsed);

        const title = typeof match.title === "string" ? match.title.trim() : "";
        const artist = typeof match.artist === "string" ? match.artist.trim() : "";
        if (!title || !artist) {
            return { status: "no_match" };
        }

        const album = typeof match.album === "string" && match.album.trim().length > 0
            ? match.album.trim()
            : null;
        const isrc = typeof match.isrc === "string" && match.isrc.trim().length > 0
            ? match.isrc.trim().toUpperCase()
            : null;
        const coverUri = sanitizeHttpsUrl(match.coverUri || match.coverUrl || match.artwork);
        const releaseYear = (typeof match.releaseYear === "number" && match.releaseYear >= 1900 && match.releaseYear <= 2100)
            ? Math.round(match.releaseYear)
            : null;

        return {
            status: "found",
            title: title,
            artist: artist,
            album: album,
            isrc: isrc,
            coverUri: coverUri,
            releaseYear: releaseYear
        };
    }
};
