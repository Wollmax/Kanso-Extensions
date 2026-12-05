/**
 * Kanso Extension Template (.hifiext ABI v1)
 *
 * When `manifest.json` defines `"abiVersion": 1`, Kanso runs the plugin in an
 * isolated QuickJS sandbox (64 MiB memory limit, ~9s per-call timeout) and
 * expects `globalThis.Plugin` to expose the methods below.
 *
 * Available `host` bridge methods (.hifiext ABI v1):
 *   - await host.httpFetch(urlOrRequest, options?)
 *       urlOrRequest: string | { url, method?, headers?, body?, bodyBase64? }
 *       returns: { status: number, ok: boolean, headers: Record<string,string>, body: string }
 *       (only http/https allowed; max 4 MB response body)
 *   - host.kvGet(key): string | null
 *   - host.kvSet(key, valueOrNull): void  (keys declared as SECRET_TOKEN use Keystore)
 *   - host.base64Encode(str): string
 *   - host.base64Decode(str): string
 *   - host.hmacSha256(key, data): string (hex)
 *   - host.md5(data): string (hex)
 *   - host.log(level, message): void  (secrets are automatically masked)
 *   - Standard WebCrypto polyfills: `crypto.subtle`, `TextEncoder`, `TextDecoder`
 *
 * Note on Mornye `.sflx` format (manifests WITHOUT `abiVersion`):
 *   If you omit `abiVersion` and use `registerExtension({ ... })`, Kanso activates
 *   `MornyeBridgeSession` (`mornyeHost`), exposing synchronous globals:
 *   `http.get/post/request`, `fetch`, `storage.get/set/remove`,
 *   `credentials.get/store/remove/has`, `session.status/getGrant/signedFetch`,
 *   `file.download/downloadSegments`, `utils.sha256/md5/hmacSHA256/base64Encode`, `log`.
 */

(function () {
  "use strict";

  const DEFAULT_BASE_URL = "https://api.example.com";

  function getBaseUrl() {
    const configured = host.kvGet("apiBaseUrl");
    return (configured && configured.trim()) ? configured.trim().replace(/\/+$/, "") : DEFAULT_BASE_URL;
  }

  function buildAuthHeaders() {
    const headers = { Accept: "application/json" };
    const token = host.kvGet("apiToken");
    if (token && token.trim()) {
      headers.Authorization = "Bearer " + token.trim();
    }
    return headers;
  }

  globalThis.Plugin = {
    /**
     * Track search.
     * @param {string} query
     * @param {number} limit
     * @param {number} offset
     * @returns {Promise<Array<object>>}
     */
    async search(query, limit, offset) {
      const q = String(query || "").trim();
      if (!q) return [];

      host.log("INFO", "Searching tracks for: " + q);

      // Example HTTP call (uncomment for a real upstream API):
      // const url = `${getBaseUrl()}/v1/search?q=${encodeURIComponent(q)}&limit=${limit || 25}&offset=${offset || 0}`;
      // const res = await host.httpFetch({ url, method: "GET", headers: buildAuthHeaders() });
      // if (!res.ok) throw new Error("Upstream HTTP " + res.status);
      // const data = JSON.parse(res.body);

      return [
        {
          externalId: "example-track-1",
          title: q + " (Example Lossless Track)",
          artist: "Example Artist",
          albumTitle: "Example Album",
          durationMs: 215000,
          coverUri: "https://cdn.example.com/covers/example-album.jpg",
          isrc: "USRC17607839",
          qualityTier: "LOSSLESS",
          codec: "FLAC",
          bitrateKbps: 1411,
          sampleRateHz: 44100,
          bitDepth: 16
        }
      ];
    },

    /**
     * Typed search for tracks, albums, and artists (`filter`: "ALL" | "TRACKS" | "ALBUMS" | "ARTISTS").
     */
    async searchTyped(query, filter, limit, offset) {
      const tracks = (filter === "ALL" || filter === "TRACKS")
        ? await this.search(query, limit, offset)
        : [];
      const albums = (filter === "ALL" || filter === "ALBUMS")
        ? [
            {
              externalId: "example-album-1",
              title: "Example Album",
              artist: "Example Artist",
              releaseYear: 2025,
              albumType: "ALBUM",
              coverUri: "https://cdn.example.com/covers/example-album.jpg"
            }
          ]
        : [];
      const artists = (filter === "ALL" || filter === "ARTISTS")
        ? [
            {
              externalId: "example-artist-1",
              name: "Example Artist",
              avatarUrl: "https://cdn.example.com/artists/example-artist.jpg"
            }
          ]
        : [];
      return { tracks, albums, artists };
    },

    /**
     * Artist profile metadata.
     */
    async getArtist(externalId) {
      return {
        id: String(externalId),
        name: "Example Artist",
        avatarUrl: "https://cdn.example.com/artists/example-artist.jpg",
        popularTracks: await this.search("Example", 5, 0),
        albums: [
          {
            id: "example-album-1",
            title: "Example Album",
            artist: "Example Artist",
            releaseYear: 2025,
            albumType: "ALBUM",
            coverUrl: "https://cdn.example.com/covers/example-album.jpg"
          }
        ]
      };
    },

    /**
     * Album details and tracklist.
     */
    async getAlbum(externalId) {
      return {
        id: String(externalId),
        title: "Example Album",
        artist: "Example Artist",
        releaseYear: 2025,
        albumType: "ALBUM",
        coverUrl: "https://cdn.example.com/covers/example-album.jpg",
        tracks: await this.search("Example", 5, 0)
      };
    },

    /**
     * Stream URL resolution for playback / download.
     * @param {string} externalId
     * @param {string} qualityTier - "LOSSLESS" | "LOSSY"
     */
    async resolveStream(externalId, qualityTier) {
      const isLossless = String(qualityTier || "").toUpperCase() === "LOSSLESS";

      // Example HTTP call (uncomment for a real upstream API):
      // const res = await host.httpFetch({
      //   url: `${getBaseUrl()}/v1/tracks/${encodeURIComponent(externalId)}/stream?tier=${encodeURIComponent(qualityTier)}`,
      //   method: "GET",
      //   headers: buildAuthHeaders()
      // });
      // if (!res.ok) throw new Error("Stream resolve failed: HTTP " + res.status);
      // const payload = JSON.parse(res.body);

      return {
        url: isLossless
          ? "https://cdn.example.com/audio/" + encodeURIComponent(externalId) + ".flac"
          : "https://cdn.example.com/audio/" + encodeURIComponent(externalId) + ".m4a",
        headers: buildAuthHeaders(),
        streamType: "PROGRESSIVE", // "PROGRESSIVE" | "HLS" | "DASH"
        codec: isLossless ? "FLAC" : "AAC",
        bitrateKbps: isLossless ? 1411 : 320,
        sampleRateHz: 44100,
        bitDepth: isLossless ? 16 : 16,
        expiresAtMs: Date.now() + 3600 * 1000
      };
    },

    /**
     * Optional: plain or LRC-synced lyrics.
     */
    async getLyrics(externalId) {
      return "[00:00.00] Example lyrics for " + String(externalId);
    },

    /**
     * Optional: related tracks for radio / queue continuation.
     */
    async getRelated(externalId, limit) {
      return this.search("Related to " + String(externalId), limit || 10, 0);
    }
  };
})();
