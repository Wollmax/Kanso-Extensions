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

const RELATED_MAX_SEEDS = 3;

function normalizeForMatch(value) {
    return String(value === null || value === undefined ? "" : value)
        .toLowerCase()
        .replace(/ё/g, "е")
        .replace(/\([^)]*\)/g, " ")
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/[^a-z0-9\u0400-\u04ff]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function primaryArtistName(value) {
    let raw = "";
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const item = value[i];
            const name = (item && typeof item === "object")
                ? String(item.name || "").trim()
                : String(item === null || item === undefined ? "" : item).trim();
            if (name) {
                raw = name;
                break;
            }
        }
    } else {
        raw = value === null || value === undefined ? "" : String(value).trim();
    }
    if (!raw) return "";
    const parts = raw.split(/\s*(?:[,;&]|\b(?:feat\.?|ft\.?|featuring)\b)\s*/i);
    const first = parts[0] ? String(parts[0]).trim() : "";
    return first || raw;
}

function isYandexSeed(seed) {
    if (!seed) return false;
    const provider = String(seed.providerId || seed.provider_id || seed.pluginId || "").trim().toLowerCase();
    return provider.indexOf("yandex") >= 0;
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

function isAuthError(err) {
    const msg = err && err.message ? String(err.message) : String(err || "");
    return msg.indexOf("OAuth-токен") >= 0 ||
        msg.indexOf("HTTP 401") >= 0 ||
        msg.indexOf("HTTP 403") >= 0 ||
        msg.indexOf("Ошибка авторизации") >= 0;
}

async function resolveYandexSeedTrackId(seed) {
    if (!seed) return null;
    const rawId = String(seed.externalId || seed.id || "").trim();
    if (isYandexSeed(seed) && /^\d+$/.test(rawId)) {
        return rawId;
    }

    const rawTitle = String(seed.title || seed.name || "").trim();
    const rawArtist = primaryArtistName(seed.artist !== undefined ? seed.artist : seed.artists);
    const query = (rawArtist ? rawArtist + " " + rawTitle : rawTitle).trim();
    if (!query || !rawTitle) return null;

    const searchRes = await performSearch(query, "track", 0);
    const candidates = (searchRes && Array.isArray(searchRes.tracks)) ? searchRes.tracks : [];
    if (candidates.length === 0) return null;

    const seedIsrc = seed.isrc ? String(seed.isrc).trim().toUpperCase() : "";
    if (seedIsrc) {
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (c && c.externalId && c.isrc && String(c.isrc).trim().toUpperCase() === seedIsrc) {
                return String(c.externalId);
            }
        }
    }

    const normTargetTitle = normalizeForMatch(rawTitle);
    const normTargetArtist = normalizeForMatch(rawArtist);
    const targetVariant = extractVariantSignature(rawTitle);
    const seedDuration = Number(seed.durationMs || seed.duration_ms || 0);
    if (!normTargetTitle) return null;

    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c || !c.externalId) continue;
        if (extractVariantSignature(c.title) !== targetVariant) continue;

        const normCandTitle = normalizeForMatch(c.title);
        if (!normCandTitle) continue;
        const titleMatched = normCandTitle === normTargetTitle ||
            (normCandTitle.length >= 4 &&
                normTargetTitle.length >= 4 &&
                (normCandTitle.indexOf(normTargetTitle) >= 0 || normTargetTitle.indexOf(normCandTitle) >= 0));
        if (!titleMatched) continue;

        if (normTargetArtist) {
            const normCandArtist = normalizeForMatch(primaryArtistName(c.artist));
            const artistMatched = Boolean(normCandArtist) && (
                normCandArtist === normTargetArtist ||
                normCandArtist.indexOf(normTargetArtist) >= 0 ||
                normTargetArtist.indexOf(normCandArtist) >= 0
            );
            if (!artistMatched) continue;
        }

        const candDuration = Number(c.durationMs || 0);
        if (seedDuration > 0 && candDuration > 0 && Math.abs(seedDuration - candDuration) > 15000) {
            continue;
        }
        return String(c.externalId);
    }

    return null;
}

