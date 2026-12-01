const assert = require("node:assert/strict");
const { test } = require("node:test");
const { definePlugin, TSPP_PLUGIN_API_VERSION } = require("../dist");
const { TSPPPluginActivationError, TSPPPluginHost } = require("../dist/host");

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

const compiler = {
  registerProgramAnalyzer(_pluginId, _analyzer) { return () => {}; },
  registerSourcePreprocessor(_pluginId, _preprocessor) { return () => {}; },
};

function plugin(id, activate = () => {}, manifest = {}) {
  return definePlugin({
    manifest: { id, version: "0.0.1", apiVersion: TSPP_PLUGIN_API_VERSION, ...manifest },
    facets: { compiler: { activate } },
  });
}

test("definePlugin preserves the plugin object", () => {
  const value = plugin("test/identity");
  assert.equal(definePlugin(value), value);
});

test("the host activates in registration order and disposes in reverse order", () => {
  const events = [];
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.register(plugin("test/one", context => {
    events.push(`activate:${context.pluginId}`);
    context.onDispose(() => events.push("dispose:one:first"));
    return () => events.push("dispose:one:last");
  }));
  host.register(plugin("test/two", () => {
    events.push("activate:test/two");
    return () => events.push("dispose:two");
  }));

  host.activateAll();
  host.dispose();

  assert.deepEqual(events, [
    "activate:test/one",
    "activate:test/two",
    "dispose:two",
    "dispose:one:last",
    "dispose:one:first",
  ]);
});

test("the host rejects duplicate ids and incompatible APIs", () => {
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.register(plugin("test/duplicate"));
  assert.throws(() => host.register(plugin("test/duplicate")), /Duplicate TSPP plugin id/);
  assert.throws(() => host.register({
    manifest: { id: "test/future", version: "0.0.1", apiVersion: TSPP_PLUGIN_API_VERSION + 1 },
    facets: {},
  }), /requires API \d+; host API is/);
});

test("features discovered after activation can register their compiler facet", () => {
  const events = [];
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.activateAll();
  host.registerAndActivate(plugin("test/dynamic", () => events.push("dynamic")));
  assert.deepEqual(events, ["dynamic"]);
  assert.deepEqual(host.list().map(manifest => manifest.id), ["test/dynamic"]);
});

test("activation failure rolls back activated plugins", () => {
  const events = [];
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.register(plugin("test/ready", () => () => events.push("dispose:ready")));
  host.register(plugin("test/failing", context => {
    context.onDispose(() => events.push("dispose:failing"));
    throw new Error("boom");
  }));

  assert.throws(() => host.activateAll(), TSPPPluginActivationError);
  assert.deepEqual(events, ["dispose:failing", "dispose:ready"]);
});

test("required and optional dependencies determine activation order", () => {
  const events = [];
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.register(plugin("test/consumer", () => events.push("consumer"), {
    requires: ["test/core"], optionalDependencies: ["test/optional"],
  }));
  host.register(plugin("test/optional", () => events.push("optional")));
  host.register(plugin("test/core", () => events.push("core")));
  host.activateAll();
  assert.deepEqual(events, ["core", "optional", "consumer"]);
});

test("missing, cyclic, and conflicting dependency graphs are rejected", () => {
  const missing = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  missing.register(plugin("test/consumer", undefined, { requires: ["test/missing"] }));
  assert.throws(() => missing.activateAll(), /requires missing plugin/);

  const cyclic = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  cyclic.register(plugin("test/a", undefined, { requires: ["test/b"] }));
  cyclic.register(plugin("test/b", undefined, { requires: ["test/a"] }));
  assert.throws(() => cyclic.activateAll(), /Cyclic TSPP plugin dependency/);

  const conflict = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  conflict.register(plugin("test/a", undefined, { provides: ["test/solver"] }));
  conflict.register(plugin("test/b", undefined, { provides: ["test/solver"] }));
  assert.throws(() => conflict.activateAll(), /both provide 'test\/solver'/);
});

test("plugins reach the APIs of their declared dependencies", () => {
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler, ts: { version: "test" } });
  const seen = [];
  host.register(plugin("test/provider", context => context.provide("test/api", { answer: 42 }), { provides: ["test/api"] }));
  host.register(plugin("test/consumer", context => {
    seen.push(context.ts.version, context.dependencies.get("test/api").answer, context.dependencies.get("test/absent"));
  }, { requires: ["test/provider"] }));
  host.activateAll();
  assert.deepEqual(seen, ["test", 42, undefined]);
});

test("an optional provider registered later is visible to a dependent that reads it lazily", () => {
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.activateAll();
  let read;
  host.registerAndActivate(plugin("test/consumer", context => { read = () => context.dependencies.get("test/api"); }, {
    optionalDependencies: ["test/provider"],
  }));
  assert.equal(read(), undefined);
  host.registerAndActivate(plugin("test/provider", context => context.provide("test/api", "late"), { provides: ["test/api"] }));
  assert.equal(read(), "late");
});

