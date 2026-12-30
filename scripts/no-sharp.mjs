// Only for the offline tests: as on a computer where sharp is missing or can't
// run. Loaded before the app's own code, so nothing gets it.
import { registerHooks } from "node:module";

registerHooks({
  resolve(name, context, next) {
    if (name === "sharp") throw new Error("sharp can't be loaded");
    return next(name, context);
  },
});
