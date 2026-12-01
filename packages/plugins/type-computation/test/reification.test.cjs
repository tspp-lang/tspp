// End-to-end behavior of runtime reification: `reify T` and an expression-level `match` on type patterns lower to
// ordinary TypeScript while parsing, the checker selects an arm, and emit keeps only that arm.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ts, usePlugins, createProgram, diagnosticMessages, emitJavaScript, createLanguageService } = require("../../test-support/compile.cjs");
const { typeComputationPlugin } = require("../dist");

usePlugins(typeComputationPlugin);

const options = { noLib: false, lib: ["lib.es2022.d.ts"], declaration: true };

function compile(source, extra = {}) {
  const { program, outputs } = createProgram({ "/main.tspp": source }, { ...options, ...extra });
  const messages = diagnosticMessages(program);
  const javascript = emitJavaScript(program, outputs);
  const declarations = [...outputs].filter(([fileName]) => fileName.endsWith(".d.ts")).map(([, text]) => text).join("\n");
  return { messages, javascript, declarations };
}

test("reify produces a serializable descriptor whose type carries the represented type", () => {
  const { messages, javascript, declarations } = compile(`
    export const text = reify string;
    export const list = reify Array<  string >;
    export const kind: "type" = text.kind;
    export const represented: string[] = null! as typeof list.__tspp_reified_type;
  `);
  assert.deepEqual(messages, []);
  // The run-time shape lists what the type is a union of; a type no run-time pattern can test has none.
  assert.match(javascript, /exports\.text = \{ kind: "type", text: "string", shape: \["string"\] \};/);
  assert.match(javascript, /exports\.list = \{ kind: "type", text: "Array<string>", shape: null \};/);
  assert.match(declarations, /__tspp_reified_type: Array<string>;/);
});

test("match selects the first arm whose pattern accepts the described type and emits only that arm", () => {
  const { messages, javascript, declarations } = compile(`
    declare function effect(): void;
    const text = reify string;
    const literal = reify "a";
    export const selected = match (effect(), text) { number => 1, string => "text", _ => false };
    export const accepted = match literal { string => "string", _ => "fallback" };
    export const fallback = match reify boolean { number => 1, string => "text", _ => false };
  `);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.selected = \(\(effect\(\), text\), "text"\);/);
  assert.match(javascript, /exports\.accepted = "string";/);
  assert.match(javascript, /exports\.fallback = false;/);
  // The scrutinee runs once, for its effects; the other arms do not run.
  assert.equal(javascript.match(/effect\(\)/g).length, 1);
  assert.doesNotMatch(javascript, /_tspp|__tspp|"number"/);
  assert.match(declarations, /selected: string;/);
  assert.match(declarations, /fallback: boolean;/);
});

test("infer captures become type parameters of their arm", () => {
  const { messages, javascript, declarations } = compile(`
    const pairs = reify Map<string, number[]>;
    export const values = match pairs {
      Map<infer K, infer V> => [] as [K, V][],
      _ => null
    };
    export const first: [string, number[]] | undefined = values[0];
  `);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.values = \[\];/);
  assert.match(declarations, /values: \[string, number\[\]\]\[\];/);
});

test("a scrutinee that is not a descriptor selects the wildcard arm", () => {
  const { messages, javascript } = compile(`
    declare const plain: { kind: "type"; text: string };
    export const chosen = match plain { string => 1, _ => "wildcard" };
  `);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.chosen = "wildcard";/);
});

test("arms are checked even when they are not selected", () => {
  const { messages } = compile(`
    export const chosen = match reify string { string => 1, number => missing, Missing => 2, _ => 0 };
  `);
  assert.deepEqual(messages, ["Cannot find name 'missing'.", "Cannot find name 'Missing'."]);
});

test("unused-declaration checks see no generated names", () => {
  const { messages } = compile(`
    export const chosen = match reify string { Array<infer E> => 1, string => 2, _ => 0 };
  `, { noUnusedLocals: true, noUnusedParameters: true });
  assert.deepEqual(messages, []);
});

