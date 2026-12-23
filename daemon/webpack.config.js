const path = require("path");
const nodeExternals = require("webpack-node-externals");

/**
 * Optional native-acceleration packages that are loaded by their consumers
 * inside try/catch with a pure-JS fallback (ws loads bufferutil and
 * utf-8-validate, ssh2 loads cpu-features). We never want webpack to bundle a
 * `.node` binary, so in bundle mode these stay external.
 */
const OPTIONAL_NATIVE_EXTERNALS = ["bufferutil", "utf-8-validate", "cpu-features"];

/**
 * The externals type must be spelled out per entry. webpack's default
 * externalsType is "var", which compiles an external to a global-variable
 * lookup (`if (typeof bufferutil === 'undefined') throw ...;
 * module.exports = bufferutil;`), not a require; for a hyphenated name such as
 * `utf-8-validate` that lookup is a subtraction expression and throws a
 * ReferenceError instead of MODULE_NOT_FOUND. The "commonjs" type makes the
 * bundle emit `module.exports = require("<name>")`, so a missing package throws
 * a real MODULE_NOT_FOUND that the consumer's try/catch handles.
 */
const OPTIONAL_NATIVE_EXTERNALS_COMMONJS = Object.fromEntries(
  OPTIONAL_NATIVE_EXTERNALS.map((name) => [name, `commonjs ${name}`])
);

/**
 * BUNDLE=1 => production packaging: inline the entire dependency tree (every
 * npm package + all language packs via the static `@languages` imports) so the
 * emitted app.js runs with bare `node` and no `node_modules` installed.
 * Otherwise (dev) keep deps external for fast incremental rebuilds.
 */
const BUNDLE = process.env.BUNDLE === "1";

/**
 * Externalize native `.node` binary requires (e.g. ssh2's
 * `./crypto/build/Release/sshcrypto.node`) as CommonJS so webpack emits
 * `module.exports = require("...")` instead of trying to parse the binary
 * (build error). The type goes in the returned string ("commonjs <request>"):
 * an object such as `{ commonjs: request }` only supplies the request for the
 * "commonjs" type while the module still compiles with the default "var" type,
 * which emits `module.exports = undefined`. These binaries are pure
 * acceleration: their consumers load them inside `try { } catch { }` and fall
 * back to pure JS. The request is relative, so at runtime it resolves next to
 * app.js, where no binary is shipped: the require throws MODULE_NOT_FOUND and
 * the consumer takes the pure-JS path.
 */
function externalNativeNodeBinary({ request }, callback) {
  if (typeof request === "string" && /\.node$/.test(request)) {
    return callback(null, `commonjs ${request}`);
  }
  callback();
}

/**
 * @type {import('webpack').Configuration}
 */
module.exports = {
  mode: "production",
  entry: "./src/app.ts",
  module: {
    rules: [
      {
        // Imports written in common/src resolve from this app's node_modules only
        // (no fallback to common/node_modules), so a package shared with common is
        // bundled once, from the app's own install. The app must therefore declare
        // every runtime dependency of common with the same range; a missing one fails
        // the build with "Module not found" (scripts/check-backend-deps.mjs checks
        // the ranges).
        include: path.resolve(__dirname, "../common/src"),
        resolve: {
          modules: [path.resolve(__dirname, "node_modules")]
        }
      },
      {
        test: /\.ts/,
        use: "ts-loader",
        exclude: /node_modules/
      },
      {
        // formidable v2 (nested inside koa-body) loads its plugins via a dynamic
        // `require(path.join(...))` that webpack cannot trace. This loader rewrites
        // it into a statically-analyzable form so the plugin files get bundled into
        // app.js. See webpack/formidable-plugin.loader.js.
        test: /node_modules[\\/](?:koa-body[\\/]node_modules[\\/])?formidable[\\/]src[\\/]Formidable\.js$/,
        loader: path.resolve(__dirname, "webpack/formidable-plugin.loader.js")
      }
    ]
  },
  target: "node",
  devtool: "source-map",
  optimization: {
    chunkIds: "named",
    minimize: false,
    mangleExports: false,
    moduleIds: "named"
  },
  externalsPresets: { node: true },
  externals: BUNDLE
    ? [OPTIONAL_NATIVE_EXTERNALS_COMMONJS, externalNativeNodeBinary]
    : [
        nodeExternals({
          allowlist: ["mcsmanager-common"]
        })
      ],
  output: {
    filename: "app.js",
    path: path.resolve(__dirname, "production")
  },
  resolve: {
    extensions: [".ts", ".js"],
    alias: {
      "@languages": path.resolve(__dirname, "../languages"),
      "mcsmanager-common": path.resolve(__dirname, "../common/src/index.ts")
    }
  }
};
