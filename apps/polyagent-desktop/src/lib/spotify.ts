/**
 * Spotify read-only tools, plus approval-gated playback control.
 *
 * There is no remote MCP server for Spotify, so these tools call the
 * Spotify Web API directly with the broker access token the desktop
 * already stores in the OS keychain (connector:spotify, scopes
 * user-read-private, playlist-read-private, user-read-playback-state,
 * and user-modify-playback-state for play/pause). Nothing here changes
 * a playlist, a library, or an account — only play and pause change
 * state, and both always stop for approval (see lib/approvals.ts).
 *
 * The token is passed in by the caller and never logged or stored here.
 * All network I/O goes through an injectable fetch so tests can mock it.
 */
import type { McpTool } from "./mcp";

export const SPOTIFY_API = "https://api.spotify.com/v1";
export const SPOTIFY_SERVER_ID = "spotify";

export function isSpotifyServerId(id: string): boolean {
  return id === SPOTIFY_SERVER_ID;
}

const READ_ONLY: Pick<McpTool, "readOnlyHint"> = { readOnlyHint: true };

export const SPOTIFY_TOOLS: McpTool[] = [
  {
    name: "spotify_search",
    description: "Search Spotify for tracks and artists (read-only). Returns matching tracks (name, artists, album, link) and artists (name, link).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for, e.g. 'Daft Punk'." },
        maxResults: { type: "number", description: "How many results of each kind to return (1-20, default 10)." },
      },
      required: ["query"],
    },
    ...READ_ONLY,
  },
  {
    name: "spotify_list_playlists",
    description: "List the user's Spotify playlists (read-only). Returns name, owner, track count, and link for each playlist.",
    inputSchema: {
      type: "object",
      properties: {
        maxResults: { type: "number", description: "How many playlists to return (1-50, default 20)." },
      },
    },
    ...READ_ONLY,
  },
  {
    name: "spotify_current_playback",
    description: "See what is playing on Spotify right now (read-only). Returns the track, artists, album, device, whether it is playing, and progress. Says so plainly when nothing is playing.",
    inputSchema: { type: "object", properties: {} },
    ...READ_ONLY,
  },
  {
    name: "spotify_play",
    description: "Start or resume Spotify playback. This always asks the user first — it never plays on its own. Give a track, album, or playlist link to play that, or nothing to resume what was playing.",
    inputSchema: {
      type: "object",
      properties: {
        uri: { type: "string", description: "Optional Spotify URI to play (track, album, or playlist), e.g. spotify:track:4uLU6hMCjMI75M1A2tKUQC." },
      },
    },
  },
  {
    name: "spotify_pause",
    description: "Pause Spotify playback. This always asks the user first — it never pauses on its own.",
    inputSchema: { type: "object", properties: {} },
  },
];

export function isSpotifyTool(name: string): boolean {
  return SPOTIFY_TOOLS.some((tool) => tool.name === name);
}

export class SpotifyApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SpotifyApiError";
  }
}

type FetchImpl = typeof fetch;

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function argCount(args: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(1, Math.floor(value)), max);
}

/** Plain-language failure for a Spotify call. A 401 means the token is dead: sign in again. */
export function spotifyErrorText(status: number, detail: string | undefined): string {
  if (status === 401) return "Spotify rejected the sign-in (401). Sign in again in Connectors.";
  if (status === 403) return `Spotify refused this request (403): ${detail ?? "the account may not have access."}`;
  if (status === 404) return "That Spotify track, playlist, or device was not found (404).";
  if (status === 429) return "Spotify is rate-limiting requests (429). Try again shortly.";
  return `Spotify returned ${status}${detail ? `: ${detail}` : "."}`;
}

async function apiCall(
  accessToken: string,
  path: string,
  method: "GET" | "PUT",
  body: Record<string, unknown> | null,
  fetchImpl: FetchImpl,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await fetchImpl(
    `${SPOTIFY_API}${path}`,
    body === null
      ? { method, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } }
      : { method, headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) },
  );
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = payload.error as { message?: string } | undefined;
    throw new SpotifyApiError(response.status, spotifyErrorText(response.status, error?.message));
  }
  return { status: response.status, payload };
}

interface SpotifyTrack {
  name?: string;
  uri?: string;
  external_urls?: { spotify?: string };
  artists?: Array<{ name?: string }>;
  album?: { name?: string };
}

function trackSummary(track: SpotifyTrack): Record<string, unknown> {
  return {
    name: track.name,
    artists: (track.artists ?? []).map((artist) => artist.name),
    album: track.album?.name,
    uri: track.uri,
    link: track.external_urls?.spotify,
  };
}