async function fetchYandexRelatedForTrack(trackId) {
    const encodedId = encodeURIComponent(String(trackId));
    const tracks = [];
    const seenIds = {};
    let rotorError = null;
    let similarError = null;

    function pushRawTrack(rawTrack) {
        if (!rawTrack || rawTrack.available === false) return;
        const mapped = mapTrack(rawTrack);
        if (!mapped || !mapped.externalId || seenIds[mapped.externalId]) return;
        seenIds[mapped.externalId] = true;
        tracks.push(mapped);
    }

    try {
        const rotorData = await apiGetJson("/rotor/station/track:" + encodedId + "/tracks?settings2=true");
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
        rotorError = err;
        host.log("WARN", "Failed /rotor/station/track:" + trackId + "/tracks: " + (err && err.message ? err.message : err));
    }

    if (tracks.length < 10) {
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
            similarError = err;
            host.log("WARN", "Failed /tracks/" + trackId + "/similar: " + (err && err.message ? err.message : err));
        }
    }

    if (rotorError && similarError && tracks.length === 0) {
        throw similarError;
    }

    return tracks;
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

        let rawLimit = 25;
        if (typeof options === "number") {
            rawLimit = options;
        } else if (options && options.limit !== undefined && options.limit !== null) {
            rawLimit = Number(options.limit);
        }
        const limit = Math.max(1, Math.min(50, Math.floor(isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 25)));

        const seedSlice = seeds.slice(0, 10);
        const excludedIds = {};
        const excludedSignatures = {};
        const excludedIsrcs = {};

        for (let i = 0; i < seedSlice.length; i++) {
            const s = seedSlice[i];
            if (!s) continue;
            if (isYandexSeed(s)) {
                const extId = String(s.externalId || s.id || "").trim();
                if (extId) {
                    excludedIds[extId] = true;
                }
            }
            const sTitle = normalizeForMatch(s.title || s.name);
            const sArtist = normalizeForMatch(primaryArtistName(s.artist !== undefined ? s.artist : s.artists));
            if (sTitle && sArtist) {
                excludedSignatures[sTitle + "::" + sArtist] = true;
            }
            const isrc = s.isrc ? String(s.isrc).trim().toUpperCase() : "";
            if (isrc) {
                excludedIsrcs[isrc] = true;
            }
        }

        const batches = [];
        const resolvedSeedIds = {};
        let resolvedAttemptCount = 0;
        let lastError = null;

        for (let i = 0; i < seedSlice.length; i++) {
            if (resolvedAttemptCount >= RELATED_MAX_SEEDS) break;
            const seed = seedSlice[i];
            if (!seed) continue;
            try {
                const yandexId = await resolveYandexSeedTrackId(seed);
                if (!yandexId) continue;
                const cleanYandexId = String(yandexId).trim();
                if (!cleanYandexId || resolvedSeedIds[cleanYandexId]) continue;

                resolvedSeedIds[cleanYandexId] = true;
                excludedIds[cleanYandexId] = true;
                resolvedAttemptCount++;

                const batch = await fetchYandexRelatedForTrack(cleanYandexId);
                if (Array.isArray(batch) && batch.length > 0) {
                    batches.push(batch);
                }
            } catch (err) {
                if (isAuthError(err)) {
                    throw err;
                }
                lastError = err;
                host.log("WARN", "getRelatedTracks seed failed: " + (err && err.message ? err.message : err));
            }
        }

        if (batches.length === 0 && lastError) {
            throw lastError;
        }

        const result = [];
        const seenOutputIds = {};
        const seenSignatures = {};
        const cursors = new Array(batches.length);
        for (let i = 0; i < cursors.length; i++) {
            cursors[i] = 0;
        }

        while (result.length < limit) {
            let addedInRound = false;
            for (let bIdx = 0; bIdx < batches.length; bIdx++) {
                const batch = batches[bIdx];
                while (cursors[bIdx] < batch.length) {
                    const candidate = batch[cursors[bIdx]];
                    cursors[bIdx]++;
                    if (!candidate || !candidate.externalId) continue;
                    const candId = String(candidate.externalId).trim();
                    if (!candId || excludedIds[candId] || seenOutputIds[candId]) continue;
                    if (candidate.isrc && excludedIsrcs[String(candidate.isrc).trim().toUpperCase()]) continue;

                    const cTitle = normalizeForMatch(candidate.title);
                    const cArtist = normalizeForMatch(primaryArtistName(candidate.artist));
                    const sig = (cTitle && cArtist) ? (cTitle + "::" + cArtist) : "";
                    if (sig && (excludedSignatures[sig] || seenSignatures[sig])) continue;

                    seenOutputIds[candId] = true;
                    if (sig) seenSignatures[sig] = true;
                    result.push(candidate);
                    addedInRound = true;
                    break;
                }
                if (result.length >= limit) break;
            }
            if (!addedInRound) break;
        }

        return result.slice(0, limit);
    },

    canHandleImportUrl(url) {
        return Boolean(parseYandexPlaylistUrl(url));
    },

    async resolveImportUrl(url) {
        const parsed = parseYandexPlaylistUrl(url);
        if (!parsed) {
            throw new Error("Неподдерживаемая ссылка Яндекс Музыки. Ожидается ссылка на плейлист.");
        }
        let playlistObj = null;
        if (parsed.type === "owner_kind") {
            const data = await apiGetJsonOptionalAuth(
                "/users/" + encodeURIComponent(parsed.owner) + "/playlists/" + encodeURIComponent(parsed.kind) + "?rich-tracks=true"
            );
            playlistObj = data && data.result ? data.result : null;
        } else if (parsed.type === "uuid") {
            const data = await apiGetJsonOptionalAuth("/playlist/" + encodeURIComponent(parsed.uuid));
            playlistObj = data && data.result ? data.result : null;
        }
        if (!playlistObj) {
            throw new Error("Не удалось загрузить плейлист Яндекс Музыки");
        }
        const rawTracks = Array.isArray(playlistObj.tracks) ? playlistObj.tracks : [];
        const tracks = [];
        for (let i = 0; i < rawTracks.length; i++) {
            const entry = rawTracks[i];
            const trackObj = entry && entry.track ? entry.track : entry;
            const mapped = mapYandexImportTrack(trackObj);
            if (mapped) tracks.push(mapped);
        }
        const ownerLogin = (playlistObj.owner && playlistObj.owner.login) ? String(playlistObj.owner.login) : (parsed.owner || "ym");
        const kindStr = playlistObj.kind !== undefined && playlistObj.kind !== null ? String(playlistObj.kind) : (parsed.uuid || "playlist");
        return {
            collections: [
                {
                    id: ownerLogin + ":" + kindStr,
                    kind: "PLAYLIST",
                    platform: "YANDEX_MUSIC",
                    name: playlistObj.title ? String(playlistObj.title).trim() : "Плейлист Яндекс Музыки",
                    description: playlistObj.description ? String(playlistObj.description).trim() : null,
                    tracks: tracks,
                    totalCount: tracks.length
                }
            ]
        };
    },

    async listImportCollections() {
        const account = await apiGetJson("/account/status");
        const uid = account && account.result && account.result.account && account.result.account.uid;
        if (!uid) {
            throw new Error("Не удалось определить аккаунт Яндекс Музыки");
        }
        const collections = [];
        try {
            const likesRes = await apiGetJson("/users/" + encodeURIComponent(String(uid)) + "/likes/tracks");
            const likedList = likesRes && likesRes.result && likesRes.result.library && Array.isArray(likesRes.result.library.tracks)
                ? likesRes.result.library.tracks
                : [];
            collections.push({
                id: "likes",
                kind: "LIKED_TRACKS",
                platform: "YANDEX_MUSIC",
                name: "Мне нравится",
                trackCount: likedList.length
            });
        } catch (err) {
            host.log("WARN", "Failed to load YM likes count: " + (err && err.message ? err.message : err));
        }

        const playlistsRes = await apiGetJson("/users/" + encodeURIComponent(String(uid)) + "/playlists/list");
        const list = playlistsRes && Array.isArray(playlistsRes.result) ? playlistsRes.result : [];
        for (let i = 0; i < list.length; i++) {
            const pl = list[i];
            if (!pl || pl.kind === undefined || pl.kind === null) continue;
            collections.push({
                id: String(uid) + ":" + String(pl.kind),
                kind: "PLAYLIST",
                platform: "YANDEX_MUSIC",
                name: pl.title ? String(pl.title).trim() : ("Плейлист #" + pl.kind),
                description: pl.description ? String(pl.description).trim() : null,
                trackCount: typeof pl.trackCount === "number" ? pl.trackCount : null
            });
        }
        return { collections: collections };
    },

    async fetchImportCollection(collectionId, cursor) {
        const offset = Math.max(0, parseInt(cursor || "0", 10) || 0);
        const pageSize = 100;
        if (collectionId === "likes") {
            const account = await apiGetJson("/account/status");
            const uid = account && account.result && account.result.account && account.result.account.uid;
            if (!uid) {
                throw new Error("Не удалось определить аккаунт Яндекс Музыки");
            }
            const likesRes = await apiGetJson("/users/" + encodeURIComponent(String(uid)) + "/likes/tracks");
            const likedItems = likesRes && likesRes.result && likesRes.result.library && Array.isArray(likesRes.result.library.tracks)
                ? likesRes.result.library.tracks
                : [];
            const slice = likedItems.slice(offset, offset + pageSize);
            const ids = [];
            for (let i = 0; i < slice.length; i++) {
                if (slice[i] && slice[i].id) ids.push(String(slice[i].id));
            }
            const tracks = ids.length > 0 ? await fetchYandexTracksByIds(ids) : [];
            const nextOffset = offset + slice.length;
            return {
                id: "likes",
                kind: "LIKED_TRACKS",
                platform: "YANDEX_MUSIC",
                name: "Мне нравится (Яндекс Музыка)",
                tracks: tracks,
                nextCursor: nextOffset < likedItems.length ? String(nextOffset) : null,
                totalCount: likedItems.length
            };
        }

        const parts = String(collectionId || "").split(":");
        if (parts.length < 2) {
            throw new Error("Некорректный идентификатор плейлиста Яндекс Музыки");
        }
        const owner = parts[0];
        const kind = parts[1];
        const data = await apiGetJsonOptionalAuth(
            "/users/" + encodeURIComponent(owner) + "/playlists/" + encodeURIComponent(kind) + "?rich-tracks=false"
        );
        const pl = data && data.result ? data.result : null;
        if (!pl) {
            throw new Error("Плейлист не найден");
        }
        const rawRefs = Array.isArray(pl.tracks) ? pl.tracks : [];
        const slice = rawRefs.slice(offset, offset + pageSize);
        const ids = [];
        for (let i = 0; i < slice.length; i++) {
            const item = slice[i];
            const id = item && item.id ? item.id : (item && item.track && item.track.id ? item.track.id : null);
            if (id !== null && id !== undefined) ids.push(String(id));
        }
        const tracks = ids.length > 0 ? await fetchYandexTracksByIds(ids) : [];
        const nextOffset = offset + slice.length;
        return {
            id: collectionId,
            kind: "PLAYLIST",
            platform: "YANDEX_MUSIC",
            name: pl.title ? String(pl.title).trim() : "Плейлист Яндекс Музыки",
            description: pl.description ? String(pl.description).trim() : null,
            tracks: tracks,
            nextCursor: nextOffset < rawRefs.length ? String(nextOffset) : null,
            totalCount: rawRefs.length
        };
    }
};

