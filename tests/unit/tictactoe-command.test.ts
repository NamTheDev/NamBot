import { expect, test } from "bun:test";
import type { ActionRowBuilder, ButtonBuilder } from "discord.js";
import { isTicTacToeButton, newGame, play, ticTacToeCommand, TicTacToeCommands, type Game } from "../../src/tictactoe-command";
import Rule from "../../src/bend/tictactoe/Rule.mjs";

const owner = {id: "owner", bot: false};
const friend = {id: "friend", bot: false};
const outsider = {id: "outsider", bot: false};
const bot = {id: "bot", bot: true};
const key = "01234567-89ab-4def-8012-3456789abcde";
const cell = (index: number) => "ttt:" + key.replaceAll("-", "") + ":" + index;
type BoardMessage = {content: string; components: ActionRowBuilder<ButtonBuilder>[]; allowedMentions: {parse: []}};
type Note = {content: string; flags: number};

function fixture() {
  let time = 0;
  const messages: Array<BoardMessage | Note> = [];
  const changed: BoardMessage[] = [];
  const commands = new TicTacToeCommands(() => time, () => key);
  const start = (opponent: typeof friend | null = friend, user = owner, guildId = "guild") => commands.start({
    guildId, channelId: "channel", user, options: {getUser: () => opponent},
    reply: async (message: BoardMessage | Note) => {messages.push(message);},
  } as unknown as Parameters<typeof commands.start>[0], "guild", owner.id, bot.id);
  const move = (user: typeof friend, index: number, options: {
    channelId?: string; guildId?: string; customId?: string; update?: (message: BoardMessage) => Promise<void>;
  } = {}) => commands.move({
    guildId: options.guildId ?? "guild", channelId: options.channelId ?? "channel", user,
    customId: options.customId ?? cell(index), reply: async (message: Note) => {messages.push(message);},
    update: options.update ?? (async (message: BoardMessage) => {changed.push(message);}),
  } as unknown as Parameters<typeof commands.move>[0]);
  return {messages, changed, start, move, expire: () => {time = 15 * 60_000;}};
}

function sequence(moves: number[]) {
  return moves.reduce<Game>((game, selected) => {
    const next = play(game, selected);
    if (!next) throw new Error("Invalid fixture move");
    return next;
  }, newGame(owner, friend));
}

test("compiled Bend uses the proposed mark only on an empty cell", () => {
  const tags = ["Empty", "Cross", "Nought"] as const;
  for (const old of tags) for (const mark of tags) {
    expect(Rule.place({$: old}, {$: mark}).$).toBe(old === "Empty" ? mark : old);
  }
});

test("move rejects occupied cells for either player and invalid indices", () => {
  const game = sequence([0, 1]);
  for (const index of [0, 1, -1, 9, 1.5, NaN]) expect(play(game, index)).toBeNull();
  expect(game.board).toEqual([1,2,0,0,0,0,0,0,0]);
});

test("game detects a diagonal win and disallows further moves", () => {
  const game = sequence([0, 1, 4, 2, 8]);
  expect(game.result).toBe(1);
  expect(play(game, 3)).toBeNull();
});

test("game detects a full-board draw", () => {
  expect(sequence([0, 1, 2, 4, 3, 5, 7, 6, 8]).result).toBe("draw");
});

test("slash registration makes the opponent optional", () => {
  const registration = ticTacToeCommand.toJSON();
  expect(registration.name).toBe("tictactoe");
  expect(registration.options?.[0]).toMatchObject({name:"opponent", required:false});
  expect(isTicTacToeButton(cell(0))).toBe(true);
  expect(isTicTacToeButton("reveal:123")).toBe(false);
});

test("solo slash command creates nine buttons and plays a bot turn", async () => {
  const f = fixture();
  await f.start(null);
  const first = f.messages[0] as BoardMessage;
  expect(first.components.map(row => row.components.length)).toEqual([3, 3, 3]);
  expect(first.components[0]?.components[0]?.toJSON()).toMatchObject({label:"1", custom_id:cell(0), disabled:false});
  expect(first.allowedMentions.parse).toHaveLength(0);
  await f.move(owner, 0);
  expect(f.changed[0]?.components[0]?.components[0]?.toJSON()).toMatchObject({label:"X", disabled:true});
  expect(f.changed[0]?.components[1]?.components[1]?.toJSON()).toMatchObject({label:"O", disabled:true});
  expect(f.changed[0]?.content).toContain("<@owner>'s turn (X)");
});

test("only the owner can start; only players may take their turn", async () => {
  const f = fixture();
  await f.start(friend, outsider);
  await f.start(friend, owner, "other");
  await f.start(owner);
  expect(f.messages.map(m => m.content)).toEqual([
    "This game can only be started by the owner in the configured server.",
    "This game can only be started by the owner in the configured server.",
    "Choose another person, or omit the opponent to play NamBot.",
  ]);
  await f.start();
  await f.move(outsider, 0);
  await f.move(friend, 0);
  await f.move(owner, 0);
  await f.move(friend, 0);
  await f.move(friend, 3);
  expect(f.changed).toHaveLength(2);
  expect(f.messages.map(m=>m.content)).toContain("That square is already taken.");
});

test("rejects expired, cross-channel and malformed buttons", async () => {
  const f = fixture();
  await f.start();
  await f.move(owner, 0, {channelId: "elsewhere"});
  await f.move(owner, 0, {guildId: "elsewhere"});
  await f.move(owner, 0, {customId: "ttt:malformed:0"});
  f.expire();
  await f.move(owner, 0);
  expect(f.changed).toHaveLength(0);
  expect(f.messages.slice(1).every(message => message.content.includes("expired"))).toBe(true);
});

test("button handler closes a won game and disables its board", async () => {
  const f = fixture();
  await f.start();
  for (const [player, index] of [[owner, 0], [friend, 3], [owner, 1], [friend, 4], [owner, 2]] as const) await f.move(player, index);
  const last = f.changed.at(-1)!;
  expect(last.content).toContain("<@owner> wins!");
  expect(last.components.every(row=>row.components.every(button=>button.toJSON().disabled))).toBe(true);
  await f.move(friend, 5);
  expect(f.messages.at(-1)?.content).toContain("expired");
});

test("overlapping or failed Discord updates do not consume an extra turn", async () => {
  const f = fixture();
  await f.start();
  let rejectUpdate!: (reason: Error) => void;
  const pending = f.move(owner, 0, {update: () => new Promise((_resolve,reject) => {rejectUpdate = reject;})});
  const outcome = pending.then(() => "unexpected success", (error: Error) => error.message);
  await f.move(owner, 2);
  expect(f.messages.at(-1)?.content).toContain("already being processed");
  rejectUpdate(new Error("network interrupted"));
  expect(await outcome).toBe("network interrupted");
  await f.move(owner, 1);
  expect(f.changed.at(-1)?.components[0]?.components[0]?.toJSON()).toMatchObject({label:"1", disabled:false});
  expect(f.changed.at(-1)?.components[0]?.components[1]?.toJSON()).toMatchObject({label:"X", disabled:true});
});
