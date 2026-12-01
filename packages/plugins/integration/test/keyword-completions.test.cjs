// The words plugins claim are offered as completions where TypeScript offers keywords of the same kind: the words of
// statements and expressions beside `if`, and the words of types beside `number`.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLanguageService } = require("../../test-support/compile.cjs");
const { useAllPlugins } = require("./plugins.cjs");

useAllPlugins();

const statementWords = ["match", "reify", "data", "def", "perform", "handle", "typeclass", "assert", "newtype", "effect", "field"];
const typeWords = ["match", "Reified", "auto", "Type"];

function completionNames(text, fileName = "/index.tspp") {
  const service = createLanguageService(fileName, text, { noLib: false, lib: ["lib.es2022.d.ts"], strict: true });
  const info = service.getCompletionsAtPosition(fileName, text.length, {});
  return new Set(info?.entries.map(entry => entry.name) ?? []);
}

test("plugin keywords are offered where statements and expressions go", () => {
  for (const text of ["const a = 1;\nma", "const a = re", "function f() {\n  pe"]) {
    const names = completionNames(text);
    for (const word of statementWords) assert.ok(names.has(word), `${word} after ${JSON.stringify(text)}`);
    assert.ok(!names.has("Reified"), `Reified after ${JSON.stringify(text)}`);
  }
});

test("plugin type words are offered where types go", () => {
  for (const text of ["type T = Re", "let v: au"]) {
    const names = completionNames(text);
    for (const word of typeWords) assert.ok(names.has(word), `${word} after ${JSON.stringify(text)}`);
    assert.ok(!names.has("perform"), `perform after ${JSON.stringify(text)}`);
  }
});

test("plugin keywords are not offered after a dot, in strings and comments, or in TypeScript files", () => {
  for (const text of ["const o = { x: 1 };\no.x", "const s = \"ma", "// ma"]) {
    const names = completionNames(text);
    assert.ok(!names.has("match") && !names.has("reify"), JSON.stringify(text));
  }
  const names = completionNames("const a = 1;\nma", "/index.ts");
  assert.ok(names.has("if"));
  assert.ok(!names.has("match") && !names.has("reify"));
});

test("tokens and plugin words TypeScript already offers appear once", () => {
  const service = createLanguageService("/index.tspp", "const a = 1;\nle", { noLib: false, lib: ["lib.es2022.d.ts"], strict: true });
  const entries = service.getCompletionsAtPosition("/index.tspp", 15, {}).entries;
  assert.equal(entries.filter(entry => entry.name === "let").length, 1);
  assert.ok(!entries.some(entry => entry.name === "_" || entry.name === "@"));
});
