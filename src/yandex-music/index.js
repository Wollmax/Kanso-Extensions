const YANDEX_API_BASE = "https://api.music.yandex.net";
const YANDEX_CLIENT_HEADER = "YandexMusicAndroid/24023621";
const YANDEX_SIGN_SECRET = "p93jhgh689SBReK6ghtw62";
const YANDEX_MD5_SALT = "XGRlBW9FXlekgbPrRHuSiA";

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes) {
    let out = "";
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
        const b0 = bytes[i];
        const hasB1 = i + 1 < len;
        const hasB2 = i + 2 < len;
        const b1 = hasB1 ? bytes[i + 1] : 0;
        const b2 = hasB2 ? bytes[i + 2] : 0;
        out += B64_ALPHABET[b0 >> 2];
        out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
        out += hasB1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : "=";
        out += hasB2 ? B64_ALPHABET[b2 & 0x3f] : "=";
    }
    return out;
}

function hexToBase64(hex) {
    const clean = String(hex || "").trim();
    if (clean.length % 2 !== 0) {
        throw new Error("Invalid hex digest length");
    }
    const bytes = new Array(clean.length / 2);
    for (let i = 0; i < clean.length; i += 2) {
        const byteVal = parseInt(clean.slice(i, i + 2), 16);
        if (isNaN(byteVal)) {
            throw new Error("Invalid hex character in digest");
        }
        bytes[i / 2] = byteVal;
    }
    return bytesToBase64(bytes);
}

function requireOAuthToken() {
    const raw = host.kvGet("oauth_token");
    const token = raw === null || raw === undefined ? "" : String(raw).trim();
    if (!token) {
        throw new Error("Укажите OAuth-токен в настройках плагина Яндекс Музыки");
    }
    return token;
}

function isPreferFlacEnabled() {
    const raw = host.kvGet("prefer_flac");
    if (raw === null || raw === undefined || raw === "") {
        return true;
    }
    const norm = String(raw).trim().toLowerCase();
    return norm !== "false" && norm !== "0" && norm !== "no";
}

function buildApiHeaders(token) {
    return {
        "Authorization": "OAuth " + token,
        "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER,
        "Accept": "application/json"
    };
}

async function apiGetJson(pathWithQuery) {
    const token = requireOAuthToken();
    const url = YANDEX_API_BASE + pathWithQuery;
    const response = await host.httpFetch(url, {
        method: "GET",
        headers: buildApiHeaders(token)
    });
    if (!response || !response.ok) {
        const status = response ? response.status : 0;
        if (status === 401 || status === 403) {
            throw new Error("Ошибка авторизации Яндекс Музыки (HTTP " + status + "). Проверьте OAuth-токен.");
        }
        let detail = "";
        if (response && response.body) {
            try {
                const errJson = JSON.parse(response.body);
                if (errJson && errJson.error) {
                    detail = errJson.error.message || errJson.error.name || "";
                }
            } catch (_ignored) {
                // Keep plain status fallback
            }
        }
        throw new Error("Yandex Music API error HTTP " + status + (detail ? ": " + detail : ""));
    }
    return JSON.parse(response.body);
}

function formatCoverUri(rawUri) {
    if (!rawUri) return null;
    const raw = String(rawUri).trim();
    if (!raw) return null;
    const sized = raw.replace("%%", "600x600");
    if (sized.indexOf("https://") === 0 || sized.indexOf("http://") === 0) {
        return sized;
    }
    if (sized.indexOf("//") === 0) {
        return "https:" + sized;
    }
    return "https://" + sized.replace(/^\/+/, "");
}

function joinArtists(artists, fallbackName) {
    if (Array.isArray(artists) && artists.length > 0) {
        const names = [];
        for (let i = 0; i < artists.length; i++) {
            const item = artists[i];
            const name = item && item.name ? String(item.name).trim() : "";
            if (name) names.push(name);
        }
        if (names.length > 0) {
            return names.join(", ");
        }
    }
    return fallbackName ? String(fallbackName).trim() : "Unknown Artist";
}

function firstArtistId(artists, fallbackId) {
    if (Array.isArray(artists) && artists.length > 0) {
        const first = artists[0];
        if (first && first.id !== undefined && first.id !== null) {
            return String(first.id);
        }
    }
    return fallbackId !== undefined && fallbackId !== null ? String(fallbackId) : undefined;
}

function extractReleaseYear(rawObj) {
    if (!rawObj) return undefined;
    if (rawObj.year !== undefined && rawObj.year !== null) {
        const y = Number(rawObj.year);
        if (y >= 1900 && y <= 2100) return y;
    }
    if (rawObj.releaseDate) {
        const m = String(rawObj.releaseDate).match(/\b(\d{4})\b/);
        if (m) {
            const y = Number(m[1]);
            if (y >= 1900 && y <= 2100) return y;
        }
    }
    return undefined;
}

