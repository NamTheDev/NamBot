// Edit this local roster to change NamBot’s rotating Discord status.
export const activities = [
  "A little room for quiet",
  "Rain on the stairwell",
  "This chair has opinions",
  "Tea before tabs",
  "One more page",
  "The moon can wait",
  "A small lamp will do",
  "The window is the soundtrack",
  "Pockets full of guitar picks",
  "A cat has claimed the chair",
  "Leave some room in the margin",
  "Notes from the windowsill",
  "Nothing rhymes with Tuesday",
  "Two socks, different plans",
  "A cloud shaped like a receipt",
  "The last biscuit is negotiable",
  "Pencil marks in the margin",
  "The quiet side of the room",
  "A blanket with tenure",
  "The kettle gets the last word",
  "A guitar with one stubborn string",
  "A good day for a long intro",
  "A very small parade",
  "The ceiling has no notes",
  "A bookmark in the wrong book",
  "A pause between tracks",
  "Three chords and a window",
  "Leave the porch light on",
  "The fridge hums in B-flat",
  "Somewhere between two songs",
  "A door that squeaks in tune",
  "A weather report for one plant"
] as const;
const activityIndexes = new Map<string, number>(activities.map((text, index) => [text, index]));

export function nextActivity(previous?: string) {
  const previousIndex = previous === undefined ? undefined : activityIndexes.get(previous);
  const eligibleCount = activities.length - (previousIndex === undefined ? 0 : 1);
  const rank = Math.floor(Math.random() * eligibleCount);
  // Skip the previous slot without copying the roster or rerolling.
  return activities[previousIndex !== undefined && rank >= previousIndex ? rank + 1 : rank]!;
}