test("a parenthesized pattern names a type where bare names alone would be constructor patterns", () => {
  const { messages, javascript } = compile(`
    interface Point { x: number }
    const point = reify Point;
    export const named = match point { (Date) => "date", (Point) => "point", _ => "other" };
    export const mixed = match point { Date => "date", string => "text", Point => "point", _ => "other" };
  `);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.named = "point";/);
  assert.match(javascript, /exports\.mixed = "point";/);
});

test("a match whose arms are all bare names is not a type match", () => {
  // Those arms are constructor patterns, which belong to \`nominal-types\`; without it, \`match\` is a name.
  const { messages } = compile(`
    const point = reify Date;
    export const chosen = match point { Date => 1, _ => 0 };
  `);
  assert.ok(messages.length > 0);
  assert.ok(messages.every(message => !/'_' arm/.test(message)), messages.join("\n"));
});

test("match requires a final '_' arm", () => {
  assert.match(compile("export const a = match reify string { string => 1 };").messages.join("\n"), /must end with an '_' arm/);
  assert.match(compile("export const a = match reify string { _ => 1, string => 2, _ => 3 };").messages.join("\n"), /'_' arm must be the last arm/);
});

test("reify and match remain ordinary identifiers elsewhere", () => {
  const { messages, javascript } = compile(`
    const reify = 1, match = 2;
    export const sum = reify + match;
    export const called = [reify].map(match => match)[0];
  `);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.sum = reify \+ match;/);
});

test("editors see the authored captures and no generated parameters", () => {
  const source = `const list = reify Array<string>;
export const values = match list {
  Array<infer Element> => [] as Element[],
  _ => []
};
`;
  const service = createLanguageService("/main.tspp", source);
  const capture = source.indexOf("Element");
  const quickInfo = service.getQuickInfoAtPosition("/main.tspp", source.lastIndexOf("Element"));
  assert.match(ts.displayPartsToString(quickInfo.displayParts), /^\(type parameter\) Element/);
  const references = service.findReferences("/main.tspp", capture)[0].references.map(reference => reference.textSpan.start);
  assert.deepEqual(references, [capture, source.lastIndexOf("Element")]);
  const hints = service.provideInlayHints("/main.tspp", { start: 0, length: source.length }, {
    includeInlayParameterNameHints: "all",
    includeInlayFunctionParameterTypeHints: true,
    includeInlayFunctionLikeReturnTypeHints: true,
  });
  assert.deepEqual(hints, []);
});

test("Reified<T> types reified descriptors and preserves authored syntax in declarations", () => {
  const source = `
    export type Witness<A: Type, F: Type => Type> = [Reified<A>, F<A>];
    export const pair: Witness<number, <A> =>> A> = [reify number, 1];
    export const matched = match pair[0] { number => "num", _ => "other" };
    export type Exists<F: Type => Type> = <R>(k: <A>(witness: Reified<A>, val: F<A>) => R) => R;
  `;
  const { messages, javascript } = compile(source);
  assert.deepEqual(messages, []);
  assert.match(javascript, /exports\.matched = "num";/);

  const { program, outputs } = createProgram({ "/main.tspp": source }, { ...options, declaration: true, emitDeclarationOnly: true });
  program.emit();
  const tsppDts = [...outputs].find(([fileName]) => fileName.endsWith(".d.tspp"))?.[1] ?? "";
  assert.match(tsppDts, /Reified<A>/);
});

test("local Reified declaration shadows the built-in type", () => {
  const { messages } = compile(`
    type Reified<T> = { custom: T };
    export const ok: Reified<number> = { custom: 1 };
    // @ts-expect-error local Reified is not the built-in descriptor
    export const bad: Reified<number> = reify number;
  `);
  assert.deepEqual(messages, []);
});
