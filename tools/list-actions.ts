// Prints every PlayMaker action name registered by src/fsm/actions.ts (one per line).
// usage: npx tsx tools/list-actions.ts
import { ACTIONS } from "../src/fsm/runtime";
import "../src/fsm/actions";

console.log([...ACTIONS.keys()].sort().join("\n"));
