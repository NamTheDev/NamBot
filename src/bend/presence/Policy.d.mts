import type {Bit} from "../shared/types";

declare const Policy: Readonly<{
  presence_slot(skip: Bit, rank: number): number;
}>;
export default Policy;
