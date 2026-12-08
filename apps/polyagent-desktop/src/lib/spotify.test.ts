import { describe, expect, it } from "vitest";
import {
  SPOTIFY_TOOLS,
  executeSpotifyTool,
  isSpotifyServerId,
  isSpotifyTool,
  spotifyErrorText,
} from "./spotify";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TOKEN = "spotify-test-token";

const TRACK = {
  name: "Get Lucky",
  uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
  external_urls: { spotify: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC" },
  artists: [{ name: "Daft Punk" }],
  album: { name: "Random Access Memories" },
};

describe("spotify tool catalog", () => {
  it("lists reads as read-only and play/pause as writes", () => {
    expect(SPOTIFY_TOOLS.map((tool) => tool.name)).toEqual([
      "spotify_search",
      "spotify_list_playlists",
      "spotify_current_playback",
      "spotify_play",
      "spotify_pause",
    ]);
    for (const tool of SPOTIFY_TOOLS.slice(0, 3)) expect(tool.readOnlyHint).toBe(true);
    // Play and pause have no read-only hint: the approval classifier stops them.
    expect(SPOTIFY_TOOLS[3].readOnlyHint).toBeUndefined();
    expect(SPOTIFY_TOOLS[4].readOnlyHint).toBeUndefined();
    expect(isSpotifyServerId("spotify")).toBe(true);
    expect(isSpotifyServerId("linear")).toBe(false);
    expect(isSpotifyTool("spotify_search")).toBe(true);
    expect(isSpotifyTool("spotify_delete")).toBe(false);
  });
});

describe("spotify tools", () => {
  it("searches tracks and artists", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return jsonResponse({
        tracks: { items: [TRACK] },
        artists: { items: [{ name: "Daft Punk", uri: "spotify:artist:4tZwfgrHOc3mvqYlEYSvVi", external_urls: { spotify: "https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi" } }] },
      });
    }) as typeof fetch;
    const out = JSON.parse(await executeSpotifyTool("spotify_search", { query: "Daft Punk" }, TOKEN, fetchImpl)) as {
      tracks: Array<{ name: string; artists: string[] }>;
      artists: Array<{ name: string }>;
    };
    expect(out.tracks).toEqual([
      {
        name: "Get Lucky",
        artists: ["Daft Punk"],
        album: "Random Access Memories",
        uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
        link: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      },
    ]);
    expect(out.artists).toEqual([
      { name: "Daft Punk", uri: "spotify:artist:4tZwfgrHOc3mvqYlEYSvVi", link: "https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi" },
    ]);
    expect(seen[0]).toContain("/search?q=Daft+Punk&type=track%2Cartist&limit=10");
    expect(await executeSpotifyTool("spotify_search", { query: "  " }, TOKEN, fetchImpl)).toMatch(/Give spotify_search a query/);
  });

  it("lists playlists", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ items: [{ name: "Focus", owner: { display_name: "Jon" }, tracks: { total: 42 }, uri: "spotify:playlist:abc", external_urls: { spotify: "https://open.spotify.com/playlist/abc" } }] })) as typeof fetch;
    const out = JSON.parse(await executeSpotifyTool("spotify_list_playlists", {}, TOKEN, fetchImpl)) as {
      playlists: Array<{ name: string; trackCount: number }>;
    };
    expect(out.playlists).toEqual([
      { name: "Focus", owner: "Jon", trackCount: 42, uri: "spotify:playlist:abc", link: "https://open.spotify.com/playlist/abc" },
    ]);
  });

  it("reports current playback, and says so when nothing plays", async () => {
    const playing = (async () =>
      jsonResponse({
        is_playing: true,
        progress_ms: 1000,
        device: { name: "iPhone", type: "Smartphone" },
        item: { ...TRACK, duration_ms: 369000 },
      })) as typeof fetch;
    const out = JSON.parse(await executeSpotifyTool("spotify_current_playback", {}, TOKEN, playing)) as {
      playing: boolean;
      track: { name: string };
      device: string;
    };
    expect(out.playing).toBe(true);
    expect(out.track.name).toBe("Get Lucky");
    expect(out.device).toBe("iPhone");
    const idle = (async () => new Response(null, { status: 204 })) as typeof fetch;
    const quiet = JSON.parse(await executeSpotifyTool("spotify_current_playback", {}, TOKEN, idle)) as { playing: boolean; note: string };
    expect(quiet.playing).toBe(false);
    expect(quiet.note).toMatch(/Nothing is playing/);
  });

  it("plays a track URI, resumes without one, and pauses", async () => {
    const seen: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), method: String(init?.method ?? ""), body: String(init?.body ?? "") });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const played = JSON.parse(await executeSpotifyTool("spotify_play", { uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC" }, TOKEN, fetchImpl)) as {
      playing: boolean;
    };
    expect(played.playing).toBe(true);
    expect(seen[0].url).toBe("https://api.spotify.com/v1/me/player/play");
    expect(seen[0].method).toBe("PUT");
    expect(JSON.parse(seen[0].body)).toEqual({ uris: ["spotify:track:4uLU6hMCjMI75M1A2tKUQC"] });
    const resumed = JSON.parse(await executeSpotifyTool("spotify_play", {}, TOKEN, fetchImpl)) as { played: string };
    expect(resumed.played).toBe("resumed");
    expect(seen[1].body).toBe("");
    const paused = JSON.parse(await executeSpotifyTool("spotify_pause", {}, TOKEN, fetchImpl)) as { playing: boolean };
    expect(paused.playing).toBe(false);
    expect(seen[2].url).toBe("https://api.spotify.com/v1/me/player/pause");
    expect(await executeSpotifyTool("spotify_play", { uri: "not-a-uri" }, TOKEN, fetchImpl)).toMatch(/not a Spotify track, album, or playlist URI/);
  });

  it("explains a missing device plainly instead of failing", async () => {
    const noDevice = (async () => jsonResponse({ error: { message: "Player command failed: No active device found" } }, 404)) as typeof fetch;
    expect(await executeSpotifyTool("spotify_play", {}, TOKEN, noDevice)).toMatch(/no active device to play on/);
    expect(await executeSpotifyTool("spotify_pause", {}, TOKEN, noDevice)).toMatch(/no active device to pause/);
  });

  it("turns a bad sign-in into a plain message", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: "Invalid access token" } }, 401)) as typeof fetch;
    expect(await executeSpotifyTool("spotify_search", { query: "x" }, TOKEN, fetchImpl)).toMatch(/Sign in again/);
    expect(await executeSpotifyTool("spotify_search", { query: "x" }, "", fetchImpl)).toMatch(/Sign in to Spotify first/);
    expect(await executeSpotifyTool("spotify_nope", {}, TOKEN, fetchImpl)).toMatch(/Unknown Spotify tool/);
    expect(spotifyErrorText(403, "Forbidden")).toMatch(/403/);
    expect(spotifyErrorText(429, undefined)).toMatch(/rate-limiting/);
  });
});