function mapAlbumType(rawAlbum) {
    const raw = String((rawAlbum && (rawAlbum.metaType || rawAlbum.type)) || "").trim().toLowerCase();
    if (raw === "single") return "SINGLE";
    if (raw === "ep") return "EP";
    if (raw === "compilation") return "COMPILATION";
    return "ALBUM";
}

function buildTitleWithVersion(title, version) {
    const base = title ? String(title).trim() : "";
    const ver = version ? String(version).trim() : "";
    if (!ver || base.toLowerCase().indexOf(ver.toLowerCase()) >= 0) {
        return base;
    }
    return base + " (" + ver + ")";
}

function extractGenres(rawTrack, albumObj, fallbackAlbum) {
    const seen = {};
    const out = [];
    function pushGenre(val) {
        if (!val) return;
        if (Array.isArray(val)) {
            for (let i = 0; i < val.length; i++) {
                pushGenre(val[i]);
            }
            return;
        }
        if (typeof val === "object") {
            pushGenre(val.name || val.title || val.genre || val.tag || val.label);
            return;
        }
        const parts = String(val).split(/[,;|]/);
        for (let i = 0; i < parts.length; i++) {
            const clean = parts[i].trim();
            if (!clean) continue;
            const key = clean.toLowerCase();
            if (!seen[key]) {
                seen[key] = true;
                out.push(clean);
            }
        }
    }
    if (rawTrack) {
        pushGenre(rawTrack.genres);
        pushGenre(rawTrack.genre);
        if (Array.isArray(rawTrack.albums) && rawTrack.albums.length > 0 && rawTrack.albums[0]) {
            pushGenre(rawTrack.albums[0].genres);
            pushGenre(rawTrack.albums[0].genre);
        }
    }
    if (albumObj) {
        pushGenre(albumObj.genres);
        pushGenre(albumObj.genre);
    }
    if (fallbackAlbum) {
        pushGenre(fallbackAlbum.genres);
        pushGenre(fallbackAlbum.genre);
    }
    return out;
}

function mapTrack(rawTrack, fallbackAlbum, fallbackArtistName, fallbackArtistId, fallbackTrackNumber) {
    if (!rawTrack || rawTrack.id === undefined || rawTrack.id === null) return null;
    const title = buildTitleWithVersion(rawTrack.title || rawTrack.name, rawTrack.version);
    if (!title) return null;

    const albumObj = (Array.isArray(rawTrack.albums) && rawTrack.albums.length > 0)
        ? rawTrack.albums[0]
        : fallbackAlbum;
    const albumTitle = albumObj && albumObj.title ? buildTitleWithVersion(albumObj.title, albumObj.version) : undefined;
    const albumExternalId = albumObj && albumObj.id !== undefined && albumObj.id !== null
        ? String(albumObj.id)
        : undefined;
    const coverUri = formatCoverUri(
        rawTrack.coverUri ||
        (albumObj && albumObj.coverUri) ||
        rawTrack.ogImage
    );
    const trackNumber = rawTrack.trackPosition && rawTrack.trackPosition.index
        ? Number(rawTrack.trackPosition.index)
        : fallbackTrackNumber;

    const losslessPreferred = isPreferFlacEnabled();
    const out = {
        externalId: String(rawTrack.id),
        title: title,
        artist: joinArtists(rawTrack.artists, fallbackArtistName),
        durationMs: Math.max(0, Number(rawTrack.durationMs || 0)),
        isExplicit: rawTrack.contentWarning === "explicit",
        qualityTier: losslessPreferred ? "LOSSLESS" : "LOSSY"
    };
    const artistId = firstArtistId(rawTrack.artists, fallbackArtistId);
    if (artistId) out.artistExternalId = artistId;
    if (albumTitle) out.albumTitle = albumTitle;
    if (albumExternalId) out.albumExternalId = albumExternalId;
    if (trackNumber && trackNumber > 0) out.trackNumber = trackNumber;
    if (coverUri) out.coverUri = coverUri;
    const releaseYear = extractReleaseYear(rawTrack) || extractReleaseYear(albumObj);
    if (releaseYear) out.releaseYear = releaseYear;
    const rawIsrc = rawTrack.isrc ? String(rawTrack.isrc).trim().toUpperCase() : "";
    if (rawIsrc) out.isrc = rawIsrc;
    const genres = extractGenres(rawTrack, albumObj, fallbackAlbum);
    if (genres.length > 0) out.genres = genres;
    if (losslessPreferred) out.codec = "FLAC";
    return out;
}

