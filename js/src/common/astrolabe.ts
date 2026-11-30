/**
 * Astrolabe (ernestdefoe/astrolabe) writes numbers in the forum's chosen digits. It's optional, so
 * it is looked up when a number is shown rather than imported: without it (or with Western digits)
 * the text comes back exactly as given.
 */
interface AstrolabeApi {
  number(value: number | string): string;
}

/** The digits of `text` in the page's digits ("3:05" → "۳:۰۵"); separators and everything else untouched. */
export function digits(text: string): string {
  // Flarum's registry holds the module's default export itself (an object here); `false` without Astrolabe.
  const module = flarum.reg.checkModule('ernestdefoe-astrolabe', 'common/api') as (AstrolabeApi & { default?: AstrolabeApi }) | false;
  const api = module && (module.default || module);

  return api && typeof api.number === 'function' ? api.number(text) : text;
}
