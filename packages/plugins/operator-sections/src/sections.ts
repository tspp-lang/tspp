import { createGeneratedName, createLoweredArrowToken, isLoweredFunction, maskNonCode, replaceChild } from "@tspp/plugin-sdk";
import type { TSPPDiagnosticProvider, TSPPSyntaxCursor, TSPPSyntaxExtension, TSPPTypeScript } from "@tspp/plugin-sdk/compiler";
import type * as TS from "typescript-upstream";

const placeholder = "_";
const placeholderInScopeCode = 18087;
const placeholderInScopeMessage = "'_' here is the placeholder of an operator section, but a variable named '_' is in scope. Rename the variable, or write the function out.";
// Imports and top-level declarations of `_`: `import _ from`, `import * as _`, `import { a as _ }`, `const _`, `function _`.
const importsPlaceholder = /(?<![\p{ID_Continue}$\u200C\u200D])import\s+(?:type\s+)?(?:_(?![\p{ID_Continue}$\u200C\u200D])|\*\s*as\s+_(?![\p{ID_Continue}$\u200C\u200D])|(?:[\p{ID_Continue}$\u200C\u200D]+\s*,\s*)?\{[^}]*(?<![\p{ID_Continue}$\u200C\u200D])_\s*[,}])/u;
const declaresPlaceholder = /(?<![\p{ID_Continue}$\u200C\u200D])(?:const|let|var|function|class)\s+_(?![\p{ID_Continue}$\u200C\u200D])/gu;

/** Whether a file imports `_` or declares it at its top level; there it is that value everywhere, as the author meant. */
function bindsPlaceholder(sourceText: string): boolean {
    const code = maskNonCode(sourceText);
    if (importsPlaceholder.test(code)) return true;
    for (const match of code.matchAll(declaresPlaceholder)) {
        let depth = 0;
        for (let index = 0; index < match.index; index++) {
            if (code[index] === "{") depth++;
            else if (code[index] === "}") depth--;
        }
        if (depth === 0) return true;
    }
    return false;
}

interface Hole {
    readonly identifier: TS.Identifier;
    /**
     * The node whose property or list holds the placeholder, so that the reference to its parameter can take its
     * place; undefined when the placeholder is the whole expression.
     */
    readonly parent: TS.Node | undefined;
}

/**
 * Desugars `(_ + 1)` and `f(_ * 2)` while parsing: a parenthesized expression or a call argument with placeholders
 * becomes an arrow function with one parameter per placeholder, left to right. The parameters and the references
 * that replace the placeholders keep the placeholders' source positions, so that hover and diagnostics point at the
 * `_` the author wrote, and they are generated names, so that JavaScript output gives each one its own name.
 *
 * Parsing comes before binding, so only a file's own imports and top-level declarations can turn `_` back into a value.
 * A `_` from anywhere else, such as a parameter or a global, is found once names resolve, and reported rather than
 * silently taken for a placeholder.
 */
