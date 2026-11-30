import { definePlugin, maskNonCode, TSPP_PLUGIN_API_VERSION } from "@tspp/plugin-sdk";
import { formatTSPPSyntax } from "@tspp/plugin-sdk/language-service";
import { isTypeScriptKeyword, scanTSPPCode } from "@tspp/plugin-sdk/language-service";
import type { TSPPSemanticToken, TSPPSemanticTokensRequest } from "@tspp/plugin-sdk/language-service";
import type * as TS from "typescript-upstream";

import { createKindChecker } from "./checker";
import { typePatternsAPIName } from "./api";
import { computedAliasDisplay } from "./computed-quick-info";
import { createDeclarationRestorers } from "./declarations";
import { createNormalFormAnalyzer, createTermDiagnostics, dependentAliasAt, partialInferencePreprocessor } from "./dependent";
import { combineTypeExtensions, createRuntimeEvidence } from "./evidence";
import { createReification } from "./reification";
import { builtinTermNames } from "./term-parser";
import { createTypeSyntaxModel, kindParameterOwner, universeQuickInfo } from "./kinds";
import { createSignatureDiagnostics, createSignatureLowering } from "./signatures";
import { createTypeSyntax } from "./syntax";
import { identifierPattern, identifierSource, nameEnd } from "./identifiers";

const pluginId = "type-computation";
const autoKeyword = new RegExp(String.raw`^auto${nameEnd}`, "u");

