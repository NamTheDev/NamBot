"""NamBot's credential-free YouTube Music song search. JSON in/out; no media disk cache."""
import json
import re
import sys

from ytmusicapi import YTMusic


def main():
    query = json.load(sys.stdin)
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= 120:
        raise ValueError("invalid query")
    songs = []
    for item in YTMusic().search(query.strip(), filter="songs", limit=6):
        video_id = item.get("videoId")
        if not isinstance(video_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            continue
        album = item.get("album")
        artists = item.get("artists") or []
        songs.append({
            "videoId": video_id,
            "title": item.get("title"),
            "artist": ", ".join(a["name"] for a in artists if isinstance(a, dict) and isinstance(a.get("name"), str)),
            "album": album.get("name") if isinstance(album, dict) else None,
            "durationSeconds": item.get("duration_seconds"),
        })
        if len(songs) >= 6:
            break
    json.dump(songs, sys.stdout, ensure_ascii=True)


if __name__ == "__main__":
    main()