export function createOperatorSectionSyntax(ts: TSPPTypeScript): { extensions: readonly TSPPSyntaxExtension[]; diagnostics: TSPPDiagnosticProvider; } {
    const kinds = ts.SyntaxKind;
    // Functions, classes, and bindings introduce their own scope or name, so a `_` inside them is not a hole here.
    const opaqueKinds = new Set<TS.SyntaxKind>([
        kinds.ArrowFunction,
        kinds.FunctionExpression,
        kinds.FunctionDeclaration,
        kinds.ClassExpression,
        kinds.ClassDeclaration,
        kinds.MethodDeclaration,
        kinds.GetAccessor,
        kinds.SetAccessor,
        kinds.PropertyAssignment,
        kinds.ShorthandPropertyAssignment,
        kinds.Parameter,
        kinds.BindingElement,
        // A nested parenthesized expression or call argument is a section of its own when it has holes.
        kinds.ParenthesizedExpression,
    ]);
    // While a section looks ahead for its holes, nested parentheses and arguments are parsed as written: their holes are
    // their own either way, and deciding them again for every enclosing section would take exponential time.
    let probing = false;
    /** What each placeholder became, where a `_` in scope would have been read. */
    const placeholderReferences = new WeakSet<TS.Node>();
    let sectionCount = 0;
    let placeholderFile: { sourceText: string; readonly binds: boolean; } | undefined;

    function isPlaceholderBound(cursor: TSPPSyntaxCursor): boolean {
        const sourceText = cursor.getSourceText();
        if (placeholderFile?.sourceText !== sourceText) placeholderFile = { sourceText, binds: bindsPlaceholder(sourceText) };
        // Keep this very string: comparing an equal copy, as of a file parsed again, reads all of it on every call.
        placeholderFile.sourceText = sourceText;
        return placeholderFile.binds;
    }

    function collectHoles(node: TS.Node, parent: TS.Node | undefined, holes: Hole[]): void {
        // `idText`, not `.text`: identifiers from the bare compiler (`tsc`) have no `text` accessor.
        if (ts.isIdentifier(node) && ts.idText(node) === placeholder) {
            holes.push({ identifier: node, parent });
            return;
        }
        if (ts.isParenthesizedExpression(node) && isLoweredFunction(ts, node.expression)) return collectHoles(node.expression, node, holes);
        if (isLoweredFunction(ts, node)) {
            for (const parameter of node.parameters) {
                if (parameter.initializer) collectHoles(parameter.initializer, parameter, holes);
            }
            return collectHoles(node.body, node, holes);
        }
        // Reached only through a lowered function: `let x = _ in x` declares `x`, and `_` is the value it starts with.
        if (ts.isVariableDeclaration(node)) {
            if (node.initializer) collectHoles(node.initializer, node, holes);
            return;
        }
        if (opaqueKinds.has(node.kind)) return;
        // Only the object of `_.name` can be a hole; the property name is not a reference.
        if (ts.isPropertyAccessExpression(node)) return collectHoles(node.expression, node, holes);
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            collectHoles(node.expression, node, holes);
            node.typeArguments?.forEach(argument => collectHoles(argument, node, holes));
            // An authored argument is a section of its own; a function lowered into the call was written around it.
            node.arguments?.forEach(argument => {
                if (isLoweredFunction(ts, argument)) collectHoles(argument, node, holes);
            });
            return;
        }
        ts.forEachChild(node, child => collectHoles(child, node, holes));
    }

    function holesOf(expression: TS.Expression): Hole[] {
        const holes: Hole[] = [];
        collectHoles(expression, /*parent*/ undefined, holes);
        return holes;
    }

    /**
     * Whether a placeholder may appear before the parenthesized expression or argument at the cursor ends, by its
     * tokens; a regular expression or template literal may hide the end, so it counts as a maybe.
     */
    function mayContainPlaceholder(cursor: TSPPSyntaxCursor, parenthesized: boolean): boolean {
        return cursor.lookAhead(() => {
            let depth = 0;
            for (let token = cursor.token(); token !== kinds.EndOfFileToken; token = cursor.nextToken()) {
                switch (token) {
                    case kinds.Identifier:
                        if (cursor.tokenText() === placeholder) return true;
                        break;
                    case kinds.SlashToken:
                    case kinds.SlashEqualsToken:
                    case kinds.TemplateHead:
                        return true;
                    case kinds.OpenParenToken:
                    case kinds.OpenBracketToken:
                    case kinds.OpenBraceToken:
                        depth++;
                        break;
                    case kinds.CloseParenToken:
                    case kinds.CloseBracketToken:
                    case kinds.CloseBraceToken:
                        if (--depth <= 0 && (parenthesized || depth < 0)) return false;
                        break;
                    case kinds.CommaToken:
                        if (!parenthesized && depth === 0) return false;
                        break;
                }
            }
            return false;
        });
    }

    function probe(cursor: TSPPSyntaxCursor, parse: () => TS.Expression | undefined): boolean {
        probing = true;
        try {
            return cursor.lookAhead(() => {
                const expression = parse();
                return !!expression && holesOf(expression).length > 0;
            });
        }
        finally {
            probing = false;
        }
    }

    function parseParenthesizedContents(cursor: TSPPSyntaxCursor): TS.Expression {
        cursor.parseExpected(kinds.OpenParenToken);
        const expression = cursor.parseExpression();
        cursor.parseExpected(kinds.CloseParenToken);
        return expression;
    }

    function createSection(cursor: TSPPSyntaxCursor, expression: TS.Expression, holes: readonly Hole[], pos: number, end: number): TS.Expression {
        const factory = cursor.factory;
        sectionCount++;
        let body = expression;
        const parameters = holes.map(({ identifier, parent }, index) => {
            const name = () => ts.setTextRange(createGeneratedName(ts, identifier, "__p", String(index)), identifier);
            const reference = name();
            placeholderReferences.add(reference);
            if (parent) replaceChild(parent, identifier, reference);
            else body = reference;
            return ts.setTextRange(
                factory.createParameterDeclaration(/*modifiers*/ undefined, /*dotDotDotToken*/ undefined, name()),
                identifier,
            );
        });
        const arrow = ts.setTextRange(
            factory.createArrowFunction(
                /*modifiers*/ undefined,
                /*typeParameters*/ undefined,
                ts.setTextRange(factory.createNodeArray(parameters), { pos, end: pos }),
                /*type*/ undefined,
                createLoweredArrowToken(ts, factory, pos),
                body,
            ),
            { pos, end },
        );
        return ts.setTextRange(factory.createParenthesizedExpression(arrow), { pos, end });
    }

    const parenthesized: TSPPSyntaxExtension = {
        position: "primary-expression",
        startTokens: [kinds.OpenParenToken],
        keywords: ["_"],
        isStart: cursor => !probing && !isPlaceholderBound(cursor) && mayContainPlaceholder(cursor, /*parenthesized*/ true) && probe(cursor, () => parseParenthesizedContents(cursor)),
        parse: cursor => {
            const pos = cursor.getNodePos();
            const expression = parseParenthesizedContents(cursor);
            const end = cursor.getNodePos();
            const holes = holesOf(expression);
            return holes.length ? createSection(cursor, expression, holes, pos, end) : cursor.finishNode(cursor.factory.createParenthesizedExpression(expression), pos);
        },
    };

    const argument: TSPPSyntaxExtension = {
        position: "argument",
        keywords: ["_"],
        startTokens: Object.values(kinds).filter((kind): kind is TS.SyntaxKind => typeof kind === "number" && kind !== kinds.DotDotDotToken && kind !== kinds.CommaToken),
        isStart: cursor => !probing && !isPlaceholderBound(cursor) && mayContainPlaceholder(cursor, /*parenthesized*/ false) && probe(cursor, () => cursor.parseAssignmentExpression()),
        parse: cursor => {
            const pos = cursor.getNodePos();
            const expression = cursor.parseAssignmentExpression();
            const holes = holesOf(expression);
            return holes.length ? createSection(cursor, expression, holes, pos, cursor.getNodePos()) : expression;
        },
    };

    const diagnostics: TSPPDiagnosticProvider = {
        id: "placeholder-in-scope",
        getSemanticDiagnostics: (sourceFile, checker) => {
            if (!sectionCount) return [];
            const found: TS.Diagnostic[] = [];
            const visit = (node: TS.Node): void => {
                if (placeholderReferences.has(node) && checker.resolveName(placeholder, node, ts.SymbolFlags.Value, /*excludeGlobals*/ false)) {
                    found.push({ category: ts.DiagnosticCategory.Error, code: placeholderInScopeCode, file: sourceFile, start: node.pos, length: node.end - node.pos, messageText: placeholderInScopeMessage });
                }
                ts.forEachChild(node, visit);
            };
            visit(sourceFile);
            return found;
        },
    };

    return { extensions: [parenthesized, argument], diagnostics };
}
