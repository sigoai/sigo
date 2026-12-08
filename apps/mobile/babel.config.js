// babel-preset-expo handles RN/Hermes transpilation (including TS).
// NativeWind v4: `jsxImportSource: "nativewind"` + `nativewind/babel` compiles className into RN styles.
// React Compiler is enabled via app.json experiments.reactCompiler and wired by babel-preset-expo per Expo conventions.
module.exports = function (api) {
  api.cache(true);
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }], "nativewind/babel"],
  };
};
