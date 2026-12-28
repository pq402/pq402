import bash from 'shiki/langs/bash.mjs';
import html from 'shiki/langs/html.mjs';
import http from 'shiki/langs/http.mjs';
import json from 'shiki/langs/json.mjs';
import rust from 'shiki/langs/rust.mjs';
import tsx from 'shiki/langs/tsx.mjs';
import { createHighlighterCoreSync, type ThemeRegistrationRaw } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

export type Lang = 'tsx' | 'ts' | 'json' | 'bash' | 'html' | 'http' | 'rust' | 'text';

const color = (scope: string[], foreground: string) => ({ scope, settings: { foreground } });
/** The site's palette on its dark ground. Every color is over 4.5:1 there. */
const theme: ThemeRegistrationRaw = {
  name: 'pq402', type: 'dark', fg: '#fef6f0', bg: '#1b181e',
  settings: [
    { settings: { foreground: '#fef6f0', background: '#1b181e' } },
    color(['comment', 'punctuation.definition.comment'], '#9a9199'),
    color(['string', 'string.quoted', 'punctuation.definition.string', 'constant.other.symbol'], '#ffb2e7'),
    color(['keyword', 'storage', 'keyword.operator.new', 'entity.name.tag', 'punctuation.definition.template-expression'], '#ff8a68'),
    color(['constant', 'constant.numeric', 'constant.language', 'support.constant'], '#ffdb4d'),
    color(['entity.name.function', 'support.function', 'meta.function-call entity.name.function'], '#e8ff47'),
    color(['entity.name.type', 'support.type', 'support.class', 'entity.other.attribute-name', 'support.type.property-name.json', 'meta.object-literal.key'], '#ffdef2'),
    color(['keyword.operator', 'punctuation', 'meta.brace', 'keyword.operator.type.annotation'], '#c9bfc6'),
  ],
};
const highlighter = createHighlighterCoreSync({ themes: [theme], langs: [tsx, json, bash, html, http, rust], engine: createJavaScriptRegexEngine() });

/** Lines of colored parts. Runs while pages are built, so no highlighter reaches the browser. */
export function highlight(code: string, lang: Lang) {
  if (lang === 'text') return code.split('\n').map((content) => [{ content, color: undefined as string | undefined }]);
  return highlighter.codeToTokens(code, { lang: lang === 'ts' ? 'tsx' : lang, theme: 'pq402' }).tokens.map((line) => line.map(({ content, color: c }) => ({ content, color: c?.toLowerCase() === '#fef6f0' ? undefined : c })));
}
export const langOf = (file: string): Lang => (/\.tsx?$/.test(file) ? 'tsx' : /\.json$/.test(file) ? 'json' : /\.html$/.test(file) ? 'html' : /\.rs$/.test(file) ? 'rust' : 'text');
