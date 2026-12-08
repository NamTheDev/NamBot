import { cleanMusicText, findTracks } from "./music-library";
import type { Track } from "./music-library";

const MAX_CHOICES = 25;
const MAX_OPTION_LENGTH = 100;

export function musicChoices(tracks: readonly Track[], query: string): { name: string; value: string }[] {
  if (query.length > 120) return [];
  const matches = query.trim() ? findTracks(tracks, query, MAX_CHOICES) : tracks.slice(0, MAX_CHOICES);
  return matches.map(track => {
    const title = track.title || track.label;
    const artistAlbum = [track.artist, track.album].filter(Boolean).join(" · ");
    const name = cleanMusicText(artistAlbum ? title + " — " + artistAlbum : title, MAX_OPTION_LENGTH) || "Untitled";
    return { name, value: track.id };
  });
}