export const typeComputationPlugin = definePlugin({
    manifest: {
        id: pluginId,
        version: "0.0.0",
        apiVersion: TSPP_PLUGIN_API_VERSION,
        displayName: "Type Cube",
        capabilities: ["analysis-artifacts", "dependent-types", "runtime-type-reification"],
        provides: [typePatternsAPIName],
        syntax: {
            keywords: [
                { keyword: "let", position: "type" },
                { keyword: "match", position: "type" },
                { keyword: "<", position: "type" },
                { keyword: "(", position: "type" },
                { keyword: "{", position: "type" },
                { keyword: "auto", position: "type" },
                ...builtinTermNames.map(keyword => ({ keyword, position: "type" as const })),
                { keyword: "reify", position: "expression" },
                { keyword: "Reified", position: "postfix-type" },
                { keyword: "match", position: "expression", shared: true },
                { keyword: ":", position: "type-parameter-annotation" },
                { keyword: ":", position: "type-alias-annotation" },
                { keyword: "Type", position: "type" },
                { keyword: "<", position: "postfix-type" },
            ],
        },
    },
    facets: {
        compiler: {
            activate(context) {
                const ts = context.ts;
                const model = createTypeSyntaxModel(() => context.compiler.getSyntaxKeywords("declaration"));
                const [typeSyntax, ...otherSyntax] = createTypeSyntax(ts, model);
                const restorers = createDeclarationRestorers(ts, model, sourceFile => context.compiler.getAuthoredText(sourceFile));
                const reification = createReification(ts, model);
                const evidence = createRuntimeEvidence(ts, model, reification);
                context.provide(typePatternsAPIName, reification.typePatterns);
                const disposers = [
                    context.compiler.registerSyntaxExtension(reification.reify),
                    context.compiler.registerSyntaxExtension({ ...reification.reified, ...restorers }),
                    context.compiler.registerSyntaxExtension(reification.typeMatch),
                    context.compiler.registerProgramRebuilder(reification.selection),
                    context.compiler.registerSourcePreprocessor(partialInferencePreprocessor),
                    context.compiler.registerProgramAnalyzer(createNormalFormAnalyzer(ts, model)),
                    context.compiler.registerDiagnosticProvider(createTermDiagnostics(ts, model)),
                    context.compiler.registerSyntaxExtension({ ...typeSyntax, ...restorers, lowerSignature: createSignatureLowering(ts, model) }),
                    ...otherSyntax.map(extension => context.compiler.registerSyntaxExtension(extension)),
                    context.compiler.registerTypeExtension(combineTypeExtensions(evidence.typeExtension, createKindChecker(ts, model))),
                    context.compiler.registerDiagnosticProvider(evidence.diagnostics),
                    context.compiler.registerDiagnosticProvider(createSignatureDiagnostics(ts, model)),
                    context.compiler.registerDiagnosticProvider({
                        id: "let-bindings",
                        getSemanticDiagnostics: () => [],
                        // A `let` binding lowers to an `infer`, but unused-type-parameter fixes do not apply to its syntax.
                        filterDiagnostic: diagnostic => {
                            if (!diagnostic.file || diagnostic.start === undefined) return true;
                            if (isUnusedBinderDiagnostic(ts, diagnostic.file, diagnostic.start, diagnostic.code)) return false;
                            const binding = findLetBinding(ts, model, diagnostic.file, diagnostic.start);
                            return binding ? { ...diagnostic, ...binding, code: letBindingDiagnosticCode } : true;
                        },
                    }),
                ];
                return () => {
                    for (const dispose of disposers.reverse()) dispose();
                };
            },
        },
        languageService: {
            activate(context) {
                context.onDispose(context.languageService.registerFormattingProvider(formatTSPPSyntax));
                context.onDispose(context.languageService.registerSemanticTokensProvider(typeLevelSemanticTokens));
                return context.languageService.registerQuickInfoProvider(request => {
                    // `auto` is blanked before parsing, so it is no token of the tree.
                    if (autoKeyword.test(request.sourceText.slice(request.position, request.position + 5)) && request.sourceText[request.position - 1] !== ".") {
                        return { start: request.position, length: 4, display: "(TS++ keyword) auto", documentation: "Lets the checker infer this type argument." };
                    }
                    const alias = request.owned ? dependentAliasAt(request.sourceText, request.position) : undefined;
                    if (alias) {
                        return {
                            start: alias.nameStart,
                            length: alias.nameEnd - alias.nameStart,
                            display: alias.display,
                            documentation: "A type alias annotated with its kind or type, checked by the type theory's kernel.",
                        };
                    }
                    const token = request.token;
                    if (!token) return undefined;
                    // `reify T` is also a pattern of another plugin's syntax, as in `Pack(reify number, value)`.
                    const reifyPattern = token.text === "reify" && /[(,]\s*$/.test(request.sourceText.slice(0, token.start));
                    if ((request.owned || reifyPattern) && reificationDocumentation[token.text]) {
                        return {
                            start: token.start,
                            length: token.length,
                            // `Reified` is a type, like the types it stands next to; the others are keywords.
                            display: token.text === "Reified" ? "type Reified<T>" : `(TS++ dependent types) ${token.text}`,
                            documentation: reificationDocumentation[token.text],
                        };
                    }
                    const universe = universeQuickInfo(token);
                    if (universe) return universe;
                    const authored = authoredQuickInfo(token, request.upstream?.display, request.sourceText);
                    if (authored) return authored;
                    // A name only the kernel reads, such as a binder of a dependent type, has no TypeScript symbol to show.
                    const unbound = !request.upstream || request.upstream.display === "any";
                    if (unbound && kernelConstants.has(token.text)) return { start: token.start, length: token.length, display: `(type-level constant) ${token.text}` };
                    if (request.owned && token.text === "_") return { start: token.start, length: token.length, display: "(wildcard pattern) _" };
                    if (request.owned && unbound && !reificationDocumentation[token.text]
                        && identifierPattern.test(token.text) && !["let", "in", "match", "infer"].includes(token.text)) {
                        return { start: token.start, length: token.length, display: `(type-level name) ${token.text}` };
                    }
                    if (request.owned && ["let", "in", "match", "infer"].includes(token.text)) {
                        return {
                            start: token.start,
                            length: token.length,
                            display: `(TS++ keyword) ${token.text}`,
                            documentation: typeComputationKeywordDocumentation[token.text],
                        };
                    }

                    const lambda = typeLambdaAt(request.sourceText, token.start);
                    if (lambda?.name === token.text) return quickInfo(token, `type ${lambda.declaration}`);
                    if (lambda?.parameters.includes(token.text)) {
                        return quickInfo(token, `(type parameter) ${token.text} in ${lambda.constructor}`);
                    }

                    const local = scopedTypeBinding(request.sourceText, token.text);
                    if (local) return quickInfo(token, `type ${token.text} = ${local}`);
                    if (isInferBinding(request.sourceText, token.start, token.text)) {
                        return quickInfo(token, `(type parameter) ${token.text}`);
                    }

                    // `F: Type => Type` in a type parameter list is a kinded parameter, not a property.
                    const declaringOwner = typeParameterListOwnerAt(request.sourceText, token.start);
                    if (declaringOwner) return quickInfo(token, `(type parameter) ${token.text} in ${declaringOwner}`);

                    const propertyType = propertyTypeAt(request.sourceText, token.start, token.text);
                    if (propertyType && !usefulDisplay(request.upstream?.display)) return quickInfo(token, `(property) ${token.text}: ${propertyType}`);

                    const owner = enclosingTypeParameterOwner(request.sourceText, token.start, token.text);
                    if (owner && !usefulDisplay(request.upstream?.display)) {
                        return quickInfo(token, `(type parameter) ${token.text} in ${owner}`);
                    }
                    const kindOwner = kindParameterOwner(request.sourceText, token.start, token.text);
                    if (kindOwner) return quickInfo(token, `(type parameter) ${token.text} in ${kindOwner}`);
                    return undefined;
                });
            },
        },
        editor: {
            keywords: ["in", "infer"],
            artifactViews: [{
                commandId: "tspp.showMlttNormalForms",
                title: "TS++: Show MLTT Normal Forms",
                label: "MLTT normal forms",
                artifactKind: "type-computation/normal-form",
                emptyMessage: "This file has no MLTT normal forms.",
            }],
            grammars: ["./editor/type-computation.tmLanguage.json", "./editor/higher-kinded-types.tmLanguage.json", "./editor/dependent-types.tmLanguage.json"],
        },
    },
});

export default typeComputationPlugin;
export { inferDependentTypeUniverse, parseDependentType } from "./dependent";

const reificationDocumentation: Readonly<Record<string, string>> = {
    reify: "Creates a runtime descriptor for the following static type.",
    Reified: "The type of a runtime type descriptor produced by `reify <Type>`. Only the compiler makes one, so a `Reified<T>` is evidence of `T` at run time.",
};

const typeComputationKeywordDocumentation: Readonly<Record<string, string>> = {
    let: "Introduces a locally named intermediate type.",
    in: "Separates a local type binding from the type that consumes it.",
    match: "Selects the first matching type pattern. On a runtime type descriptor, `match` selects the first arm whose type pattern accepts the described type.",
    infer: "Binds a type captured by a type-match pattern.",
};

interface SourceToken {
    readonly start: number;
    readonly length: number;
}

function quickInfo(token: SourceToken, display: string) {
    return { start: token.start, length: token.length, display };
}

function usefulDisplay(display: string | undefined): boolean {
    return !!display && !/\bany\b|\?\s*$|\(Missing\)/.test(display);
}

function scopedTypeBinding(sourceText: string, name: string): string | undefined {
    const escaped = escapeRegExp(name);
    const expression = new RegExp(`\\blet\\s+${escaped}\\s*=\\s*([\\s\\S]*?)\\s+in\\b`, "g");
    let match: RegExpExecArray | null;
    let value: string | undefined;
    while ((match = expression.exec(sourceText))) value = normalizeSource(match[1]);
    return value;
}

function isInferBinding(sourceText: string, position: number, name: string): boolean {
    const prefix = sourceText.slice(Math.max(0, position - 16), position);
    return /\binfer\s*$/.test(prefix) && identifierPattern.test(name);
}

/** The alias whose type parameter list contains `position`, displayed with every parameter's kind. */
function typeParameterListOwnerAt(sourceText: string, position: number): string | undefined {
    const header = new RegExp(String.raw`\btype\s+(${identifierSource})\s*<`, "gu");
    let candidate: RegExpExecArray | null;
    let owner: string | undefined;
    while ((candidate = header.exec(sourceText)) && candidate.index < position) {
        const open = header.lastIndex - 1;
        let depth = 0;
        let close = -1;
        for (let index = open; index < sourceText.length && close < 0; index++) {
            const character = sourceText[index];
            if (character === ">" && sourceText[index - 1] === "=") continue;
            if ("<([".includes(character)) depth++;
            else if (">)]".includes(character) && --depth === 0) close = index;
        }
        const parameters = sourceText.slice(open + 1, close);
        // Plain TypeScript parameter lists keep the compiler's own hover.
        const kinded = splitTopLevelCommas(parameters).some(parameter => parameter.includes(":"));
        owner = kinded && open < position && position < close
            ? `type ${candidate[1]}<${normalizeKindParameters(parameters)}>`
            : owner;
    }
    return owner;
}

function propertyTypeAt(sourceText: string, position: number, name: string): string | undefined {
    const suffix = sourceText.slice(position + name.length);
    const match = /^\s*:\s*([^;,}\n]+)/.exec(suffix);
    return match?.[1].trim();
}

