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
    // Only the transform below can produce an about: URL.
    a: ['http', 'https', 'mailto', 'about'],
  },
  transformTags: {
    a(tagName, attribs) {
      // Relative URLs in srcdoc resolve against the registry page. Only fragments
      // belong to the report. Rewrite before sanitize-html escapes the attribute.
      const href = attribs.href?.trim() ?? '';
      if (href.startsWith('#')) {
        attribs.href = `about:srcdoc${href}`;
        delete attribs.target;
      } else if (/^https?:\/\//i.test(href)) {
        // Open external links in a new tab: framing is usually refused, and the
        // iframe sandbox only allows popups, not top-level navigation.
        attribs.href = href;
        attribs.target = '_blank';
        attribs.rel = 'noopener noreferrer';
      } else if (/^mailto:/i.test(href)) {
        attribs.href = href;
      } else {
        delete attribs.href;
        delete attribs.target;
        delete attribs.rel;
      }
      return { tagName, attribs };
    },
  },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'iframe', 'object', 'embed', 'textarea', 'option', 'noscript'],
  allowVulnerableTags: true, // Allow report <style> blocks inside the sandboxed iframe
};

export function sanitizeZapReportHtml(html: string): string {
  if (!html) {
    return '';
  }

  return sanitizeHtml(html, ZAP_REPORT_SANITIZE_OPTIONS);
}
