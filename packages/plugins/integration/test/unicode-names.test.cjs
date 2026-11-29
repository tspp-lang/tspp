// Names may be written in any script ECMAScript allows. Each plugin scans source text for the names its syntax declares,
// so each case below writes one source with English names and again with Chinese ones: the compiler and the editor must
// answer both the same way, name for name.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ts, createProgram, diagnosticMessages, createLanguageService } = require("../../test-support/compile.cjs");
const { useAllPlugins } = require("./plugins.cjs");

useAllPlugins();

const options = { noLib: false, lib: ["lib.es2022.d.ts"] };

const cases = {
  "modern-syntax": [`
    class Calculator {
      total(left: number, right: number): number do {
        return left + right;
      }
    }
    def answer = new Calculator().total(19, 23);
    export const result: number = answer;`,
  { Calculator: "计算器", total: "总数", answer: "答案", result: "结果" }],
  "advanced-classes": [`
    class Counter {
      field count: number = 0 {
        get() { return field; }
        set(next) { field = next; }
      }
    }
    data class Point(x: number, y: number)
    export const point = new Point(1, 2);
    export const counter = new Counter();`,
  { Counter: "计数器", count: "次数", Point: "点", point: "某点", counter: "某计数器" }],
  "static-interface-members": [`
    interface Parsable {
      static parse(text: string): Parsable;
    }
    class Box implements Parsable {
      constructor(readonly value: string) {}
      static parse(text: string): Box { return new Box(text); }
    }
    export const box = Box.parse("x");`,
  { Parsable: "可解析", Box: "盒子", box: "某盒子" }],
  "nominal-types": [`
    data Option<T> = None | Some(value: T);
    newtype UserId = number;
    export const id = UserId(1);
    export const option: Option<number> = Some(1);
    export function unwrap(x: Option<number>): number { return match x { None => 0, Some(v) => v }; }`,
  { Option: "选项", None: "无", Some: "有", UserId: "用户编号", option: "某选项", unwrap: "取值" }],
  "typeclasses": [`
    typeclass Equal<A> {
      equals(a: A, b: A): boolean;
    }
    impl NumberEqual = Equal<number> {
      equals(a, b) { return a === b; }
    }
    export const same: boolean = NumberEqual.equals(1, 1);`,
  { Equal: "相等", equals: "相等于", NumberEqual: "数字相等", same: "相同" }],
  "algebraic-effects": [`
    effect Logger {
      info(message: string): void;
    }
    export function greet() / Logger: void {
      perform Logger.info("hi");
    }`,
  { Logger: "日志", info: "记录", greet: "问候" }],
  "type-computation": [`
    export type Identity: Type1 = <A>(value: A) => A;
    const same = <A>(value: A): A => value;
    export const identity: Identity = same;
    type Two: Nat = NatAdd<Succ<Zero>, Succ<Zero>>;
    export const two: Two = 2;
    data DependentPair {
      Pack: (A: Type, x: A) => DependentPair
    }
    export const pair: DependentPair = Pack(reify string, "text");`,
  { Identity: "多态恒等", same: "原样", identity: "恒等", Two: "二", two: "两个", DependentPair: "依赖对", Pack: "构造依赖对", pair: "某对" }],
};

const identifier = name => new RegExp(String.raw`(?<![\p{ID_Continue}$])${name}(?![\p{ID_Continue}$])`, "gu");

/** What the compiler and the editor say about `source`, with each name in `names` at every place it occurs. */
function answers(source, names) {
  const service = createLanguageService("/main.tspp", source, options);
  const hovers = names.flatMap(name => [...source.matchAll(identifier(name))].map(match => {
    const info = service.getQuickInfoAtPosition("/main.tspp", match.index);
    return info ? ts.displayPartsToString(info.displayParts) : "(none)";
  }));
  const spans = service.getEncodedSemanticClassifications("/main.tspp", { start: 0, length: source.length }, ts.SemanticClassificationFormat.TwentyTwenty).spans;
  const tokens = [];
  for (let index = 0; index < spans.length; index += 3) tokens.push(`${source.slice(spans[index], spans[index] + spans[index + 1])}:${spans[index + 2]}`);
  return { diagnostics: diagnosticMessages(createProgram(source, options).program), hovers, tokens };
}

for (const [plugin, [english, chinese]] of Object.entries(cases)) {
  test(`${plugin}: Chinese names work as English ones do`, () => {
    let source = english;
    for (const [from, to] of Object.entries(chinese)) source = source.replace(identifier(from), to);
    const expected = answers(english, Object.keys(chinese));
    assert.deepEqual(expected.diagnostics, [], `The English source of ${plugin} should check cleanly`);
    // Longer names first, so that `某点` maps back before the `点` inside it.
    const back = Object.entries(chinese).sort(([, left], [, right]) => right.length - left.length);
    const actual = JSON.parse(back.reduce((text, [from, to]) => text.split(to).join(from), JSON.stringify(answers(source, Object.values(chinese)))));
    assert.deepEqual(actual, expected);
  });
}

test("hovers name what was declared, in the author's script", () => {
  const source = "effect 日志 {\n  记录(message: string): void;\n}\ndata 选项<T> = 无 | 有(value: T);";
  const service = createLanguageService("/main.tspp", source, options);
  const hover = name => ts.displayPartsToString(service.getQuickInfoAtPosition("/main.tspp", source.indexOf(name))?.displayParts ?? []);
  assert.equal(hover("日志"), "effect 日志");
  assert.equal(hover("选项"), "data 选项<T> = 无 | 有(value: T)");
});
