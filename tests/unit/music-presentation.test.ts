import { expect, test } from "bun:test";
import { musicPresentation } from "../../src/music-presentation";
import type { Track } from "../../src/music-library";

const base: Track = {
  id: "aabbcc112233", label: "Fixture artist / Fixture album / Fixture track", path: "/private/path/01 - Test.flac",
  format: "flac", title: "Fixture track", artist: "Fixture artist", album: "Fixture album",
  durationSeconds: 185.1, year: 2023, disc: 2, trackNumber: 4,
};

test("playing and queued embeds include measured metadata and only actual positions", async () => {
  const play = await musicPresentation("playing", [base]);
  expect(play.embeds[0]).toMatchObject({
    author: { name: "Now playing" }, title: "Fixture track", footer: { text: "Track ID: aabbcc112233" },
  });
  expect(play.embeds[0]?.description).toBe(["**Artist:** Fixture artist", "**Album:** Fixture album",
    "**Duration:** 3:05", "**Year:** 2023", "**Disc:** 2", "**Track:** 4"].join("\n"));
  expect(play.embeds[0]?.fields).toBeUndefined();
  const queued = await musicPresentation("queued", [base], { position: 3 });
  expect(queued.embeds[0]?.description).toContain("**Queue position:** 3");
  const noPosition = await musicPresentation("queued", [base]);
  expect(noPosition.embeds[0]?.description).not.toContain("Queue position");
  expect(play.files).toBeUndefined();
});

test("search preserves stable IDs without leaking media paths; queue distinguishes current from next", async () => {
  const found = Array.from({ length: 10 }, (_, i) => ({ ...base, id: i.toString(16).padStart(12, "0"), title: "Fixture track " + i }));
  const results = await musicPresentation("search", found);
  expect(results.embeds[0]?.description).toContain("10 matches · showing first 8");
  expect(results.embeds[0]?.description).toContain("Play in `/music`");
  expect(results.embeds[0]?.fields).toBeUndefined();
  expect(results.embeds[0]?.description).toContain("**1. Fixture track 0**");
  expect(results.embeds[0]?.description).toContain("**Year:** 2023 · **Disc:** 2 · **Track:** 4");
  expect(results.embeds[0]?.description).toContain("Track ID: `000000000000`");
  expect(results.embeds[0]?.description).not.toContain("**9. ");
  expect(JSON.stringify(results)).not.toContain("/private/path");
  expect(results.files).toBeUndefined();
  const queue = await musicPresentation("queue", [found[1]!], { current: found[0] });
  expect(queue.embeds[0]?.description).toContain("**Up next · 1 queued**");
  expect(queue.embeds[0]?.description).toContain("**Now playing**");
  expect(queue.embeds[0]?.description).toContain("**1. Fixture track 1**");
  expect(queue.embeds[0]?.fields).toBeUndefined();
});

test("missing or malformed fields omit metadata without inventing values or attachment URLs", async () => {
  const incomplete: Track = { id: "bad-id", label: "private full path", path: "/private/path/cut.wav", format: "wav",
    title: "/private/leaked-title", artist: "file:///home/leaked-artist", album: "https://remote.invalid/cover.png",
    durationSeconds: NaN, year: 0, disc: -1 };
  const result = await musicPresentation("playing", [incomplete], { root: "/does/not/exist" });
  const [embed] = result.embeds;
  expect(embed?.title).toBe("cut");
  expect(embed?.fields).toBeUndefined();
  expect(embed?.footer).toBeUndefined();
  expect(embed?.image).toBeUndefined();
  expect(embed?.thumbnail).toBeUndefined();
  expect(result.files).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("/private/");
});

test("maximum-length descriptions preserve complete track IDs within Discord's limit", async () => {
  const tracks = Array.from({length: 8}, (_, i) => ({...base, id:i.toString(16).padStart(12,"0"),
    title:"T".repeat(300), artist:"A".repeat(300), album:"L".repeat(300)}));
  const search = await musicPresentation("search", tracks);
  const queue = await musicPresentation("queue", tracks, {current: tracks[0]});
  expect(search.embeds[0]!.description!.length).toBeLessThanOrEqual(4096);
  expect(queue.embeds[0]!.description!.length).toBeLessThanOrEqual(4096);
  expect(search.embeds[0]!.description).toContain("Track ID: `000000000007`");
});

test("a single Search match displays available tags as separate labeled lines", async () => {
  const result = await musicPresentation("search", [{...base,albumArtist:"Album artist",genre:"Genre",
    composer:"Composer",releaseDate:"2023-10-14",recordedDate:"2023-02-12",originalReleaseDate:"2023-07"}]);
  expect(result.embeds[0]).toMatchObject({title:"Fixture track",author:{name:"Search result"},
    footer:{text:"Track ID: aabbcc112233"}});
  expect(result.embeds[0]!.description).toContain(["**Artist:** Fixture artist","**Album:** Fixture album","**Album artist:** Album artist",
    "**Duration:** 3:05","**Released:** 2023-10-14","**Original release:** 2023-07","**Recorded:** 2023-02-12",
    "**Disc:** 2","**Track:** 4","**Genre:** Genre","**Composer:** Composer"].join("\n"));
  const missing = await musicPresentation("search", [{...base, year: undefined, disc: undefined, trackNumber: undefined}]);
  expect(missing.embeds[0]!.description).not.toContain("**Year:**");
  expect(missing.embeds[0]!.description).not.toContain("**Disc:**");
  expect(missing.embeds[0]!.description).not.toContain("**Track:**");
});

test("saved queue clearly offers explicit resume", async () => {
  const result = await musicPresentation("queue", [base], {saved:true});
  expect(result.embeds[0]?.description).toContain("Resume in `/music`");
  expect(result.embeds[0]?.description).not.toContain("Now playing");
});
