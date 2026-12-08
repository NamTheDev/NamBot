import Policy, {type Actor,type Bit,type Scope,type Access} from "../bend/nambot/Policy.mjs";
export {Policy};
export type {Scope};
export const bit = (flag:boolean):Bit => ({$:flag ? "Yes" : "No"});
export const actor = (isOwner:boolean):Actor => ({$:isOwner ? "Owner" : "OtherUser"});
export const permits = (value:Access) => value?.$ === "Permit";
export {default as ReplyPolicy,type Address,type RuleState} from "../bend/autoresponse/Policy.mjs";
