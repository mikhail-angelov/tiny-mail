import { boolean, exactOptional, integer, maxValue, minValue, number, object, picklist, pipe, safeParse } from "valibot";
import type { Appearance, Preferences } from "../shared/contract.ts";

const pixels = exactOptional(pipe(number(),integer(),minValue(1),maxValue(4096)));
const layout = object({theme:picklist(["system","light","dark"]),sidebar:pixels,list:pixels});
export function appearance(input:unknown):Appearance|undefined {
  const result = safeParse(layout,input);
  if (result.success) return result.output;
}

const options = object({language:exactOptional(picklist(["ru","en"])),theme:picklist(["system","light","dark"]),autoRead:boolean(),notifications:boolean()});
export function preferences(input:unknown):Preferences|undefined {
  const result=safeParse(options,input);
  if (result.success) return result.output;
}
