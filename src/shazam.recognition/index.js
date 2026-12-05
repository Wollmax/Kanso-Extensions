"use strict";

const SHAZAM_USER_AGENT = "Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP2A.240805.005)";

function generateUuidV4() {
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < 36; i++) {
        if (i === 8 || i === 13 || i === 18 || i === 23) {
            out += "-";
        } else if (i === 14) {
            out += "4";
        } else if (i === 19) {
            const r = (Math.random() * 16) | 0;
            out += hex[(r & 0x3) | 0x8];
        } else {
            out += hex[(Math.random() * 16) | 0];
        }
    }
    return out;
}

function sanitizeHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.indexOf("https://") === 0) return trimmed;
    if (trimmed.indexOf("http://") === 0) {
        return "https://" + trimmed.slice("http://".length);
    }
    return null;
}

function extractMetadataValue(sections, titleCandidates) {
    if (!Array.isArray(sections)) return null;
    for (let i = 0; i < sections.length; i++) {
        const section = sections[i];
        if (!section || !Array.isArray(section.metadata)) continue;
        for (let j = 0; j < section.metadata.length; j++) {
            const item = section.metadata[j];
            if (!item || typeof item.title !== "string") continue;
            const key = item.title.trim().toLowerCase();
            for (let k = 0; k < titleCandidates.length; k++) {
                if (key === titleCandidates[k] && typeof item.text === "string" && item.text.trim().length > 0) {
                    return item.text.trim();
                }
            }
        }
    }
    return null;
}

function extractReleaseYear(sections) {
    const raw = extractMetadataValue(sections, ["released", "release year", "year"]);
    if (!raw) return null;
    const match = /\b(19\d{2}|20\d{2}|2100)\b/.exec(raw);
    if (!match) return null;
    const year = parseInt(match[1], 10);
    return year >= 1900 && year <= 2100 ? year : null;
}

function extractCoverUri(track) {
    const images = track && track.images ? track.images : null;
    if (!images) return null;
    return sanitizeHttpsUrl(images.coverarthq) || sanitizeHttpsUrl(images.coverart);
}

const Plugin = {
    async recognize(request) {
        const sigUri = request && (typeof request.data === "string" ? request.data : request.payload);
        if (!sigUri || typeof sigUri !== "string" || sigUri.trim().length === 0) {
            return { status: "error", message: "Missing shazam_sig_v1 payload" };
        }

        const durationMs = (request && typeof request.durationMs === "number" && request.durationMs > 0)
            ? Math.round(request.durationMs)
            : 4000;

        const uuid1 = generateUuidV4().toUpperCase();
        const uuid2 = generateUuidV4().toUpperCase();
        const url = "https://amp.shazam.com/discovery/v5/en/US/android/-/tag/" + uuid1 + "/" + uuid2;

        const body = JSON.stringify({
            signature: {
                uri: sigUri.trim(),
                samplems: durationMs
            },
            timestamp: Date.now(),
            timezone: "UTC"
        });

        let response;
        try {
            response = await host.httpFetch({
                url: url,
                method: "POST",
                headers: {
                    "User-Agent": SHAZAM_USER_AGENT,
                    "Content-Type": "application/json",
                    "Content-Language": "en-US"
                },
                body: body
            });
        } catch (err) {
            const msg = err && err.message ? String(err.message) : "Network error";
            host.log("WARN", "Shazam request failed: " + msg);
            return { status: "error", message: "Shazam network error: " + msg };
        }

        if (!response || response.status !== 200) {
            const code = response ? response.status : "unknown";
            host.log("WARN", "Shazam HTTP status " + code);
            return { status: "error", message: "Shazam HTTP error " + code };
        }

        let parsed;
        try {
            parsed = JSON.parse(response.body || "{}");
        } catch (err) {
            host.log("WARN", "Shazam returned invalid JSON");
            return { status: "error", message: "Shazam returned invalid JSON" };
        }

        if (!parsed || !Array.isArray(parsed.matches) || parsed.matches.length === 0 || !parsed.track) {
            return { status: "no_match" };
        }

        const track = parsed.track;
        const title = typeof track.title === "string" ? track.title.trim() : "";
        const artist = typeof track.subtitle === "string" ? track.subtitle.trim() : "";
        if (!title || !artist) {
            return { status: "no_match" };
        }

        const album = extractMetadataValue(track.sections, ["album"]);
        const isrc = typeof track.isrc === "string" && track.isrc.trim().length > 0
            ? track.isrc.trim().toUpperCase()
            : null;
        const coverUri = extractCoverUri(track);
        const releaseYear = extractReleaseYear(track.sections);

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