async function spotifySearch(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const query = argString(args, "query");
  if (!query) return "Give spotify_search a query, e.g. 'Daft Punk'.";
  if (query.length > 500) return "That Spotify query is too long (500 characters max).";
  const maxResults = argCount(args, "maxResults", 10, 20);
  const params = new URLSearchParams({ q: query, type: "track,artist", limit: String(maxResults) });
  const { payload } = await apiCall(accessToken, `/search?${params.toString()}`, "GET", null, fetchImpl);
  const tracks = ((payload.tracks as { items?: SpotifyTrack[] } | undefined)?.items ?? []).map(trackSummary);
  const artists = ((payload.artists as { items?: Array<{ name?: string; external_urls?: { spotify?: string }; uri?: string }> } | undefined)?.items ?? []).map(
    (artist) => ({ name: artist.name, uri: artist.uri, link: artist.external_urls?.spotify }),
  );
  if (tracks.length === 0 && artists.length === 0) {
    return JSON.stringify({ query, tracks: [], artists: [], note: "No tracks or artists matched." });
  }
  return JSON.stringify({ query, tracks, artists }, null, 2);
}

async function spotifyListPlaylists(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const maxResults = argCount(args, "maxResults", 20, 50);
  const { payload } = await apiCall(accessToken, `/me/playlists?limit=${maxResults}`, "GET", null, fetchImpl);
  const playlists = ((payload.items as Array<{ name?: string; owner?: { display_name?: string }; tracks?: { total?: number }; external_urls?: { spotify?: string }; uri?: string }> | undefined) ?? []).map(
    (playlist) => ({
      name: playlist.name,
      owner: playlist.owner?.display_name,
      trackCount: playlist.tracks?.total,
      uri: playlist.uri,
      link: playlist.external_urls?.spotify,
    }),
  );
  if (playlists.length === 0) return JSON.stringify({ playlists: [], note: "No playlists yet." });
  return JSON.stringify({ playlists }, null, 2);
}

async function spotifyCurrentPlayback(accessToken: string, fetchImpl: FetchImpl): Promise<string> {
  const { status, payload } = await apiCall(accessToken, "/me/player", "GET", null, fetchImpl);
  if (status === 204 || !payload.item) {
    return JSON.stringify({ playing: false, note: "Nothing is playing right now." });
  }
  const item = payload.item as SpotifyTrack;
  return JSON.stringify(
    {
      playing: payload.is_playing === true,
      track: trackSummary(item),
      device: (payload.device as { name?: string; type?: string } | undefined)?.name,
      progressMs: payload.progress_ms,
      durationMs: (payload.item as { duration_ms?: number } | undefined)?.duration_ms,
    },
    null,
    2,
  );
}

async function spotifyPlay(accessToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const uri = argString(args, "uri");
  let body: Record<string, unknown> | null = null;
  if (uri) {
    if (uri.startsWith("spotify:track:")) body = { uris: [uri] };
    else if (uri.startsWith("spotify:album:") || uri.startsWith("spotify:playlist:")) body = { context_uri: uri };
    else return "That is not a Spotify track, album, or playlist URI — give one like spotify:track:4uLU6hMCjMI75M1A2tKUQC.";
  }
  try {
    await apiCall(accessToken, "/me/player/play", "PUT", body, fetchImpl);
  } catch (error) {
    if (error instanceof SpotifyApiError && error.status === 404) {
      return "Spotify has no active device to play on (404). Open Spotify on a phone, computer, or speaker first, then try again.";
    }
    throw error;
  }
  return JSON.stringify({ playing: true, played: uri || "resumed" });
}

async function spotifyPause(accessToken: string, fetchImpl: FetchImpl): Promise<string> {
  try {
    await apiCall(accessToken, "/me/player/pause", "PUT", null, fetchImpl);
  } catch (error) {
    if (error instanceof SpotifyApiError && error.status === 404) {
      return "Spotify has no active device to pause (404). Nothing is playing right now.";
    }
    throw error;
  }
  return JSON.stringify({ playing: false });
}

/**
 * Run one Spotify tool and return its result as a string for the chat.
 * Unknown tools and Spotify failures come back as plain text, never
 * thrown, so a failed tool call reads as an honest failure in the turn.
 * Play and pause are approval-gated by the classifier, not by this function.
 */
export async function executeSpotifyTool(
  name: string,
  args: Record<string, unknown>,
  accessToken: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string> {
  if (!accessToken) return "Sign in to Spotify first — there is no token for this connector.";
  try {
    switch (name) {
      case "spotify_search":
        return await spotifySearch(accessToken, args, fetchImpl);
      case "spotify_list_playlists":
        return await spotifyListPlaylists(accessToken, args, fetchImpl);
      case "spotify_current_playback":
        return await spotifyCurrentPlayback(accessToken, fetchImpl);
      case "spotify_play":
        return await spotifyPlay(accessToken, args, fetchImpl);
      case "spotify_pause":
        return await spotifyPause(accessToken, fetchImpl);
      default:
        return `Unknown Spotify tool ${name}.`;
    }
  } catch (error) {
    if (error instanceof SpotifyApiError) return error.message;
    return error instanceof Error ? error.message : "The Spotify request failed.";
  }
}
