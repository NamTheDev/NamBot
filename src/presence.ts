import { PresencePolicy, bit } from "./policy/decisions";
import { ActivityType, type PresenceData } from "discord.js";

// Display-only ways to say “Life is good”. The bot never executes them.
export const codeSnippets = [
  "console.log([\"Life\", \"is\", \"good\"].join(\" \"));", // JavaScript
  "const life: \"good\" = \"good\"; console.log(`Life is ${life}`);", // TypeScript
  "print(\"Life is\", \"good\")", // Python
  "puts %w[Life is good].join(\" \")", // Ruby
  "fn main() { println!(\"Life is {}\", \"good\"); }", // Rust
  "package main;import\"fmt\";func main(){fmt.Print(\"Life is good\")}", // Go
  "int puts(const char*); int main(void){puts(\"Life is good\");}", // C
  "System.Console.WriteLine(\"Life is good\");", // C#
  "System.out.printf(\"Life is %s%n\", \"good\");", // Java (JShell)
  "print([\"Life\", \"is\", \"good\"].joined(separator: \" \"))", // Swift
  "fun main() = println(\"Life is good\")", // Kotlin
  "printf '%s %s %s\\n' Life is good", // Bash
  "print((\"Life is %s\"):format(\"good\"))", // Lua
  "IO.puts(\"Life is \" <> \"good\")", // Elixir
  "main = putStrLn (\"Life is \" ++ \"good\")", // Haskell
  "SELECT 'Life is ' || 'good' AS message;", // SQL
  "print \"Life is good\\n\";", // Perl
  "<?php echo \"Life is \", \"good\", PHP_EOL;", // PHP
  "void main() => print('Life is good');", // Dart
  "Write-Output ('Life is ' + 'good')", // PowerShell
] as const;
const activityIndexes = new Map<string, number>(codeSnippets.map((text, index) => [text, index]));

export function nextActivity(previous?: string) {
  const previousIndex = previous === undefined ? undefined : activityIndexes.get(previous);
  const eligibleCount = codeSnippets.length - (previousIndex === undefined ? 0 : 1);
  const rank = Math.floor(Math.random() * eligibleCount);
  // Skip the previous slot without copying the roster or rerolling.
  return codeSnippets[PresencePolicy.presence_slot(bit(previousIndex!==undefined && rank>=previousIndex),rank)]!;
}

export function codePresence(snippet: string): PresenceData {
  return { status: "online", activities: [{ name: "Custom Status", state: snippet, type: ActivityType.Custom }] };
}
