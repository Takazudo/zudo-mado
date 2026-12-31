import { assemble, ids } from "./author.mjs";
for (const id of ids) await assemble(id, "programs/p01/" + id);