function mapAlbum(rawAlbum, fallbackArtistName, fallbackArtistId) {
    if (!rawAlbum || rawAlbum.id === undefined || rawAlbum.id === null) return null;
    const title = buildTitleWithVersion(rawAlbum.title || rawAlbum.name, rawAlbum.version);
    if (!title) return null;
    const externalId = String(rawAlbum.id);
    const out = {
        externalId: externalId,
        title: title,
        artist: joinArtists(rawAlbum.artists, fallbackArtistName),
        trackCount: Math.max(0, Number(rawAlbum.trackCount || 0)),
        albumType: mapAlbumType(rawAlbum),
        externalUrl: "https://music.yandex.ru/album/" + externalId
    };
    const artistId = firstArtistId(rawAlbum.artists, fallbackArtistId);
    if (artistId) out.artistExternalId = artistId;
    const coverUri = formatCoverUri(rawAlbum.coverUri || rawAlbum.ogImage);
    if (coverUri) out.coverUri = coverUri;
    const releaseYear = extractReleaseYear(rawAlbum);
    if (releaseYear) out.releaseYear = releaseYear;
    return out;
}

function mapArtist(rawArtist) {
    if (!rawArtist || rawArtist.id === undefined || rawArtist.id === null) return null;
    const name = rawArtist.name ? String(rawArtist.name).trim() : "";
    if (!name) return null;
    const out = {
        externalId: String(rawArtist.id),
        name: name
    };
    const avatarUrl = formatCoverUri(
        (rawArtist.cover && rawArtist.cover.uri) ||
        rawArtist.coverUri ||
        rawArtist.ogImage
    );
    if (avatarUrl) out.avatarUrl = avatarUrl;
    return out;
}

function normalizeSearchType(filter) {
    const raw = String(filter || "all").trim().toLowerCase();
    if (raw === "track" || raw === "tracks") return "track";
    if (raw === "album" || raw === "albums") return "album";
    if (raw === "artist" || raw === "artists") return "artist";
    return "all";
}

async function performSearch(query, filter, page) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) {
        return { tracks: [], albums: [], artists: [] };
    }
    const ymType = normalizeSearchType(filter);
    const safePage = Math.max(0, Math.floor(Number(page) || 0));
    const url = "/search?text=" + encodeURIComponent(cleanQuery) +
        "&page=" + safePage +
        "&type=" + encodeURIComponent(ymType);
    const data = await apiGetJson(url);
    const result = (data && data.result) || {};

    const rawTracks = (result.tracks && Array.isArray(result.tracks.results)) ? result.tracks.results : [];
    const rawAlbums = (result.albums && Array.isArray(result.albums.results)) ? result.albums.results : [];
    const rawArtists = (result.artists && Array.isArray(result.artists.results)) ? result.artists.results : [];

    const tracks = [];
    for (let i = 0; i < rawTracks.length; i++) {
        const mapped = mapTrack(rawTracks[i]);
        if (mapped) tracks.push(mapped);
    }

    const albums = [];
    for (let i = 0; i < rawAlbums.length; i++) {
        const mapped = mapAlbum(rawAlbums[i]);
        if (mapped) albums.push(mapped);
    }

    const artists = [];
    for (let i = 0; i < rawArtists.length; i++) {
        const mapped = mapArtist(rawArtists[i]);
        if (mapped) artists.push(mapped);
    }

    return { tracks: tracks, albums: albums, artists: artists };
}

function signGetFileInfo(ts, trackId, quality, codecs, transports) {
    const message = String(ts) +
        String(trackId) +
        String(quality) +
        String(codecs).replace(/,/g, "") +
        String(transports).replace(/,/g, "");
    const hex = host.hmacSha256(YANDEX_SIGN_SECRET, message);
    return hexToBase64(hex).replace(/=+$/, "");
}

function signLyrics(trackId, timeStamp) {
    const message = String(trackId) + String(timeStamp);
    const hex = host.hmacSha256(YANDEX_SIGN_SECRET, message);
    return hexToBase64(hex);
}

function signDownloadInfoPath(path, s) {
    const normalizedPath = String(path || "");
    const cleanPath = normalizedPath.charAt(0) === "/" ? normalizedPath.slice(1) : normalizedPath;
    return host.md5(YANDEX_MD5_SALT + cleanPath + String(s || ""));
}

function normalizeCodec(rawCodec) {
    if (!rawCodec) return undefined;
    const lower = String(rawCodec).trim().toLowerCase();
    if (!lower) return undefined;
    if (lower.indexOf("flac") >= 0) return "flac";
    if (lower === "he-aac" || lower === "he-aac-mp4" || lower === "aac-mp4") return "aac";
    return lower;
}

function positiveIntOrUndefined(val) {
    const num = Number(val);
    return num > 0 ? Math.round(num) : undefined;
}

