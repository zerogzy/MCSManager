// Lets a plain Node child process import the daemon's TypeScript sources
// (Node strips the types): extensionless relative imports
// resolve to the .ts file. Used by tests that need a separate process, e.g.
// ctty_probe.mjs.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        return next(specifier + ".ts", context);
      }
      throw error;
    }
  }
});
