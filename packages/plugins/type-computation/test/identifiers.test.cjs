// Names the term syntax reads may be written in any script, as ECMAScript allows.
const assert = require("node:assert/strict");
const test = require("node:test");
const { usePlugins, createProgram, diagnosticMessages } = require("../../test-support/compile.cjs");
const { typeComputationPlugin, parseDependentType } = require("../dist");

usePlugins(typeComputationPlugin);

const options = { noLib: false, lib: ["lib.es2022.d.ts"] };
const check = source => diagnosticMessages(createProgram(source, options).program);

test("binders and aliases may have names outside ASCII", () => {
  const term = parseDependentType("(类型: Type, 值: 类型) => 类型");
  assert.equal(term.kind, "pi");
  assert.deepEqual(check(`
    type 二: Nat = NatAdd<Succ<Zero>, Succ<Zero>>;
    export const two: 二 = 2;`), []);
  assert.deepEqual(check(`
    type 二: Nat = NatAdd<Succ<Zero>, Succ<Zero>>;
    export const bad: 二 = 3;`), ["Type '3' is not assignable to type '2'."]);
});