function decodeXmlEntities(value) {
    return String(value)
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;/g, "'");
}

function extractXmlTag(xml, tagName) {
    const re = new RegExp("<" + tagName + ">(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</" + tagName + ">", "i");
    const match = String(xml || "").match(re);
    if (!match) return "";
    const inner = match[1] !== undefined ? match[1] : match[2];
    return decodeXmlEntities(inner || "").trim();
}

function parseDownloadLocationPayload(bodyText) {
    const trimmed = String(bodyText || "").trim();
    if (!trimmed) {
        throw new Error("Empty download-info payload");
    }
    if (trimmed.charAt(0) === "{") {
        const obj = JSON.parse(trimmed);
        return {
            host: String(obj.host || "").trim(),
            path: String(obj.path || "").trim(),
            ts: String(obj.ts || "").trim(),
            s: String(obj.s || "").trim()
        };
    }
    return {
        host: extractXmlTag(trimmed, "host"),
        path: extractXmlTag(trimmed, "path"),
        ts: extractXmlTag(trimmed, "ts"),
        s: extractXmlTag(trimmed, "s")
    };
}

function scoreDownloadOption(opt) {
    if (!opt || !opt.downloadInfoUrl) return -1;
    const codec = String(opt.codec || "").toLowerCase();
    const bitrate = Number(opt.bitrateInKbps || 0);
    let score = bitrate;
    if (codec === "flac") score += 2000;
    else if (codec === "mp3") score += 1000;
    else if (codec === "aac") score += 800;
    return score;
}

function selectBestDownloadOption(options) {
    if (!Array.isArray(options) || options.length === 0) return null;
    const nonPreview = [];
    for (let i = 0; i < options.length; i++) {
        if (options[i] && !options[i].preview && options[i].downloadInfoUrl) {
            nonPreview.push(options[i]);
        }
    }
    const pool = nonPreview.length > 0 ? nonPreview : options;
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < pool.length; i++) {
        const s = scoreDownloadOption(pool[i]);
        if (s > bestScore) {
            bestScore = s;
            best = pool[i];
        }
    }
    return best;
}

async function resolveLosslessViaGetFileInfo(trackId) {
    const ts = Math.floor(Date.now() / 1000);
    const quality = "lossless";
    const codecs = "flac,flac-mp4,aac,he-aac,mp3";
    const transports = "encraw,raw";
    const sign = signGetFileInfo(ts, trackId, quality, codecs, transports);

    const query = "/get-file-info?ts=" + ts +
        "&trackId=" + encodeURIComponent(String(trackId)) +
        "&quality=" + quality +
        "&codecs=" + encodeURIComponent(codecs) +
        "&transports=" + encodeURIComponent(transports) +
        "&sign=" + encodeURIComponent(sign);

    const data = await apiGetJson(query);
    const result = (data && data.result) || data || {};
    let info = result.downloadInfo;
    if (Array.isArray(info)) {
        info = info[0];
    }
    if (!info || !info.url) {
        return null;
    }

    const transport = String(info.transport || "").trim().toLowerCase();
    const cleanKey = info.key !== undefined && info.key !== null
        ? String(info.key).replace(/\s+/g, "").trim().toLowerCase()
        : "";
    if (transport === "encraw" && cleanKey) {
        const resolved = {
            url: String(info.url),
            streamType: "PROGRESSIVE",
            codec: normalizeCodec(info.codec) || "flac",
            encryptionType: "AES_CTR",
            encryptionKeyHex: cleanKey
        };
        const cleanIv = info.iv !== undefined && info.iv !== null
            ? String(info.iv).replace(/\s+/g, "").trim().toLowerCase()
            : "";
        if (cleanIv) {
            resolved.encryptionIvHex = cleanIv;
        }
        const bitrate = positiveIntOrUndefined(info.bitrate);
        if (bitrate) resolved.bitrateKbps = bitrate;
        return resolved;
    }

    const resolved = {
        url: String(info.url),
        streamType: "PROGRESSIVE",
        codec: normalizeCodec(info.codec) || "flac"
    };
    const bitrate = positiveIntOrUndefined(info.bitrate);
    if (bitrate) resolved.bitrateKbps = bitrate;
    return resolved;
}

