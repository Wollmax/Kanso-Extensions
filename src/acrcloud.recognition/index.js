"use strict";

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8ToBytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
        let code = str.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
            const next = str.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
                out.push(
                    0xf0 | (code >> 18),
                    0x80 | ((code >> 12) & 0x3f),
                    0x80 | ((code >> 6) & 0x3f),
                    0x80 | (code & 0x3f)
                );
                i++;
            }
        } else {
            out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        }
    }
    return new Uint8Array(out);
}

function base64ToBytes(b64) {
    const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
    const len = clean.length;
    if (len === 0) return new Uint8Array(0);
    let pad = 0;
    if (clean[len - 1] === "=") pad++;
    if (len > 1 && clean[len - 2] === "=") pad++;
    const outLen = ((len * 3) >> 2) - pad;
    const out = new Uint8Array(outLen);
    let outIdx = 0;
    for (let i = 0; i < len; i += 4) {
        const c1 = B64_CHARS.indexOf(clean[i]);
        const c2 = B64_CHARS.indexOf(clean[i + 1]);
        const c3 = clean[i + 2] === "=" ? 0 : B64_CHARS.indexOf(clean[i + 2]);
        const c4 = clean[i + 3] === "=" ? 0 : B64_CHARS.indexOf(clean[i + 3]);
        const triple = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
        if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
        if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
        if (outIdx < outLen) out[outIdx++] = triple & 0xff;
    }
    return out;
}

function bytesToBase64(bytes) {
    let out = "";
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
        const b0 = bytes[i];
        const hasB1 = i + 1 < len;
        const hasB2 = i + 2 < len;
        const b1 = hasB1 ? bytes[i + 1] : 0;
        const b2 = hasB2 ? bytes[i + 2] : 0;
        const triple = (b0 << 16) | (b1 << 8) | b2;
        out += B64_CHARS[(triple >> 18) & 0x3f];
        out += B64_CHARS[(triple >> 12) & 0x3f];
        out += hasB1 ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
        out += hasB2 ? B64_CHARS[triple & 0x3f] : "=";
    }
    return out;
}

function rotl32(val, bits) {
    return ((val << bits) | (val >>> (32 - bits))) >>> 0;
}

