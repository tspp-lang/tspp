import { conf, language as typescript } from "monaco-editor/languages/definitions/typescript/typescript.js";
import pluginKeywords from "virtual:tspp-editor-keywords";
import * as monaco from "./monaco";

export const languageId = "tspp";

/** Monaco's TypeScript grammar plus lexical metadata owned by the feature capsules. */
export function registerTsppLanguage() {
  monaco.languages.register({ id: languageId, extensions: [".tspp"], aliases: ["TS++"] });
  monaco.languages.setLanguageConfiguration(languageId, conf);
  monaco.languages.setMonarchTokensProvider(languageId, {
    ...typescript,
    tokenPostfix: ".tspp",
    keywords: [...new Set([...typescript.keywords, ...pluginKeywords])],
    // Identifiers may be written in any script, such as `依赖对`; Monaco's grammar alone reads only ASCII names.
    unicode: true,
    tokenizer: {
      ...typescript.tokenizer,
      common: [
        [/\b(?:Prop|Type\d*)\b/, "type"],
        [/#?[a-z_$][\p{ID_Continue}$\u200C\u200D]*/u, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
        [/[A-Z][\p{ID_Continue}$\u200C\u200D]*/u, "type.identifier"],
        [/#?\p{ID_Start}[\p{ID_Continue}$\u200C\u200D]*/u, "identifier"],
        ...typescript.tokenizer.common,
      ],
    },
  } as monaco.languages.IMonarchLanguage);
}
