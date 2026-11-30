import { dataProperties } from "./representation";
import type { TSPPSyntaxCursor, TSPPSyntaxExtension, TSPPTypeScript } from "@tspp/plugin-sdk/compiler";
import type { TypePatternsAPI } from "@tspp/plugin-type-computation/api";
import type * as TS from "typescript-upstream";

import { createLoweredArrowToken, markGenerated, startsTypePatternArms } from "@tspp/plugin-sdk";

type PatternElement =
    | { readonly kind: "binding"; readonly name: TS.Identifier; }
    | { readonly kind: "nested"; readonly pattern: MatchPattern; }
    /**
     * `reify T` for a field that holds a type descriptor: the field is bound to a generated `name`, tested against the
     * pattern, and the result is checked under a copy of the pattern, parsed again from the same source.
     */
    | { readonly kind: "described"; readonly name: TS.Identifier; readonly pattern: TS.TypeNode; readonly copy: TS.TypeNode; };

type DescribedElement = Extract<PatternElement, { readonly kind: "described"; }>;

const Binding = (name: TS.Identifier): PatternElement => ({ kind: "binding", name });
const NestedPattern = (pattern: MatchPattern): PatternElement => ({ kind: "nested", pattern });

export interface MatchPattern {
    readonly variant: string;
    readonly start: number;
    readonly end: number;
    readonly elements: readonly PatternElement[];
}

export function getNestedPattern(element: PatternElement): MatchPattern | undefined {
    return element.kind === "nested" ? element.pattern : undefined;
}

export interface MatchArm {
    readonly patterns: readonly MatchPattern[];
    readonly guarded: boolean;
    /** The expression checked and emitted for this arm, including its field-binding calls. */
    readonly expression: TS.Expression;
    readonly body: TS.Expression;
    readonly guard?: TS.Expression;
    readonly fields: readonly { readonly expression: TS.Expression; readonly path: readonly number[]; }[];
}

/** What the diagnostics need from a lowered `match`: its scrutinee, its arms, and where its patterns are written. */
export interface LoweredMatch {
    readonly scrutinee: TS.Expression;
    readonly input: TS.Expression;
    readonly arms: readonly MatchArm[];
    readonly start: number;
    readonly end: number;
    /** Where each arm's patterns are written; diagnostics there come from the generated tag tests and field reads. */
    readonly patternRanges: readonly { readonly start: number; readonly end: number; }[];
    /** Where the type patterns of `reify T` fields are written, inside `patternRanges`: diagnostics there are their own. */
    readonly typePatternRanges: readonly { readonly start: number; readonly end: number; }[];
}

/** The expressions that end a lowered `match`: reaching one means no arm applied, which the exhaustiveness check rules out. */
const matchEnds = new WeakSet<TS.Node>();

export function isMatchEnd(node: TS.Node): boolean {
    return matchEnds.has(node);
}

export interface ValueMatches {
    readonly extension: TSPPSyntaxExtension;
    /** Lowered matches by the call expression they became. */
    readonly matches: WeakMap<TS.Node, LoweredMatch>;
    readonly count: () => number;
    readonly gadtVariants: WeakMap<TS.TypeChecker, WeakMap<LoweredMatch, ReadonlyMap<string, {
        readonly fieldNames: readonly string[];
        readonly fieldTypes: readonly TS.Type[];
        readonly reachable: boolean;
    }>>>;
    getGadtVariants?(type: TS.Type, checker: TS.TypeChecker): ReadonlyMap<string, {
        readonly fieldNames: readonly string[];
        readonly fieldTypes: readonly TS.Type[];
        readonly reachable: boolean;
    }> | undefined;
}

/**
 * `match value { A => a, B(x) if x > 0 => b, B(x) => c, _ => d }` lowers while it is parsed to a single-evaluation
 * tag dispatch, `(($m = value) => $m._tag === "A" ? a : ... : void 0 as never)()`. Fields are read by position from
 * `_values`, and each binding is the parameter of an immediately invoked arrow, so it gets the narrowed field type.
 * The checker sees ordinary TypeScript; exhaustiveness and pattern errors are reported separately.
 */
