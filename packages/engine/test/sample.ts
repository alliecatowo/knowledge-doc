import { evaluate } from "../src/index.ts";
import { fixture } from "./fixture.ts";
process.stdout.write(
  JSON.stringify(await evaluate({ base: fixture("base"), head: fixture("head") }), null, 2) + "\n",
);
