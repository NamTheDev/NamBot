import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
  type ButtonInteraction, type ChatInputCommandInteraction, type InteractionReplyOptions,
} from "discord.js";
import Rule from "./bend/tictactoe/Rule.mjs";
import { randomUUID } from "node:crypto";

type Mark = 1 | 2;
type Cell = 0 | Mark;
type Player = Readonly<{id: string; bot: boolean}>;
export type Game = Readonly<{
  board: readonly Cell[]; players: readonly [Player, Player]; turn: Mark; result: Mark | "draw" | null;
}>;
type Session = { game: Game; guildId: string; channelId: string; expiresAt: number; busy: boolean };
type StartInteraction = Pick<ChatInputCommandInteraction, "guildId" | "channelId" | "user" | "options" | "reply">;
type MoveInteraction = Pick<ButtonInteraction, "guildId" | "channelId" | "user" | "customId" | "reply" | "update">;

const marks = ["Empty", "Cross", "Nought"] as const;
const winningLines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]] as const;
const botPriority = [4,0,2,6,8,1,3,5,7] as const;
const noMentions = {parse: [] as []};
const prefix = "ttt:";
const lifetimeMs = 15 * 60_000;

export const ticTacToeCommand = new SlashCommandBuilder().setName("tictactoe")
  .setDescription("Start a button-based tic-tac-toe game")
  .addUserOption(option => option.setName("opponent").setDescription("Play this person instead of NamBot"));

export function isTicTacToeButton(id: string) { return id.startsWith(prefix); }

export function newGame(x: Player, o: Player): Game {
  return {board: Array<Cell>(9).fill(0), players: [x, o], turn: 1, result: null};
}

export function play(game: Game, index: number): Game | null {
  if (game.result !== null || !Number.isInteger(index) || index < 0 || index >= 9) return null;
  const previous = game.board[index]!;
  const tag = Rule.place({$: marks[previous]}, {$: marks[game.turn]}).$;
  if (tag === marks[previous]) return null;
  if (tag !== marks[game.turn]) throw new Error("Unexpected Bend move result");
  const board = game.board.slice();
  board[index] = game.turn;
  const wins = winningLines.some(line => line.every(cell => board[cell] === game.turn));
  const result = wins ? game.turn : board.every(Boolean) ? "draw" : null;
  return {...game, board, result, turn: game.turn === 1 ? 2 : 1};
}

function playBot(game: Game): Game {
  if (game.result || !game.players[game.turn - 1]?.bot) return game;
  for (const index of botPriority) {
    const next = play(game, index);
    if (next) return next;
  }
  return game;
}

function display(player: Player) { return player.bot ? "NamBot" : "<@" + player.id + ">"; }
function boardMessage(id: string, game: Game) {
  const result = game.result === "draw" ? "Draw." : game.result
    ? display(game.players[game.result - 1]!) + " wins!"
    : display(game.players[game.turn - 1]!) + "'s turn (" + (game.turn === 1 ? "X" : "O") + ").";
  return {
    content: "**Tic-tac-toe** · X: " + display(game.players[0]) + " · O: " + display(game.players[1]) + "\n" + result,
    allowedMentions: noMentions,
    components: Array.from({length: 3}, (_, row) => new ActionRowBuilder<ButtonBuilder>().addComponents(
      Array.from({length: 3}, (_, col) => {
        const cell = row * 3 + col;
        const value = game.board[cell]!;
        return new ButtonBuilder().setCustomId(prefix + id + ":" + cell)
          .setLabel(value === 1 ? "X" : value === 2 ? "O" : String(cell + 1))
          .setStyle(value === 1 ? ButtonStyle.Primary : value === 2 ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(value !== 0 || game.result !== null);
      }),
    )),
  };
}

function quietly(content: string): InteractionReplyOptions {
  return {content, flags: MessageFlags.Ephemeral, allowedMentions: noMentions};
}

export class TicTacToeCommands {
  readonly #games = new Map<string, Session>();
  constructor(private readonly now = Date.now, private readonly id = randomUUID) {}

  async start(i: StartInteraction, guild: string, owner: string, botId: string) {
    if (i.guildId !== guild || i.user.id !== owner) {
      await i.reply(quietly("This game can only be started by the owner in the configured server."));
      return;
    }
    const opponent = i.options.getUser("opponent");
    if (opponent && (opponent.bot || opponent.id === i.user.id)) {
      await i.reply(quietly("Choose another person, or omit the opponent to play NamBot."));
      return;
    }
    const now = this.now();
    for (const [key, game] of this.#games) if (now >= game.expiresAt && !game.busy) this.#games.delete(key);
    if (this.#games.size >= 8) { await i.reply(quietly("Too many open games. Finish a game or wait for one to expire.")); return; }
    const key = this.id().replaceAll("-", "");
    const game = newGame({id: i.user.id, bot: false}, opponent ? {id: opponent.id, bot: false} : {id: botId, bot: true});
    const session = {game, guildId: guild, channelId: i.channelId, expiresAt: now + lifetimeMs, busy: true};
    this.#games.set(key, session);
    try {
      await i.reply(boardMessage(key, game));
      session.busy = false;
    } catch (error) {
      this.#games.delete(key);
      throw error;
    }
  }

  async move(i: MoveInteraction) {
    const match = /^ttt:([0-9a-f]{32}):([0-8])$/.exec(i.customId);
    const session = match ? this.#games.get(match[1]!) : undefined;
    if (!session || session.guildId !== i.guildId || session.channelId !== i.channelId || this.now() >= session.expiresAt) {
      await i.reply(quietly("That game is unavailable or expired. Start another with /tictactoe."));
      return;
    }
    if (session.game.players[session.game.turn - 1]?.id !== i.user.id) {
      await i.reply(quietly("It isn’t your turn."));
      return;
    }
    if (session.busy) { await i.reply(quietly("A move is already being processed.")); return; }
    const played = play(session.game, Number(match![2]));
    if (!played) { await i.reply(quietly("That square is already taken.")); return; }
    const next = playBot(played);
    session.busy = true;
    try {
      await i.update(boardMessage(match![1]!, next));
      session.game = next;
      if (next.result !== null) this.#games.delete(match![1]!);
      else session.expiresAt = this.now() + lifetimeMs;
    } finally {
      session.busy = false;
    }
  }
}
