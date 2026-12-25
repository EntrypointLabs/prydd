const path = require("path");
const { getSentryExpoConfig } = require("@sentry/react-native/metro");
const { withNativeWind } = require('nativewind/metro');

const config = getSentryExpoConfig(__dirname);

// A module is loaded the first time something in it is used, not when the file
// that imports it loads. Without this the whole bundle runs before the first
// screen: about 4,700 modules against about 1,700 with it. A module that must
// run at launch for what it does, not what it exports, needs a bare
// `import "./module"`, which is never deferred.
const baseTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const options = (await baseTransformOptions?.(...args)) ?? {};
  return {
    ...options,
    transform: { ...options.transform, inlineRequires: true },
  };
};

// Privy's @privy-io/expo pulls in jose (exports-only). Without the "browser"
// resolver condition, Metro picks jose's Node build (dist/node/esm), which
// imports the built-in "crypto" module and fails to bundle on React Native.
// Enabling package exports + the browser condition routes jose to its RN build.
config.resolver.unstable_enablePackageExports = true;
config.resolver.unstable_conditionNames = ["react-native", "browser", "require"];

// @privy-io/expo imports expo-apple-authentication unconditionally for its Apple
// OAuth path. That package was removed (its config plugin injects a Sign-in-with-
// Apple entitlement a free Apple team can't provision), so alias the import to a
// local stub — Prydd uses Privy email OTP only and never triggers Apple sign-in.
const appleAuthShim = path.resolve(__dirname, "shims/expo-apple-authentication.js");

// @prydd/smart-account is consumed from its TypeScript source rather than its
// build output: `dist` is excluded from EAS archives and nothing builds it
// there, so the package's `exports` would point at files that do not exist on
// the build machine. Its sources use `.js` suffixes on relative imports, which
// Metro does not map back to `.ts` on its own.
const smartAccountSrc = path.resolve(__dirname, "../../packages/smart-account/src");
// Same reason as smart-account: workspace packages are read from source.
const analyticsSrc = path.resolve(__dirname, "../../packages/analytics/src/index.ts");
// These publish an ES module build and a CommonJS build. Metro picks by how the
// importing file asked, so `import` in one place and `require` in another each
// pulled in their own copy, and a value made by one failed the other's
// `instanceof`. Each is resolved as the one build named here, everywhere.
const singleBuildPackages = new Map([
  ["zod", "require"],
  ["bignumber.js", "require"],
  ["@solana/buffer-layout-utils", "require"],
  // Inline requires lose track of an import that is only handed on under
  // another name (`const WINDOW = GLOBAL_OBJ`) and resolve it as a `require`,
  // which would bundle the CommonJS build beside the ES module one.
  ["@sentry/core", "import"],
]);
const baseResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const build = singleBuildPackages.get(moduleName);
  if (build && context.isESMImport !== (build === "import")) {
    return (baseResolveRequest ?? context.resolveRequest)(
      { ...context, isESMImport: build === "import" },
      moduleName,
      platform
    );
  }
  if (moduleName === "expo-apple-authentication") {
    return { type: "sourceFile", filePath: appleAuthShim };
  }
  // react-native-qrcode-svg loads react-native-svg's CSS support for its
  // `logoSVG` prop, which drags a CSS parser and a DOM serializer (about 320 KB)
  // into the bundle. Prydd's QR codes carry no logo, so that one import resolves
  // to nothing. Remove this rule before passing `logoSVG` a bundled asset.
  if (
    moduleName === "react-native-svg/css" &&
    context.originModulePath.includes(
      `${path.sep}react-native-qrcode-svg${path.sep}`
    )
  ) {
    return { type: "empty" };
  }
  if (moduleName === "@prydd/analytics") {
    return { type: "sourceFile", filePath: analyticsSrc };
  }
  if (moduleName === "@prydd/smart-account") {
    return { type: "sourceFile", filePath: path.join(smartAccountSrc, "index.ts") };
  }
  if (
    context.originModulePath.startsWith(smartAccountSrc) &&
    moduleName.startsWith("./") &&
    moduleName.endsWith(".js")
  ) {
    return {
      type: "sourceFile",
      filePath: path.join(
        path.dirname(context.originModulePath),
        moduleName.replace(/\.js$/, ".ts")
      ),
    };
  }
  return (baseResolveRequest ?? context.resolveRequest)(
    context,
    moduleName,
    platform
  );
};

module.exports = withNativeWind(config, {input: './global.css'});