async function resolveFallbackViaDownloadInfo(trackId) {
    const data = await apiGetJson("/tracks/" + encodeURIComponent(String(trackId)) + "/download-info");
    const chosen = selectBestDownloadOption(data && data.result);
    if (!chosen || !chosen.downloadInfoUrl) {
        throw new Error("Не найдена ссылка download-info для трека " + trackId);
    }

    const token = requireOAuthToken();
    const infoResp = await host.httpFetch(String(chosen.downloadInfoUrl), {
        method: "GET",
        headers: {
            "Authorization": "OAuth " + token,
            "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER
        }
    });
    if (!infoResp || !infoResp.ok) {
        throw new Error("Не удалось загрузить downloadInfoUrl (HTTP " + (infoResp ? infoResp.status : 0) + ")");
    }

    const loc = parseDownloadLocationPayload(infoResp.body);
    if (!loc.host || !loc.path || !loc.ts || !loc.s) {
        throw new Error("Неполные данные downloadInfoUrl для трека " + trackId);
    }

    const md5Sign = signDownloadInfoPath(loc.path, loc.s);
    const normalizedPath = loc.path.charAt(0) === "/" ? loc.path : ("/" + loc.path);
    const directUrl = "https://" + loc.host + "/get-mp3/" + md5Sign + "/" + loc.ts + normalizedPath;

    const resolved = {
        url: directUrl,
        streamType: "PROGRESSIVE",
        codec: normalizeCodec(chosen.codec) || "mp3"
    };
    const bitrate = positiveIntOrUndefined(chosen.bitrateInKbps);
    if (bitrate) resolved.bitrateKbps = bitrate;
    return resolved;
}

async function fetchLyricsWithFormat(trackId, format) {
    const timeStamp = Math.floor(Date.now() / 1000);
    const sign = signLyrics(trackId, timeStamp);
    const query = "/tracks/" + encodeURIComponent(String(trackId)) +
        "/lyrics?format=" + encodeURIComponent(format) +
        "&timeStamp=" + timeStamp +
        "&sign=" + encodeURIComponent(sign);

    const data = await apiGetJson(query);
    const downloadUrl = data && data.result && data.result.downloadUrl
        ? String(data.result.downloadUrl).trim()
        : "";
    if (!downloadUrl) {
        return null;
    }

    const textResp = await host.httpFetch(downloadUrl, { method: "GET" });
    if (!textResp || !textResp.ok || !textResp.body) {
        return null;
    }
    const text = String(textResp.body).trim();
    return text ? text : null;
}

const NON_ALNUM_UNICODE_RE = (function () {
    try {
        return new RegExp("[^\\p{L}\\p{N}]+", "gu");
    } catch (_e) {
        return /[\s.,!?;:"'()\[\]{}\-_/\\|@#$%^&*+=~`<>«»—–…]+/g;
    }
})();

function normalizeMatchText(input) {
    return String(input || "")
        .toLowerCase()
        .replace(/ё/g, "е")
        .replace(NON_ALNUM_UNICODE_RE, " ")
        .trim()
        .replace(/\s+/g, " ");
}

function stripFeatFromTitle(rawTitle) {
    return String(rawTitle || "")
        .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\b[^\)\]]*[\)\]]/gi, " ")
        .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function extractPrimaryArtistName(rawArtist) {
    const trimmed = String(rawArtist || "").trim();
    if (!trimmed) return "";
    const withoutFeat = trimmed.split(/\s+(?:feat\.?|ft\.?|featuring)\s+/i)[0].trim();
    const firstComma = withoutFeat.split(/[,;]/)[0].trim();
    return firstComma || trimmed;
}

function splitAllArtistsNormalized(rawArtist) {
    const trimmed = String(rawArtist || "").trim();
    if (!trimmed) return [];
    const parts = trimmed.split(/(?:\s+(?:feat\.?|ft\.?|featuring)\s+|[,;])/i);
    const out = [];
    for (let i = 0; i < parts.length; i++) {
        const norm = normalizeMatchText(parts[i]);
        if (norm) out.push(norm);
    }
    return out;
}

function extractVariantSignature(rawTitle) {
    const lower = String(rawTitle || "").toLowerCase().replace(/ё/g, "е");
    const remix = /\b(?:remix|ремикс|rmx)\b/i.test(lower) ? "1" : "0";
    const live = /\b(?:live|лайв|концерт)\b/i.test(lower) ? "1" : "0";
    const acoustic = /\b(?:acoustic|акустик[а-я]*)\b/i.test(lower) ? "1" : "0";
    const slowed = /\bslowed\b/i.test(lower) ? "1" : "0";
    const sped = /\b(?:sped(?:\s*up)?|speed\s*up)\b/i.test(lower) ? "1" : "0";
    return remix + live + acoustic + slowed + sped;
}