function enclosingTypeParameterOwner(sourceText: string, position: number, name: string): string | undefined {
    const prefix = sourceText.slice(0, position);
    const match = new RegExp(String.raw`\btype\s+(${identifierSource})\s*<([^;>{}]*)>[^;=]*=`, "gu");
    let candidate: RegExpExecArray | null;
    let owner: string | undefined;
    while ((candidate = match.exec(prefix))) {
        if (new RegExp(`(?:^|,)\\s*${escapeRegExp(name)}(?:\\s*:|\\s*(?:,|$))`).test(candidate[2])) {
            owner = `type ${candidate[1]}<${normalizeKindParameters(candidate[2])}>`;
        }
    }
    return owner;
}

function typeLambdaAt(sourceText: string, position: number): {
    readonly name: string;
    readonly parameters: readonly string[];
    readonly declaration: string;
    readonly constructor: string;
} | undefined {
    const expression = new RegExp(String.raw`\btype\s+(${identifierSource})\s*(?::(?:[^=;]|=>)*?)?=\s*(<([^>]*)>\s*=>>\s*[^;]+)\s*;`, "gu");
    // Comments may read like a declaration: "type lambda: ...". Only the text of the lambda is read back from the source.
    const code = maskNonCode(sourceText);
    let match: RegExpExecArray | null;
    while ((match = expression.exec(code))) {
        if (match.index <= position && position <= expression.lastIndex) {
            const parameters = match[3].split(",").map(parameter => parameter.trim().split(/\s*:/)[0]);
            const lambdaStart = match.index + match[0].indexOf(match[2]);
            return {
                name: match[1],
                parameters,
                declaration: `${match[1]} = ${normalizeSource(sourceText.slice(lambdaStart, lambdaStart + match[2].length))}`,
                constructor: `<${normalizeKindParameters(match[3])}> =>>`,
            };
        }
    }
    return undefined;
}