function sha1Bytes(input) {
    const msgLen = input.length;
    const bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
    const bitLenLo = (msgLen * 8) >>> 0;
    const paddedLen = (((msgLen + 8) >> 6) + 1) << 6;
    const padded = new Uint8Array(paddedLen);
    padded.set(input, 0);
    padded[msgLen] = 0x80;
    padded[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
    padded[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
    padded[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
    padded[paddedLen - 5] = bitLenHi & 0xff;
    padded[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
    padded[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
    padded[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
    padded[paddedLen - 1] = bitLenLo & 0xff;

    let h0 = 0x67452301;
    let h1 = 0xefcdab89;
    let h2 = 0x98badcfe;
    let h3 = 0x10325476;
    let h4 = 0xc3d2e1f0;
    const w = new Uint32Array(80);

    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            const j = offset + i * 4;
            w[i] = ((padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]) >>> 0;
        }
        for (let i = 16; i < 80; i++) {
            w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        }
        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        for (let i = 0; i < 80; i++) {
            let f;
            let k;
            if (i < 20) {
                f = (b & c) | ((~b) & d);
                k = 0x5a827999;
            } else if (i < 40) {
                f = b ^ c ^ d;
                k = 0x6ed9eba1;
            } else if (i < 60) {
                f = (b & c) | (b & d) | (c & d);
                k = 0x8f1bbcdc;
            } else {
                f = b ^ c ^ d;
                k = 0xca62c1d6;
            }
            const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
            e = d;
            d = c;
            c = rotl32(b, 30);
            b = a;
            a = temp;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
    }

    const digest = new Uint8Array(20);
    const words = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 5; i++) {
        digest[i * 4] = (words[i] >>> 24) & 0xff;
        digest[i * 4 + 1] = (words[i] >>> 16) & 0xff;
        digest[i * 4 + 2] = (words[i] >>> 8) & 0xff;
        digest[i * 4 + 3] = words[i] & 0xff;
    }
    return digest;
}

function hmacSha1Base64(secretStr, msgStr) {
    let keyBytes = utf8ToBytes(secretStr);
    if (keyBytes.length > 64) {
        keyBytes = sha1Bytes(keyBytes);
    }
    const oPad = new Uint8Array(64);
    const iPad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
        const k = i < keyBytes.length ? keyBytes[i] : 0;
        oPad[i] = k ^ 0x5c;
        iPad[i] = k ^ 0x36;
    }
    const msgBytes = utf8ToBytes(msgStr);
    const inner = new Uint8Array(64 + msgBytes.length);
    inner.set(iPad, 0);
    inner.set(msgBytes, 64);
    const innerHash = sha1Bytes(inner);

    const outer = new Uint8Array(64 + innerHash.length);
    outer.set(oPad, 0);
    outer.set(innerHash, 64);
    return bytesToBase64(sha1Bytes(outer));
}

function buildMultipartBodyBase64(boundary, fields, fileFieldName, fileName, fileMime, fileBytes) {
    const chunks = [];
    let totalLen = 0;
    function pushBytes(arr) {
        chunks.push(arr);
        totalLen += arr.length;
    }

    const keys = Object.keys(fields);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const part = "--" + boundary + "\r\n" +
            "Content-Disposition: form-data; name=\"" + k + "\"\r\n\r\n" +
            String(fields[k]) + "\r\n";
        pushBytes(utf8ToBytes(part));
    }

    const fileHeader = "--" + boundary + "\r\n" +
        "Content-Disposition: form-data; name=\"" + fileFieldName + "\"; filename=\"" + fileName + "\"\r\n" +
        "Content-Type: " + fileMime + "\r\n\r\n";
    pushBytes(utf8ToBytes(fileHeader));
    pushBytes(fileBytes);
    pushBytes(utf8ToBytes("\r\n--" + boundary + "--\r\n"));

    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
        combined.set(chunks[i], offset);
        offset += chunks[i].length;
    }
    return bytesToBase64(combined);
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

function extractCoverUri(music) {
    const ext = music && music.external_metadata ? music.external_metadata : null;
    if (!ext) return null;
    const spotifyImages = ext.spotify && ext.spotify.album && Array.isArray(ext.spotify.album.images)
        ? ext.spotify.album.images
        : null;
    const spotifyUrl = spotifyImages && spotifyImages.length > 0 && spotifyImages[0]
        ? spotifyImages[0].url
        : null;
    const deezerAlbum = ext.deezer && ext.deezer.album ? ext.deezer.album : null;
    const candidates = [
        spotifyUrl,
        deezerAlbum && deezerAlbum.cover_xl,
        deezerAlbum && deezerAlbum.cover_big,
        deezerAlbum && deezerAlbum.cover_medium,
        deezerAlbum && deezerAlbum.cover
    ];
    for (let i = 0; i < candidates.length; i++) {
        const clean = sanitizeHttpsUrl(candidates[i]);
        if (clean) return clean;
    }
    return null;
}

function extractReleaseYear(music) {
    const raw = music && typeof music.release_date === "string" ? music.release_date : null;
    if (!raw) return null;
    const match = /\b(19\d{2}|20\d{2}|2100)\b/.exec(raw);
    if (!match) return null;
    const year = parseInt(match[1], 10);
    return year >= 1900 && year <= 2100 ? year : null;
}

const Plugin = {
    async recognize(request) {
        const wavBase64 = request && (typeof request.data === "string" ? request.data : request.payload);
        if (!wavBase64 || typeof wavBase64 !== "string" || wavBase64.trim().length === 0) {
            return { status: "error", message: "Missing wav_pcm16_16k_base64 payload" };
        }

        const apiHostRaw = host.kvGet("host") || "identify-eu-west-1.acrcloud.com";
        const apiHost = apiHostRaw.replace(/^https?:\/\//i, "").replace(/\/+$/, "").trim();
        const accessKey = (host.kvGet("accessKey") || "").trim();
        const accessSecret = (host.kvGet("accessSecret") || "").trim();

        if (!apiHost || !accessKey || !accessSecret) {
            return {
                status: "error",
                message: "ACRCloud requires host, accessKey, and accessSecret in plugin settings"
            };
        }

        const wavBytes = base64ToBytes(wavBase64.trim());
        if (wavBytes.length === 0) {
            return { status: "error", message: "Decoded WAV payload is empty" };
        }

        const httpMethod = "POST";
        const httpUri = "/v1/identify";
        const dataType = "audio";
        const signatureVersion = "1";
        const timestamp = String(Math.floor(Date.now() / 1000));
        const stringToSign = [
            httpMethod,
            httpUri,
            accessKey,
            dataType,
            signatureVersion,
            timestamp
        ].join("\n");
        const signature = hmacSha1Base64(accessSecret, stringToSign);

        const boundary = "----SonanceACRBoundary" + String(Date.now());
        const bodyBase64 = buildMultipartBodyBase64(
            boundary,
            {
                access_key: accessKey,
                sample_bytes: wavBytes.length,
                timestamp: timestamp,
                signature: signature,
                data_type: dataType,
                signature_version: signatureVersion
            },
            "sample",
            "sample.wav",
            "audio/wav",
            wavBytes
        );

        let response;
        try {
            response = await host.httpFetch({
                url: "https://" + apiHost + httpUri,
                method: "POST",
                headers: {
                    "Content-Type": "multipart/form-data; boundary=" + boundary,
                    "Accept": "application/json"
                },
                bodyBase64: bodyBase64
            });
        } catch (err) {
            const msg = err && err.message ? String(err.message) : "Network error";
            host.log("WARN", "ACRCloud request failed: " + msg);
            return { status: "error", message: "ACRCloud network error: " + msg };
        }

        if (!response || response.status !== 200) {
            const code = response ? response.status : "unknown";
            host.log("WARN", "ACRCloud HTTP status " + code);
            return { status: "error", message: "ACRCloud HTTP error " + code };
        }

        let parsed;
        try {
            parsed = JSON.parse(response.body || "{}");
        } catch (err) {
            host.log("WARN", "ACRCloud returned invalid JSON");
            return { status: "error", message: "ACRCloud returned invalid JSON" };
        }

        const statusObj = parsed && parsed.status ? parsed.status : null;
        const statusCode = statusObj && typeof statusObj.code === "number" ? statusObj.code : -1;
        if (statusCode === 1001) {
            return { status: "no_match" };
        }
        if (statusCode !== 0) {
            const msg = statusObj && statusObj.msg ? String(statusObj.msg) : "Unknown error";
            return { status: "error", message: "ACRCloud error " + statusCode + ": " + msg };
        }

        const musicList = parsed.metadata && Array.isArray(parsed.metadata.music)
            ? parsed.metadata.music
            : null;
        if (!musicList || musicList.length === 0) {
            return { status: "no_match" };
        }

        const music = musicList[0];
        const title = typeof music.title === "string" ? music.title.trim() : "";
        let artist = "";
        if (Array.isArray(music.artists) && music.artists.length > 0) {
            const names = [];
            for (let i = 0; i < music.artists.length; i++) {
                const n = music.artists[i] && typeof music.artists[i].name === "string"
                    ? music.artists[i].name.trim()
                    : "";
                if (n) names.push(n);
            }
            artist = names.join(", ");
        }
        if (!title || !artist) {
            return { status: "no_match" };
        }

        const album = music.album && typeof music.album.name === "string" && music.album.name.trim().length > 0
            ? music.album.name.trim()
            : null;
        const isrc = music.external_ids && typeof music.external_ids.isrc === "string" && music.external_ids.isrc.trim().length > 0
            ? music.external_ids.isrc.trim().toUpperCase()
            : null;

        return {
            status: "found",
            title: title,
            artist: artist,
            album: album,
            isrc: isrc,
            coverUri: extractCoverUri(music),
            releaseYear: extractReleaseYear(music)
        };
    }
};