function isSameTrackMatch(titleA, artistA, durationMsA, titleB, artistB, durationMsB) {
    if (extractVariantSignature(titleA) !== extractVariantSignature(titleB)) {
        return false;
    }
    const normTitleA = normalizeMatchText(stripFeatFromTitle(titleA));
    const normTitleB = normalizeMatchText(stripFeatFromTitle(titleB));
    if (!normTitleA || !normTitleB || normTitleA !== normTitleB) {
        return false;
    }
    const normPrimaryA = normalizeMatchText(extractPrimaryArtistName(artistA));
    const normPrimaryB = normalizeMatchText(extractPrimaryArtistName(artistB));
    if (!normPrimaryA || !normPrimaryB) {
        return false;
    }
    let artistMatches = normPrimaryA === normPrimaryB;
    if (!artistMatches) {
        const listA = splitAllArtistsNormalized(artistA);
        const listB = splitAllArtistsNormalized(artistB);
        artistMatches = listB.indexOf(normPrimaryA) >= 0 || listA.indexOf(normPrimaryB) >= 0;
    }
    if (!artistMatches) {
        return false;
    }
    const dA = Number(durationMsA || 0);
    const dB = Number(durationMsB || 0);
    if (dA > 0 && dB > 0 && Math.abs(dA - dB) > 15000) {
        return false;
    }
    return true;
}

function isAuthError(err) {
    const msg = err && err.message ? String(err.message) : String(err || "");
    return msg.indexOf("HTTP 401") >= 0 ||
        msg.indexOf("HTTP 403") >= 0 ||
        msg.indexOf("OAuth-токен") >= 0 ||
        msg.indexOf("Ошибка авторизации") >= 0;
}

async function resolveSeedToYandexTrackId(seed) {
    if (!seed) return null;
    const nativeId = seed.externalId ? String(seed.externalId).trim() : "";
    const providerId = seed.providerId ? String(seed.providerId).trim() : "";
    if (nativeId && (!providerId || providerId === "yandex-music")) {
        return nativeId;
    }

    const cleanTitle = stripFeatFromTitle(seed.title || "");
    const rawTitle = cleanTitle || String(seed.title || "").trim();
    const primaryArtist = extractPrimaryArtistName(seed.artist || "");
    const query = (rawTitle + (primaryArtist ? " " + primaryArtist : "")).trim();
    if (!query) return null;

    const searchRes = await performSearch(query, "track", 0);
    const candidates = (searchRes && Array.isArray(searchRes.tracks)) ? searchRes.tracks : [];
    const seedIsrc = seed.isrc ? String(seed.isrc).trim().toUpperCase() : "";
    const seedDuration = seed.durationMs ? Number(seed.durationMs) : 0;

    if (seedIsrc) {
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (c && c.isrc && String(c.isrc).trim().toUpperCase() === seedIsrc) {
                return c.externalId;
            }
        }
    }
    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c || !c.externalId) continue;
        if (isSameTrackMatch(seed.title, seed.artist, seedDuration, c.title, c.artist, c.durationMs)) {
            return c.externalId;
        }
    }
    return null;
}

async function fetchRelatedForYandexTrackId(trackId) {
    const encodedId = encodeURIComponent(String(trackId));
    const collected = [];
    const seenRawIds = {};
    let similarFailed = null;

    function pushRawTrack(rawTrack) {
        if (!rawTrack || rawTrack.id === undefined || rawTrack.id === null) return;
        const idStr = String(rawTrack.id).trim();
        if (!idStr || seenRawIds[idStr]) return;
        seenRawIds[idStr] = true;
        collected.push(rawTrack);
    }

    try {
        const simData = await apiGetJson("/tracks/" + encodedId + "/similar");
        const similarList = (simData && simData.result && Array.isArray(simData.result.similarTracks))
            ? simData.result.similarTracks
            : [];
        for (let i = 0; i < similarList.length; i++) {
            pushRawTrack(similarList[i]);
        }
    } catch (err) {
        if (isAuthError(err)) throw err;
        similarFailed = err;
        host.log("WARN", "Failed /tracks/" + trackId + "/similar: " + (err && err.message ? err.message : err));
    }

    if (collected.length < 5) {
        try {
            const rotorData = await apiGetJson("/rotor/station/track:" + encodedId + "/tracks");
            const sequence = (rotorData && rotorData.result && Array.isArray(rotorData.result.sequence))
                ? rotorData.result.sequence
                : [];
            for (let i = 0; i < sequence.length; i++) {
                const item = sequence[i];
                if (item && item.track) {
                    pushRawTrack(item.track);
                }
            }
        } catch (err) {
            if (isAuthError(err)) throw err;
            host.log("WARN", "Failed /rotor/station/track:" + trackId + "/tracks: " + (err && err.message ? err.message : err));
            if (similarFailed && collected.length === 0) {
                throw err;
            }
        }
    }

    const mapped = [];
    for (let i = 0; i < collected.length; i++) {
        const track = mapTrack(collected[i]);
        if (track) mapped.push(track);
    }
    return mapped;
}