function normalizeKindParameters(parameters: string): string {
    return splitTopLevelCommas(parameters).map(parameter => {
        const normalized = parameter.trim();
        return normalized.includes(":") ? normalized : `${normalized}: Type0`;
    }).join(", ");
}

function splitTopLevelCommas(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (character === ">" && text[index - 1] === "=") continue;
        if ("<([{".includes(character)) depth++;
        else if (">)]}".includes(character)) depth--;
        else if (character === "," && depth === 0) { parts.push(text.slice(start, index)); start = index + 1; }
    }
    return [...parts, text.slice(start)];
}

function normalizeSource(source: string): string {
    return source.replace(/\s+/g, " ").trim();
}

const kernelConstants = new Set(["Bool", "True", "False", "BoolElim", "If", "Nat", "Zero", "Succ", "NatAdd", "NatElim", "Eq", "Refl", "J", "Sigma", "Pair", "First", "Second", "Lam", "Ann"]);

/**
 * Names the kernel reads have no TypeScript symbol, so nothing classifies them: all binders render alike here, and so do
 * all constants. A name the language service classifies as a type elsewhere in the file renders as one, as where a
 * dependent signature another plugin keeps only the parameters of names a type. Anything the language service did
 * classify keeps its token.
 */
function typeLevelSemanticTokens(request: TSPPSemanticTokensRequest): TSPPSemanticToken[] {
    const classified = new Set(request.tokens.map(token => token.start));
    const typeKinds = new Set(["class", "enum", "interface", "type"]);
    const declaredTypes = new Set(request.tokens.filter(token => typeKinds.has(token.type)).map(token => request.sourceText.slice(token.start, token.start + token.length)));
    const tokens: TSPPSemanticToken[] = [];
    let previous: string | undefined;
    for (const token of scanTSPPCode(request.sourceText)) {
        const afterInfer = previous === "infer";
        previous = token.kind === "name" ? token.text : undefined;
        if (token.kind !== "name" || classified.has(token.start)) continue;
        const end = token.start + token.text.length;
        if (request.sourceText[token.start - 1] === "." && request.sourceText[token.start - 2] !== ".") continue;
        if (kernelConstants.has(token.text) || token.text === "Reified") tokens.push({ start: token.start, length: token.text.length, type: "type" });
        else if (afterInfer || (token.text !== "_" && !/^Type\d*$/.test(token.text) && !isTypeScriptKeyword(token.text) && !["match", "reify", "auto"].includes(token.text) && request.isOwned(token.start, end))) {
            tokens.push({ start: token.start, length: token.text.length, type: !afterInfer && declaredTypes.has(token.text) ? "type" : "typeParameter" });
        }
    }
    return tokens;
}