export function createValueMatches(
    ts: TSPPTypeScript,
    getTypePatterns: () => TypePatternsAPI | undefined,
    getClaimedExpressions: () => readonly string[],
): ValueMatches {
    const kinds = ts.SyntaxKind;
    let describedCount = 0;
    const matches = new WeakMap<TS.Node, LoweredMatch>();
    let count = 0;
    const range = <T extends TS.Node | TS.NodeArray<TS.Node>>(node: T, pos: number, end: number): T => ts.setTextRange(node, { pos, end });

    // `match` stays an ordinary identifier unless a scrutinee and its arms' `{` follow on the same line, so
    // `match = 6`, `match.x`, and `match(1)` followed by a block on the next line keep their TypeScript meaning.
    // `type-computation` shares the keyword: arms written as types, such as `number => ...`, are its.
    const isStart = (cursor: TSPPSyntaxCursor) => cursor.tokenText() === "match" && cursor.lookAhead(() => {
        cursor.nextToken();
        if (cursor.hasPrecedingLineBreak()) return false;
        cursor.parseAssignmentExpression();
        return cursor.token() === kinds.OpenBraceToken && !cursor.hasPrecedingLineBreak() && !startsTypePatternArms(ts, cursor);
    });

    function parsePattern(cursor: TSPPSyntaxCursor): MatchPattern {
        const start = cursor.getTokenStart();
        const variant = cursor.parseIdentifier();
        const elements: PatternElement[] = [];
        if (cursor.parseOptional(kinds.OpenParenToken)) {
            while (cursor.token() !== kinds.CloseParenToken && cursor.token() !== kinds.EndOfFileToken) {
                const typePatterns = getTypePatterns();
                if (typePatterns?.isPatternStart(cursor)) {
                    const name = range(cursor.factory.createIdentifier(`_tspp_described${describedCount++}`), -1, -1);
                    const copy = cursor.lookAhead(() => typePatterns.parsePattern(cursor));
                    elements.push({ kind: "described", name, pattern: typePatterns.parsePattern(cursor), copy });
                    if (!cursor.parseOptional(kinds.CommaToken)) break;
                    continue;
                }
                const nested = cursor.lookAhead(() => {
                    cursor.parseIdentifier();
                    return cursor.token() === kinds.OpenParenToken;
                });
                elements.push(nested ? NestedPattern(parsePattern(cursor)) : Binding(cursor.parseIdentifier()));
                if (!cursor.parseOptional(kinds.CommaToken)) break;
            }
            cursor.parseExpected(kinds.CloseParenToken);
        }
        return { variant: ts.idText(variant), start, end: cursor.getNodePos(), elements };
    }

    function parse(cursor: TSPPSyntaxCursor): TS.Expression {
        const f = cursor.factory;
        const pos = cursor.getNodePos();
        const keywordStart = cursor.getTokenStart();
        cursor.nextToken();
        const scrutinee = cursor.parseAssignmentExpression();
        cursor.parseExpected(kinds.OpenBraceToken);
        const parsedArms: { patterns: MatchPattern[]; guard?: TS.Expression; result: TS.Expression; start: number; }[] = [];
        while (cursor.token() !== kinds.CloseBraceToken && cursor.token() !== kinds.EndOfFileToken) {
            const start = cursor.getNodePos();
            const patterns = [parsePattern(cursor)];
            while (cursor.parseOptional(kinds.BarToken)) patterns.push(parsePattern(cursor));
            let guard: TS.Expression | undefined;
            if (cursor.token() === kinds.IfKeyword) {
                cursor.nextToken();
                guard = cursor.parseAssignmentExpression();
            }
            cursor.parseExpected(kinds.EqualsGreaterThanToken);
            const result = cursor.parseAssignmentExpression();
            parsedArms.push({ patterns, guard, result, start });
            if (!cursor.parseOptional(kinds.CommaToken)) break;
        }
        // Generated nodes sit, zero-width, at token starts, where a diagnostic on one has a valid span.
        const closeStart = cursor.getTokenStart();
        cursor.parseExpected(kinds.CloseBraceToken);
        const end = cursor.getNodePos();

        // A computed scrutinee is held by a parameter named after the `match` keyword, whose source range it takes, so
        // the parameter covers `match <scrutinee>` and its name prints from source.
        const temporaryName = "match";
        /** A fresh reference to the scrutinee itself when reading it again is free, as for `value` or `this.state.value`. */
        const copyOf = (expression: TS.Expression): TS.Expression | undefined => {
            // A name another plugin's syntax gives a meaning to is not a free reference: it must stay where it was written.
            if (ts.isIdentifier(expression)) return getClaimedExpressions().includes(ts.idText(expression)) ? undefined : f.createIdentifier(ts.idText(expression));
            if (expression.kind === kinds.ThisKeyword) return f.createThis();
            if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.name)) {
                const object = copyOf(expression.expression);
                return object && f.createPropertyAccessExpression(object, f.createIdentifier(ts.idText(expression.name)));
            }
            if (ts.isParenthesizedExpression(expression)) return copyOf(expression.expression);
            return undefined;
        };
        const direct = !!copyOf(scrutinee);
        // Generated nodes get empty ranges at token starts (`markGenerated`): the tag tests at their pattern, the field
        // reads after their arm. Diagnostics on them are empty and dropped as restatements of pattern errors.
        /** A reference to the scrutinee the checker binds, for the diagnostics; the scrutinee itself only when it is in the tree. */
        let checkedScrutinee: TS.Expression = scrutinee;
        /** The first reference of the arm being lowered. Arms lower last to first, so the last one kept is in the first arm's test, which no earlier test narrows. */
        let armCopy: TS.Expression | undefined;
        let unnarrowedCopy: TS.Expression | undefined;
        const temporary = () => {
            const copy = copyOf(scrutinee);
            if (copy) armCopy ??= copy;
            return copy ?? f.createIdentifier(temporaryName);
        };
        /** `$m._values[0]._values[1]` */
        const fieldOf = (reference: TS.Expression, index: number): TS.Expression =>
            f.createElementAccessExpression(f.createPropertyAccessExpression(reference, f.createIdentifier(dataProperties.values)), f.createNumericLiteral(index));
        const tagTest = (reference: TS.Expression, pattern: MatchPattern): TS.Expression =>
            f.createBinaryExpression(f.createPropertyAccessExpression(reference, f.createIdentifier(dataProperties.tag)), f.createToken(kinds.EqualsEqualsEqualsToken), f.createStringLiteral(pattern.variant));
        const and = (left: TS.Expression, right: TS.Expression): TS.Expression => {
            const both = f.createBinaryExpression(left, f.createToken(kinds.AmpersandAmpersandToken), right);
            return right.pos >= 0 ? range(both, right.pos, right.end) : both;
        };
        /** The tag tests of a pattern and its nested constructor patterns, reading the scrutinee anew each time. */
        const condition = (pattern: MatchPattern, read: () => TS.Expression): TS.Expression => {
            let test = tagTest(read(), pattern);
            pattern.elements.forEach((element, index) => {
                const nested = getNestedPattern(element);
                if (nested) test = and(test, condition(nested, () => fieldOf(read(), index)));
            });
            return test;
        };
        /** Each binding of a pattern with the expression that reads its field. */
        const bindings = (pattern: MatchPattern, read: () => TS.Expression, path: readonly number[] = []): { name: TS.Identifier; read: () => TS.Expression; path: readonly number[]; }[] =>
            pattern.elements.flatMap((element, index) => {
                const field = () => fieldOf(read(), index);
                switch (element.kind) {
                    // `_` ignores a field, so it may appear more than once in a pattern.
                    case "binding": return ts.idText(element.name) === "_" ? [] : [{ name: element.name, read: field, path: [...path, index] }];
                    case "described": return [{ name: element.name, read: field, path: [...path, index] }];
                    case "nested": return bindings(element.pattern, field, [...path, index]);
                }
            });
        /** `((a, b) => body)(field0, field1)`, or `body` when nothing is bound. */
        let armFields: { expression: TS.Expression; path: readonly number[]; }[] = [];
        const bind = (bound: readonly { name: TS.Identifier; read: () => TS.Expression; path: readonly number[]; }[], names: readonly TS.Identifier[], body: TS.Expression): TS.Expression => {
            if (!bound.length) return body;
            const parameters = names.map(name => name.pos >= 0 ? range(f.createParameterDeclaration(undefined, undefined, name), name.pos, name.end) : f.createParameterDeclaration(undefined, undefined, name));
            const positioned = names[0].pos >= 0;
            const parameterList = f.createNodeArray(parameters);
            if (positioned) range(parameterList, names[0].pos, names[names.length - 1].end);
            // The checker reads the line of `=>`, so it needs a real, if empty, position.
            const arrow = range(f.createArrowFunction(undefined, undefined, parameterList, undefined, createLoweredArrowToken(ts, f, body.pos), body),
                positioned ? names[0].pos : body.pos, body.end);
            const callee = range(f.createParenthesizedExpression(arrow), arrow.pos, arrow.end);
            // The field reads follow the body, empty, so the call's children stay in source order.
            const reads = range(f.createNodeArray(bound.map(binding => {
                const expression = markGenerated(ts, binding.read(), body.end);
                armFields.push({ expression, path: binding.path });
                return expression;
            })), body.end, body.end);
            return range(f.createCallExpression(callee, undefined, reads), arrow.pos, body.end);
        };

        let chain: TS.Expression = markGenerated(ts, f.createAsExpression(f.createVoidZero(), f.createKeywordTypeNode(kinds.NeverKeyword)), closeStart);
        matchEnds.add(chain);
        const arms: MatchArm[] = [];
        for (let index = parsedArms.length - 1; index >= 0; index--) {
            const arm = parsedArms[index];
            armFields = [];
            const wildcard = arm.patterns.length === 1 && arm.patterns[0].variant === "_" && !arm.patterns[0].elements.length;
            if (wildcard && !arm.guard) {
                chain = arm.result;
                arms.unshift({ patterns: arm.patterns, guarded: false, expression: arm.result, body: arm.result, fields: [] });
                continue;
            }
            const at = arm.patterns[0].start;
            armCopy = undefined;
            const tests = arm.patterns
                .filter(pattern => pattern.variant !== "_")
                .map(pattern => condition(pattern, temporary));
            unnarrowedCopy = armCopy ?? unnarrowedCopy;
            let test = markGenerated(ts, tests.length
                ? tests.reduce((left, right) => f.createBinaryExpression(left, f.createToken(kinds.BarBarToken), right))
                : f.createTrue(), at);
            const bound = arm.patterns.length === 1 ? bindings(arm.patterns[0], temporary) : [];
            let resultNames = bound.map(binding => binding.name);
            let guard: TS.Expression | undefined;
            // A field matched as `reify T` makes the arm's guard a test of its descriptor, and the guard written after the
            // pattern and the result are checked under the type the test proves, as in an arm of a type-pattern `match`.
            const described = arm.patterns.length === 1 ? describedElements(arm.patterns[0]) : [];
            const typePatterns = described.length ? getTypePatterns() : undefined;
            let result = arm.result;
            let armGuard = arm.guard;
            if (typePatterns) {
                const reference = (element: DescribedElement) => f.createIdentifier(ts.idText(element.name));
                let test: TS.Expression = arm.guard ?? f.createTrue();
                for (const element of [...described].reverse()) test = typePatterns.createMatch(f, reference(element), element.pattern, test, f.createFalse());
                armGuard = test;
                for (const element of [...described].reverse()) {
                    const never = f.createAsExpression(f.createVoidZero(), f.createKeywordTypeNode(kinds.NeverKeyword));
                    result = typePatterns.createMatch(f, reference(element), generatedAt(element.copy, arm.result.pos), result, never);
                }
            }
            if (armGuard) {
                guard = bind(bound, bound.map(binding => binding.name), armGuard);
                test = markGenerated(ts, and(test, guard), at);
                // The pattern's names belong to the guard; the result binds the same fields under fresh names.
                resultNames = bound.map(binding => range(f.createIdentifier(ts.idText(binding.name)), -1, -1));
            }
            const whenTrue = bind(bound, resultNames, result);
            arms.unshift({ patterns: arm.patterns, guarded: !!armGuard, expression: whenTrue, body: arm.result, guard, fields: armFields });
            chain = range(f.createConditionalExpression(test, range(f.createToken(kinds.QuestionToken), whenTrue.pos, whenTrue.pos), whenTrue,
                range(f.createToken(kinds.ColonToken), whenTrue.end, whenTrue.end), chain),
                arm.start, chain.end > whenTrue.end ? chain.end : whenTrue.end);
        }

        // Otherwise the scrutinee is the default of the dispatch's only parameter, evaluated once before any arm.
        const scrutineeParameter = range(f.createParameterDeclaration(undefined, undefined,
            range(f.createIdentifier(temporaryName), keywordStart, keywordStart + temporaryName.length), undefined, undefined, scrutinee), keywordStart, scrutinee.end);
        const parameters = direct ? range(f.createNodeArray<TS.ParameterDeclaration>([]), scrutinee.pos, scrutinee.pos) : range(f.createNodeArray([scrutineeParameter]), keywordStart, scrutinee.end);
        const arrow = range(f.createArrowFunction(undefined, undefined, parameters, undefined,
            createLoweredArrowToken(ts, f, scrutinee.end), chain), pos, end);
        const callee = range(f.createParenthesizedExpression(arrow), pos, end);
        const call = range(f.createCallExpression(callee, undefined, f.createNodeArray<TS.Expression>([])), pos, end);
        if (direct && unnarrowedCopy) checkedScrutinee = unnarrowedCopy;
        // Other syntax may replace the scrutinee inside the parameter; the parameter keeps its type either way.
        if (!direct) checkedScrutinee = scrutineeParameter.name as TS.Identifier;
        const typePatternRanges = parsedArms.flatMap(arm => arm.patterns.flatMap(describedElements)).map(element => ({ start: element.pattern.pos, end: element.pattern.end }));
        matches.set(call, {
            scrutinee: checkedScrutinee, input: scrutinee, arms, start: pos, end, typePatternRanges,
            patternRanges: parsedArms.map(arm => ({ start: arm.patterns[0].start, end: arm.patterns[arm.patterns.length - 1].end })),
        });
        count++;
        return markGenerated(ts, call, closeStart);
    }

    /**
     * A copy of an authored type as generated nodes, empty at `anchor`: its names keep their text, and a diagnostic on it,
     * which the authored type reports already, is empty inside the `match`, where the diagnostics drop it.
     */
    function generatedAt<T extends TS.Node>(copy: T, anchor: number): T {
        const reset = (node: TS.Node | TS.NodeArray<TS.Node>) => ts.setTextRange(node, { pos: 0, end: 0 });
        const visit = (node: TS.Node): void => {
            reset(node);
            ts.forEachChild(node, visit, nodes => {
                reset(nodes);
                nodes.forEach(visit);
            });
        };
        visit(copy);
        markGenerated(ts, copy, anchor);
        // The checker scans the token after a referenced name, so the name ends where the copy is.
        const names = (node: TS.Node): void => {
            if (ts.isTypeReferenceNode(node)) ts.setTextRange(node.typeName, { pos: -1, end: anchor });
            ts.forEachChild(node, names);
        };
        names(copy);
        return copy;
    }

    /** The `reify T` fields of a pattern and of the constructor patterns in it. */
    function describedElements(pattern: MatchPattern): DescribedElement[] {
        return pattern.elements.flatMap(element => element.kind === "described" ? [element] : element.kind === "nested" ? describedElements(element.pattern) : []);
    }

    return {
        extension: { position: "expression", startTokens: [kinds.Identifier], keywords: ["match"], shared: true, isStart, parse },
        matches,
        count: () => count,
        gadtVariants: new WeakMap(),
    };
}
