export type Flag = Readonly<{$: "No" | "Yes"}>;
export type Address = Readonly<{$: "NotAddressed" | "Direct" | "Plain"}>;
export type RuleState = Readonly<{$: "Missing" | "Disabled" | "Active"}>;
type Decision = Readonly<{$: "Ignore" | "Reply"}>;
declare const Policy: Readonly<{decide(human: Flag, cooling: Flag, rule: RuleState, address: Address, plain: Flag): Decision}>;
export default Policy;