/** Type-level syntax shown as it was written, without generated names or a truncated computed body. */
function authoredQuickInfo(token: { readonly start: number; readonly length: number; readonly text: string; }, display: string | undefined, sourceText: string) {
    const shown = (text: string) => ({ start: token.start, length: token.length, display: text });
    if (display?.startsWith(`type ${token.text}`)) {
        const declaration = computedAliasDisplay(token.text, sourceText);
        if (declaration) return shown(declaration);
    }
    if (!display) return undefined;
    const generated = /\b_?_tspp_/.test(display);
    const authored = generated ? display.replace(/\n\s*(?:readonly )?__tspp\w*[^\n]*/g, "").replace(/ in <[\s\S]*$/, "") : display;
    const written = writtenBinders(authored);
    return generated || written !== authored ? shown(written) : undefined;
}

/**
 * A parameter `(A: Type)` lowers to a type parameter `A` and a parameter that takes its descriptor. Where `A` is still
 * the parameter, as in a declaration's hover, it is written as its author did, `A: Type`, without the type parameter;
 * a use, where `A` is known, keeps `A: Reified<number>`.
 */
function writtenBinders(display: string): string {
    const binders = new Set<string>();
    const descriptor = new RegExp(String.raw`(?<![\p{ID_Continue}$.])(${identifierSource}): (?:Reified<\1>|\{\s*kind: "type";\s*text: string;\s*\})`, "gu");
    const written = display.replace(descriptor, (_, binder: string) => {
        binders.add(binder);
        return `${binder}: Type`;
    });
    if (!binders.size) return display;
    // The parameter itself, which the language service may describe as a variable.
    const parameter = new RegExp(String.raw`^var (${identifierSource}): Type$`, "u").exec(written);
    if (parameter) return `(parameter) ${parameter[1]}: Type`;
    return withoutTypeParameters(written, binders);
}

/** Leaves the type parameters named `names` out of each type parameter list that a parameter list follows. */
function withoutTypeParameters(text: string, names: ReadonlySet<string>): string {
    let result = "";
    let index = 0;
    while (index < text.length) {
        const open = text.indexOf("<", index);
        if (open < 0) break;
        const close = closingAngle(text, open);
        if (close < 0 || text[close + 1] !== "(") {
            result += text.slice(index, open + 1);
            index = open + 1;
            continue;
        }
        const kept = splitTopLevelCommas(text.slice(open + 1, close)).filter(part => !names.has(part.trim().split(/[\s=]/u)[0]));
        result += text.slice(index, open) + (kept.length ? `<${kept.map(part => part.trim()).join(", ")}>` : "");
        index = close + 1;
    }
    return result + text.slice(index);
}

function closingAngle(text: string, open: number): number {
    let depth = 0;
    for (let index = open; index < text.length; index++) {
        const character = text[index];
        if (character === "<") depth++;
        else if (character === ">" && text[index - 1] !== "=") {
            depth--;
            if (depth === 0) return index;
        }
    }
    return -1;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The code of plugin diagnostics without a code of their own. */
const letBindingDiagnosticCode = 18086;

const unusedCodes = new Set([6133, 6205]);

/**
 * Whether an unused-type-parameter diagnostic is about the binders of a dependent function type. They lower to a type
 * parameter list with no text of its own, which the checker reports just before or at the term; a binder the rest of
 * the type does not mention is ordinary there, and the fix would delete text that is not the list.
 */
function isUnusedBinderDiagnostic(ts: typeof TS, sourceFile: TS.SourceFile, position: number, code: number) {
    if (!unusedCodes.has(code)) return false;
    let found = false;
    const visit = (node: TS.Node): void => {
        if (found || node.pos > position + 1 || node.end < position) return;
        const list = ts.isFunctionTypeNode(node) ? node.typeParameters : undefined;
        found = !!list && list.pos === list.end && (position === list.pos - 1 || position === list.pos)
            && list.every(parameter => parameter.name.pos < 0);
        if (!found) ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
}

function findLetBinding(ts: typeof TS, model: ReturnType<typeof createTypeSyntaxModel>, sourceFile: TS.SourceFile, position: number) {
    const visit = (node: TS.Node): { readonly start: number; readonly length: number; } | undefined => {
        if (node.pos > position || node.end < position) return;
        const binding = model.letBindings.get(node);
        return binding?.start === position ? binding : ts.forEachChild(node, visit);
    };
    return visit(sourceFile);
}