const Plugin = {
    async search(query, filterOrLimit, pageOrOffset) {
        if (typeof filterOrLimit === "string") {
            return await performSearch(query, filterOrLimit, pageOrOffset || 0);
        }
        const limit = Number(filterOrLimit) || 25;
        const offset = Number(pageOrOffset) || 0;
        const page = Math.floor(offset / Math.max(1, limit));
        const res = await performSearch(query, "track", page);
        return res.tracks;
    },

    async searchTyped(query, filter, limit, offset) {
        const safeLimit = Math.max(1, Number(limit) || 20);
        const page = Math.floor((Number(offset) || 0) / safeLimit);
        return await performSearch(query, filter || "ALL", page);
    },

    async getArtist(artistId) {
        const cleanId = String(artistId || "").trim();
        if (!cleanId) {
            throw new Error("artistId не указан");
        }
        const data = await apiGetJson("/artists/" + encodeURIComponent(cleanId) + "/brief-info");
        const result = data && data.result;
        if (!result || !result.artist) {
            return null;
        }
        const artist = result.artist;
        const artistExtId = String(artist.id !== undefined && artist.id !== null ? artist.id : cleanId);
        const artistName = String(artist.name || "").trim();

        const popularTracks = [];
        const rawPopular = Array.isArray(result.popularTracks) ? result.popularTracks : [];
        for (let i = 0; i < rawPopular.length; i++) {
            const mapped = mapTrack(rawPopular[i], null, artistName, artistExtId);
            if (mapped) popularTracks.push(mapped);
        }

        const albums = [];
        const singlesAndEps = [];
        const rawAlbums = Array.isArray(result.albums) ? result.albums : [];
        for (let i = 0; i < rawAlbums.length; i++) {
            const rawAlbum = rawAlbums[i];
            const mapped = mapAlbum(rawAlbum, artistName, artistExtId);
            if (!mapped) continue;
            const kind = String((rawAlbum.metaType || rawAlbum.type) || "").trim().toLowerCase();
            if (kind === "single" || kind === "ep" || mapped.albumType === "SINGLE" || mapped.albumType === "EP") {
                singlesAndEps.push(mapped);
            } else {
                albums.push(mapped);
            }
        }

        const profile = {
            externalId: artistExtId,
            name: artistName,
            externalUrl: "https://music.yandex.ru/artist/" + artistExtId,
            popularTracks: popularTracks,
            albums: albums,
            singlesAndEps: singlesAndEps
        };
        const avatarUrl = formatCoverUri(
            (artist.cover && artist.cover.uri) ||
            artist.coverUri ||
            artist.ogImage
        );
        const bannerUrl = formatCoverUri(
            artist.backgroundImageUrl ||
            (artist.customWave && artist.customWave.backgroundImageUrl)
        );
        if (avatarUrl) profile.avatarUrl = avatarUrl;
        if (bannerUrl) profile.bannerUrl = bannerUrl;
        return profile;
    },

    async getAlbum(albumId) {
        const cleanId = String(albumId || "").trim();
        if (!cleanId) {
            throw new Error("albumId не указан");
        }
        const data = await apiGetJson("/albums/" + encodeURIComponent(cleanId) + "/with-tracks");
        const album = data && data.result;
        if (!album || !album.title) {
            return null;
        }

        const albumExtId = String(album.id !== undefined && album.id !== null ? album.id : cleanId);
        const albumTitle = buildTitleWithVersion(album.title, album.version);
        const albumArtistName = joinArtists(album.artists, "Unknown Artist");
        const albumArtistId = firstArtistId(album.artists);
        const coverUrl = formatCoverUri(album.coverUri || album.ogImage);

        const tracks = [];
        const volumes = Array.isArray(album.volumes) ? album.volumes : [];
        let seq = 1;
        for (let v = 0; v < volumes.length; v++) {
            const volume = Array.isArray(volumes[v]) ? volumes[v] : [];
            for (let t = 0; t < volume.length; t++) {
                const mapped = mapTrack(volume[t], album, albumArtistName, albumArtistId, seq);
                if (mapped) {
                    tracks.push(mapped);
                }
                seq++;
            }
        }

        const detail = {
            externalId: albumExtId,
            title: albumTitle,
            artistName: albumArtistName,
            albumType: mapAlbumType(album),
            externalUrl: "https://music.yandex.ru/album/" + albumExtId,
            tracks: tracks
        };
        if (albumArtistId) detail.artistExternalId = albumArtistId;
        if (coverUrl) detail.coverUrl = coverUrl;
        const releaseYear = extractReleaseYear(album);
        if (releaseYear) detail.releaseYear = releaseYear;
        return detail;
    },

    async getLyrics(trackId) {
        const cleanId = String(trackId || "").trim();
        if (!cleanId) return null;

        try {
            const lrc = await fetchLyricsWithFormat(cleanId, "LRC");
            if (lrc) return lrc;
        } catch (err) {
            if (err && err.message && err.message.indexOf("OAuth-токен") >= 0) {
                throw err;
            }
            host.log("WARN", "LRC lyrics unavailable for track " + cleanId + ", falling back to PLAIN");
        }

        try {
            return await fetchLyricsWithFormat(cleanId, "PLAIN");
        } catch (err) {
            if (err && err.message && err.message.indexOf("OAuth-токен") >= 0) {
                throw err;
            }
            host.log("WARN", "PLAIN lyrics unavailable for track " + cleanId);
            return null;
        }
    },

    async resolveStream(trackId, qualityPreference) {
        const cleanId = String(trackId || "").trim();
        if (!cleanId) {
            throw new Error("trackId не указан");
        }
        requireOAuthToken();

        const preferFlac = isPreferFlacEnabled() && String(qualityPreference || "").toUpperCase() !== "LOSSY";
        if (preferFlac) {
            try {
                const lossless = await resolveLosslessViaGetFileInfo(cleanId);
                if (lossless && lossless.url) {
                    return lossless;
                }
            } catch (err) {
                if (err && err.message && err.message.indexOf("OAuth-токен") >= 0) {
                    throw err;
                }
                host.log("WARN", "FLAC /get-file-info failed for track " + cleanId + ", falling back to download-info");
            }
        }

        return await resolveFallbackViaDownloadInfo(cleanId);
    },

    async getRelatedTracks(seeds, options) {
        requireOAuthToken();
        if (!Array.isArray(seeds) || seeds.length === 0) {
            return [];
        }

        const rawLimit = options && options.limit !== undefined ? Number(options.limit) : 25;
        const safeLimit = Math.max(1, Math.min(50, Math.floor(isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25)));

        const excludedIds = {};
        const excludedIsrcs = {};
        for (let i = 0; i < seeds.length; i++) {
            const s = seeds[i];
            if (!s) continue;
            const extId = s.externalId ? String(s.externalId).trim() : "";
            const provId = s.providerId ? String(s.providerId).trim() : "";
            if (extId && (!provId || provId === "yandex-music")) {
                excludedIds[extId] = true;
            }
            const isrc = s.isrc ? String(s.isrc).trim().toUpperCase() : "";
            if (isrc) {
                excludedIsrcs[isrc] = true;
            }
        }

        const boundedSeeds = seeds.slice(0, 4);
        const perSeedLists = [];
        let firstError = null;
        let anySucceeded = false;

        for (let i = 0; i < boundedSeeds.length; i++) {
            const seed = boundedSeeds[i];
            if (!seed) continue;
            try {
                const yandexTrackId = await resolveSeedToYandexTrackId(seed);
                if (!yandexTrackId) {
                    anySucceeded = true;
                    continue;
                }
                excludedIds[yandexTrackId] = true;
                const tracks = await fetchRelatedForYandexTrackId(yandexTrackId);
                anySucceeded = true;
                if (tracks.length > 0) {
                    perSeedLists.push(tracks);
                }
            } catch (err) {
                if (isAuthError(err)) {
                    throw err;
                }
                if (!firstError) {
                    firstError = err;
                }
                host.log("WARN", "getRelatedTracks seed failed: " + (err && err.message ? err.message : err));
            }
        }

        if (!anySucceeded && firstError) {
            throw firstError;
        }

        function isExcludedCandidate(track) {
            if (!track || !track.externalId) return true;
            if (excludedIds[track.externalId]) return true;
            if (track.isrc && excludedIsrcs[String(track.isrc).trim().toUpperCase()]) return true;
            for (let i = 0; i < seeds.length; i++) {
                const s = seeds[i];
                if (!s) continue;
                if (isSameTrackMatch(s.title, s.artist, s.durationMs, track.title, track.artist, track.durationMs)) {
                    return true;
                }
            }
            return false;
        }

        const result = [];
        const seenOutputIds = {};
        const cursors = new Array(perSeedLists.length);
        for (let i = 0; i < cursors.length; i++) {
            cursors[i] = 0;
        }

        while (result.length < safeLimit) {
            let addedInRound = false;
            for (let sIdx = 0; sIdx < perSeedLists.length; sIdx++) {
                const list = perSeedLists[sIdx];
                while (cursors[sIdx] < list.length) {
                    const candidate = list[cursors[sIdx]];
                    cursors[sIdx]++;
                    if (isExcludedCandidate(candidate)) continue;
                    if (seenOutputIds[candidate.externalId]) continue;
                    seenOutputIds[candidate.externalId] = true;
                    result.push(candidate);
                    addedInRound = true;
                    break;
                }
                if (result.length >= safeLimit) break;
            }
            if (!addedInRound) break;
        }

        return result;
    }
};
