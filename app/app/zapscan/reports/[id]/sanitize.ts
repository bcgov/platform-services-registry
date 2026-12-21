import sanitizeHtml from 'sanitize-html';

const ZAP_REPORT_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'html',
    'head',
    'body',
    'title',
    'style',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'div',
    'span',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'caption',
    'colgroup',
    'col',
    'tr',
    'th',
    'td',
    'ul',
    'ol',
    'li',
    'dl',
    'dt',
    'dd',
    'a',
    'br',
    'hr',
    'pre',
    'code',
    'b',
    'strong',
    'i',
    'em',
    'small',
    'sub',
    'sup',
    'blockquote',
    'section',
    'header',
    'footer',
    'main',
    'article',
    'nav',
    'aside',
    'details',
    'summary',
  ],
  allowedAttributes: {
    '*': ['id', 'class', 'style', 'title'],
    a: ['href', 'name', 'target', 'rel'],
    col: ['span', 'width'],
    colgroup: ['span', 'width'],
    table: ['border', 'cellpadding', 'cellspacing', 'summary', 'width'],
    td: ['colspan', 'rowspan', 'align', 'valign', 'width'],
    th: ['colspan', 'rowspan', 'scope', 'align', 'valign', 'width'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: {
    a: ['http', 'https', 'mailto'],
  },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'iframe', 'object', 'embed', 'textarea', 'option', 'noscript'],
  allowVulnerableTags: true, // Allow report <style> blocks inside the sandboxed iframe
};

function rewriteReportLocalFragmentLinks(sanitizedHtml: string): string {
  // Runs strictly after sanitizeHtml has escaped text nodes and stripped disallowed schemes
  // (including arbitrary `about:` URLs), rewriting only report-local `#fragment` anchors so
  // clicking summary links inside `<iframe sandbox="" srcDoc>` stays within `about:srcdoc`.
  return sanitizedHtml.replace(/<a\b[^>]*>/gi, (anchorTag) =>
    anchorTag.replace(/(\shref=")#([^"]*")/i, '$1about:srcdoc#$2'),
  );
}

export function sanitizeZapReportHtml(html: string): string {
  if (!html) {
    return '';
  }

  return rewriteReportLocalFragmentLinks(sanitizeHtml(html, ZAP_REPORT_SANITIZE_OPTIONS));
}
