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
  expect(play.embeds[0]?.fields?.map(field => [field.name, field.value])).toEqual([
    ["Artist", "Fixture artist"], ["Album", "Fixture album"], ["Duration", "3:05"],
    ["Year", "2023"], ["Disc", "2"], ["Track", "4"],
  ]);
  const queued = await musicPresentation("queued", [base], { position: 3 });
  expect(queued.embeds[0]?.fields?.at(-1)).toMatchObject({ name: "Queue position", value: "3", inline: true });
  expect(play.embeds[0]?.fields?.every(field => field.inline === true)).toBe(true);
  const noPosition = await musicPresentation("queued", [base]);
  expect(noPosition.embeds[0]?.fields?.some(field => field.name === "Queue position")).toBe(false);
  expect(play.files).toBeUndefined();
});

test("search preserves stable IDs without leaking media paths; queue distinguishes current from next", async () => {
  const found = Array.from({ length: 10 }, (_, i) => ({ ...base, id: i.toString(16).padStart(12, "0"), title: "Fixture track " + i }));
  const results = await musicPresentation("search", found);
  expect(results.embeds[0]?.description).toContain("10 matches · showing first 8");
  expect(results.embeds[0]?.description).toContain("/music play");
  expect(results.embeds[0]?.fields).toHaveLength(8);
  expect(results.embeds[0]?.fields?.every(field => field.inline === true)).toBe(true);
  expect(results.embeds[0]?.fields?.[0]?.value).toBe(["Fixture artist", "Fixture album", "3:05", "Track ID: `000000000000`"].join("\n"));
  expect(JSON.stringify(results)).not.toContain("/private/path");
  expect(results.files).toBeUndefined();
  const queue = await musicPresentation("queue", [found[1]!], { current: found[0] });
  expect(queue.embeds[0]?.description).toBe("1 queued");
  expect(queue.embeds[0]?.fields?.[0]).toMatchObject({ name: "Now playing", inline: false });
  expect(queue.embeds[0]?.fields?.[1]).toMatchObject({ name: "1. Fixture track 1", inline: true });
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
  expect(embed?.thumbnail).toBeUndefined();
  expect(result.files).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("/private/");
});