test("plugins cannot provide undeclared APIs or use undeclared dependencies", () => {
  const undeclaredProvide = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  undeclaredProvide.register(plugin("test/provider", context => context.provide("test/api", {})));
  assert.throws(() => undeclaredProvide.activateAll(), /must declare 'test\/api' in provides/);

  const undeclaredUse = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  undeclaredUse.register(plugin("test/provider", context => context.provide("test/api", {}), { provides: ["test/api"] }));
  undeclaredUse.register(plugin("test/consumer", context => context.dependencies.get("test/api")));
  assert.throws(() => undeclaredUse.activateAll(), /without declaring the dependency/);
});

test("late plugins can require already active capsules", () => {
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler });
  host.register(plugin("test/core"));
  host.activateAll();
  host.registerAndActivate(plugin("test/consumer", undefined, { requires: ["test/core"] }));
  assert.throws(
    () => host.registerAndActivate(plugin("test/broken", undefined, { requires: ["test/missing"] })),
    /requires missing plugin/,
  );
});

test("language-service facets register feature-owned semantic providers", () => {
  const providers = [];
  const languageService = {
    registerQuickInfoProvider(pluginId, provider) {
      const entry = { pluginId, provider };
      providers.push(entry);
      return () => providers.splice(providers.indexOf(entry), 1);
    },
  };
  const feature = definePlugin({
    manifest: { id: "test/tooling", version: "0.0.1", apiVersion: TSPP_PLUGIN_API_VERSION },
    facets: {
      languageService: {
        activate(context) {
          context.onDispose(context.languageService.registerQuickInfoProvider(() => ({
            start: 0, length: 4, display: "tooling", documentation: "owned by feature",
          })));
        },
      },
    },
  });
  const host = new TSPPPluginHost({ compilerVersion: "0.0.0", logger, compiler, languageService });
  host.register(feature).activateAll();
  assert.equal(providers[0].pluginId, "test/tooling");
  assert.equal(providers[0].provider({ fileName: "x.tspp", sourceText: "test", position: 1 }).display, "tooling");
  host.dispose();
  assert.equal(providers.length, 0);
});

test("maskNonCode blanks comments and literal text, keeping offsets and line breaks", () => {
  const { maskNonCode } = require("../dist");
  const expectMask = (text, expected) => {
    assert.equal(maskNonCode(text).length, text.length, text);
    assert.equal(maskNonCode(text).replace(/ +/g, " ").trim(), expected, text);
  };
  expectMask("a // with {\nb", "a \nb");
  expectMask("a /* with\n{ */ b", "a \n b");
  expectMask(`a "with { \\" }" b`, "a b");
  expectMask("a 'with' b", "a b");
  // Only the text of a template is blank: its substitutions are code, and may hold templates of their own.
  expectMask("a `with ${b + `c ${d}`} e` f", "a b + d f");
  // A brace inside a substitution does not end it.
  expectMask("`x${{ a: 1 }.a}y` z", "{ a: 1 }.a z");
  // A slash divides after a value and starts a regular expression elsewhere.
  expectMask("a / b / c", "a / b / c");
  expectMask("x = /with {/g; y", "x = ; y");
  expectMask("return /'/.test(s) // it's", "return .test(s)");
  // A name is one word in any script: `值in` is a value, not the keyword `in`, so the slash after it divides.
  expectMask("值in / 2 / 1", "值in / 2 / 1");
  // An unterminated string ends with its line, so the rest of the file stays code.
  expectMask(`a "b\nc`, "a \nc");
  expectMask("const a = `b${c}`; // d\r\nfunction f() {}", "const a = c ; \r\nfunction f() {}");
});

test("identifiers are recognized in any script", () => {
  const { identifierSource, isIdentifierText, nameEnd } = require("../dist");
  for (const name of ["Pair", "依赖对", "_x", "$", "名1", "Ωmega"]) assert.equal(isIdentifierText(name), true, name);
  for (const text of ["1名", "a-b", "", "依 赖"]) assert.equal(isIdentifierText(text), false, text);
  assert.deepEqual([..."data 依赖对 = x".matchAll(new RegExp(String.raw`data\s+(${identifierSource})`, "gu"))].map(match => match[1]), ["依赖对"]);
  // `\b` knows only ASCII and never matches after `依`; `nameEnd` ends the name there, and not inside `依赖`.
  assert.equal(/type\s+依\b/u.test("type 依 = 1"), false);
  assert.equal(new RegExp(String.raw`type\s+依${nameEnd}`, "u").test("type 依 = 1"), true);
  assert.equal(new RegExp(String.raw`type\s+依${nameEnd}`, "u").test("type 依赖"), false);
});

test("deactivating a plugin disposes it and lets it activate again", () => {
  const events = [];
  const host = new TSPPPluginHost({ compilerVersion: "1", logger, ts: {}, compiler });
  const dependency = plugin("test/dependency", () => { events.push("activate"); return () => events.push("dispose"); });
  host.activateAll();
  host.registerAndActivate(dependency);
  host.deactivate("test/dependency");
  assert.deepEqual(host.list(), []);
  host.registerAndActivate(dependency);
  assert.deepEqual(events, ["activate", "dispose", "activate"]);
  host.registerAndActivate(plugin("test/dependent", () => {}, { requires: ["test/dependency"] }));
  assert.throws(() => host.deactivate("test/dependency"), /requires 'test\/dependency'/);
});