function parseYandexPlaylistUrl(rawUrl) {
    const url = String(rawUrl || "").trim();
    const userMatch = /^https?:\/\/music\.yandex\.(?:ru|com|by|kz)\/users\/([^/?#]+)\/playlists\/(\d+)/i.exec(url);
    if (userMatch) {
        return {
            type: "owner_kind",
            owner: decodeURIComponent(userMatch[1]),
            kind: userMatch[2]
        };
    }
    const uuidMatch = /^https?:\/\/music\.yandex\.(?:ru|com|by|kz)\/playlists\/([a-zA-Z0-9._-]+)/i.exec(url);
    if (uuidMatch) {
        return {
            type: "uuid",
            uuid: uuidMatch[1]
        };
    }
    return null;
}

async function apiGetJsonOptionalAuth(pathWithQuery) {
    const raw = host.kvGet("oauth_token");
    const token = raw === null || raw === undefined ? "" : String(raw).trim();
    if (token) {
        return await apiGetJson(pathWithQuery);
    }
    const response = await host.httpFetch(YANDEX_API_BASE + pathWithQuery, {
        method: "GET",
        headers: {
            "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER,
            "Accept": "application/json"
        }
    });
    if (!response || !response.ok) {
        const status = response ? response.status : 0;
        throw new Error("Yandex Music API error HTTP " + status);
    }
    return JSON.parse(response.body);
}

async function fetchYandexTracksByIds(ids) {
    const raw = host.kvGet("oauth_token");
    const token = raw === null || raw === undefined ? "" : String(raw).trim();
    const headers = {
        "X-Yandex-Music-Client": YANDEX_CLIENT_HEADER,
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept": "application/json"
    };
    if (token) {
        headers["Authorization"] = "OAuth " + token;
    }
    const body = "track-ids=" + encodeURIComponent(ids.join(","));
    const response = await host.httpFetch(YANDEX_API_BASE + "/tracks", {
        method: "POST",
        headers: headers,
        body: body
    });
    if (!response || !response.ok) {
        const status = response ? response.status : 0;
        throw new Error("Yandex Music /tracks HTTP " + status);
    }
    const parsed = JSON.parse(response.body);
    const list = parsed && Array.isArray(parsed.result) ? parsed.result : [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
        const mapped = mapYandexImportTrack(list[i]);
        if (mapped) out.push(mapped);
    }
    return out;
}

function mapYandexImportTrack(rawTrack) {
    if (!rawTrack || !rawTrack.title) return null;
    const title = buildTitleWithVersion(rawTrack.title, rawTrack.version);
    if (!title) return null;
    const artist = joinArtists(rawTrack.artists, "Unknown Artist");
    const firstAlbum = Array.isArray(rawTrack.albums) && rawTrack.albums.length > 0 ? rawTrack.albums[0] : null;
    const albumTitle = firstAlbum && firstAlbum.title ? String(firstAlbum.title).trim() : null;
    const coverUri = formatCoverUri(rawTrack.coverUri || (firstAlbum && firstAlbum.coverUri));
    const durationMs = typeof rawTrack.durationMs === "number" ? Math.max(0, Math.round(rawTrack.durationMs)) : 0;
    const idStr = rawTrack.id !== undefined && rawTrack.id !== null ? String(rawTrack.id) : null;
    return {
        title: title,
        artist: artist,
        albumTitle: albumTitle,
        durationMs: durationMs,
        coverUri: coverUri,
        sourcePlatform: "YANDEX_MUSIC",
        sourceExternalId: idStr,
        sourceUrl: idStr ? ("https://music.yandex.ru/track/" + idStr) : null
    };
}
