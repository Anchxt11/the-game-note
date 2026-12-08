import type { SimRegistry } from './registry';

const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const decodeHtml = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;| /g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&amp;/g, '&');

export const hasPlaceholders = (s: string | undefined | null) => Boolean(s && s.includes('{{'));

/** Replaces `{{ formula }}` in note HTML with highlighted live values (for display only). */
export const interpolateHtml = (html: string, registry: SimRegistry): string => {
  if (!hasPlaceholders(html)) return html;
  return html.replace(PLACEHOLDER, (_whole, inner: string) => {
    const src = decodeHtml(inner).trim();
    const res = registry.evaluate(src);
    if (res.ok) {
      return `<span class="gn-var-chip" title="${escapeHtml(src)}" contenteditable="false">${escapeHtml(registry.format(res.value))}</span>`;
    }
    return `<span class="gn-var-chip error" title="${escapeHtml(`${src}: ${res.error}`)}" contenteditable="false">${escapeHtml(res.code)}</span>`;
  });
};

/** Plain-text version, e.g. for line labels. */
export const interpolateText = (text: string, registry: SimRegistry): string => {
  if (!hasPlaceholders(text)) return text;
  return text.replace(PLACEHOLDER, (_whole, inner: string) => {
    const res = registry.evaluate(inner.trim());
    return res.ok ? registry.format(res.value) : res.code;
  });
};
