import { getServerSession } from 'next-auth/next';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { models } from '@/services/db';
import Page from './page';
import { sanitizeZapReportHtml } from './sanitize';

function expectContainsAll(output: string, expected: string[]) {
  for (const snippet of expected) {
    expect(output).toContain(snippet);
  }
}

function expectContainsNone(output: string, forbidden: string[]) {
  for (const snippet of forbidden) {
    expect(output).not.toContain(snippet);
  }
}

describe('sanitizeZapReportHtml', () => {
  it('returns an empty string for empty input', () => {
    expect(sanitizeZapReportHtml('')).toBe('');
  });

  it('strips script tags and inline script contents', () => {
    const output = sanitizeZapReportHtml('<h1>Report</h1><script>window.__ran = true;</script><p>Summary</p>');

    expectContainsAll(output, ['<h1>Report</h1>', '<p>Summary</p>']);
    expectContainsNone(output, ['<script', 'window.__ran']);
  });

  it('strips img with event handlers and strips on* attributes from allowed tags', () => {
    const input =
      '<div onclick="doBad()" onmouseover="doBad2()">' +
      '<img src="x" onerror="doBad3()" />' +
      '<p onload="doBad4()">Safe text</p>' +
      '</div>';
    const output = sanitizeZapReportHtml(input);

    expect(output).toContain('<div><p>Safe text</p></div>');
    expectContainsNone(output, ['<img', 'onerror', 'onclick', 'onmouseover', 'onload']);
  });

  it('strips disallowed embedded, form, and document metadata tags', () => {
    const input = [
      '<head><title>ZAP Report</title><base href="https://example.invalid/" /><meta http-equiv="refresh" content="0;url=https://example.invalid" /><link rel="stylesheet" href="https://example.invalid/a.css" /></head>',
      '<body>',
      '<iframe src="https://example.invalid/frame">frame content</iframe>',
      '<object data="https://example.invalid/obj">object content</object>',
      '<embed src="https://example.invalid/embed" />',
      '<form action="https://example.invalid/submit"><input type="text" name="token" /><p>Details</p></form>',
      '</body>',
    ].join('');

    const output = sanitizeZapReportHtml(input);

    expectContainsAll(output, ['<title>ZAP Report</title>', '<p>Details</p>']);
    expectContainsNone(output, [
      '<iframe',
      'frame content',
      '<object',
      'object content',
      '<embed',
      '<form',
      '<input',
      '<meta',
      '<base',
      '<link',
    ]);
  });

  it('restricts anchor href schemes and rewrites report-local fragments to about:srcdoc', () => {
    const input = [
      '<a href="javascript:void(0)">JS Link</a>',
      '<a href="JAVASCRIPT:void(0)">Upper JS Link</a>',
      '<a href="data:text/html,hello">Data Link</a>',
      '<a href="about:blank">About Blank</a>',
      '<a href="about:srcdoc">Raw Srcdoc</a>',
      '<a href="//example.invalid/proto-rel">Protocol Relative</a>',
      '<a href="https://owasp.org/www-project-zap/#overview">HTTPS Link</a>',
      '<a href="http://example.com/info">HTTP Link</a>',
      '<a href="mailto:security@example.com">Mail Link</a>',
      '<a href="#alert-1">Anchor Link</a>',
      '<pre>&lt;a href="#escaped-text"&gt;Literal&lt;/a&gt;</pre>',
    ].join('');

    const output = sanitizeZapReportHtml(input);

    expectContainsNone(output, [
      'javascript:',
      'JAVASCRIPT:',
      'data:text/html',
      'about:blank',
      'href="about:srcdoc"',
      '//example.invalid',
      'href="#alert-1"',
    ]);
    expectContainsAll(output, [
      'href="https://owasp.org/www-project-zap/#overview"',
      'href="http://example.com/info"',
      'href="mailto:security@example.com"',
      'href="about:srcdoc#alert-1"',
      '&lt;a href="#escaped-text"&gt;',
    ]);
  });

  it('rewrites only parsed fragment links and safely escapes the decoded attribute', () => {
    const style = '<style>/* <a href="#literal"> */</style>';
    const output = sanitizeZapReportHtml(
      style + '<a target="_blank" href=" &#35;risk&amp;&quot;&gt;&lt; ">Risk</a><a name="risk"></a>',
    );

    expect(output).toBe(style + '<a href="about:srcdoc#risk&amp;&quot;&gt;&lt;">Risk</a><a name="risk"></a>');
  });

  it('opens external links in a new tab and keeps fragment links in place', () => {
    const output = sanitizeZapReportHtml(
      [
        '<a href="https://cwe.mitre.org/data/definitions/693.html">CWE</a>',
        '<a href="HTTP://example.com/info" target="_self" rel="opener">HTTP</a>',
        '<a href="#alert-1" target="_blank">Anchor</a>',
        '<a href="javascript:alert(1)" target="_blank">JS</a>',
        '<a href="data:text/html,hi">Data</a>',
      ].join(''),
    );

    expect(output).toBe(
      [
        '<a href="https://cwe.mitre.org/data/definitions/693.html" target="_blank" rel="noopener noreferrer">CWE</a>',
        '<a href="HTTP://example.com/info" target="_blank" rel="noopener noreferrer">HTTP</a>',
        '<a href="about:srcdoc#alert-1">Anchor</a>',
        '<a>JS</a>',
        '<a>Data</a>',
      ].join(''),
    );
  });

  it.each(['/relative', '../other', '?query', 'https:relative', 'aBout&#58;srcdoc#raw', 'java&#9;script:bad()'])(
    'removes relative or untrusted href %s',
    (href) => {
      expect(sanitizeZapReportHtml(`<a href="${href}">Link</a>`)).toBe('<a>Link</a>');
    },
  );

  it('preserves standard ZAP report structure, styling, headings, tables, and lists', () => {
    const input = `
      <html>
        <head>
          <title>ZAP Scanning Report</title>
          <style>table { border-collapse: collapse; }</style>
        </head>
        <body>
          <header><h1>ZAP Scanning Report</h1></header>
          <main>
            <section>
              <h2>Summary of Alerts</h2>
              <table>
                <thead><tr><th scope="col">Risk Level</th><th scope="col">Count</th></tr></thead>
                <tbody><tr><td><strong>Medium</strong></td><td><code>2</code></td></tr></tbody>
              </table>
              <ul><li>Item 1</li><li><em>Item 2</em></li></ul>
              <pre>GET /health HTTP/1.1</pre>
            </section>
          </main>
        </body>
      </html>
    `;

    const output = sanitizeZapReportHtml(input);

    expectContainsAll(output, [
      '<style>table { border-collapse: collapse; }</style>',
      '<h1>ZAP Scanning Report</h1>',
      '<h2>Summary of Alerts</h2>',
      '<th scope="col">Risk Level</th>',
      '<td><strong>Medium</strong></td>',
      '<code>2</code>',
      '<ul><li>Item 1</li><li><em>Item 2</em></li></ul>',
      '<pre>GET /health HTTP/1.1</pre>',
    ]);
  });
});

const SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

function expectSandboxIsolated(sandbox: string | undefined) {
  const tokens = (sandbox ?? '').split(/\s+/);
  expect(tokens).toEqual(expect.arrayContaining(['allow-popups', 'allow-popups-to-escape-sandbox']));
  for (const token of ['allow-scripts', 'allow-same-origin', 'allow-top-navigation', 'allow-forms']) {
    expect(tokens).not.toContain(token);
  }
}

describe('ZAP scan report Page', () => {
  const mockedGetServerSession = getServerSession as jest.Mock;
  let zapResultGetSpy: jest.SpyInstance;

  beforeEach(() => {
    mockedGetServerSession.mockReset();
    zapResultGetSpy = jest.spyOn(models.privateCloudProductZapResult, 'get');
  });

  afterEach(() => {
    zapResultGetSpy.mockRestore();
  });

  it('returns null when there is no active session', async () => {
    mockedGetServerSession.mockResolvedValue(null);

    const element = await Page({ params: Promise.resolve({ id: 'report-1' }) });

    expect(element).toBeNull();
    expect(zapResultGetSpy).not.toHaveBeenCalled();
  });

  it('renders a sandboxed iframe with sanitized srcDoc and no dangerouslySetInnerHTML', async () => {
    const session = { user: { email: 'user@example.com' } };
    mockedGetServerSession.mockResolvedValue(session);
    zapResultGetSpy.mockResolvedValue({
      data: {
        id: 'report-1',
        html:
          '<style>@import "https://example.invalid/report.css";</style>' +
          '<h1>ZAP Report</h1>' +
          '<script>document.cookie</script>' +
          '<img src="x" onerror="bad()" />' +
          '<iframe src="https://example.invalid"></iframe>' +
          '<a href="javascript:void(0)">Bad</a>' +
          '<table><thead><tr><th>Alert</th></tr></thead><tbody><tr><td>CSP Header Not Set</td></tr></tbody></table>',
      },
      error: null,
    });

    const element = await Page({ params: Promise.resolve({ id: 'report-1' }) });

    expect(isValidElement(element)).toBe(true);
    if (!isValidElement<React.IframeHTMLAttributes<HTMLIFrameElement>>(element)) {
      throw new Error('Expected React element');
    }

    expect(element.type).toBe('iframe');
    expect(element.props.title).toBe('ZAP Scan Report');
    expect(element.props.sandbox).toBe(SANDBOX);
    expectSandboxIsolated(element.props.sandbox);
    expect(element.props.className).toBe('w-full h-screen border-0');
    expect(element.props.dangerouslySetInnerHTML).toBeUndefined();

    const srcDoc = element.props.srcDoc ?? '';
    const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    expect(srcDoc.startsWith(`<meta http-equiv="Content-Security-Policy" content="${policy}"><style>`)).toBe(true);
    expect(srcDoc).toContain('<h1>ZAP Report</h1>');
    expect(srcDoc).toContain('<td>CSP Header Not Set</td>');
    expect(srcDoc).not.toContain('<script');
    expect(srcDoc).not.toContain('document.cookie');
    expect(srcDoc).not.toContain('<img');
    expect(srcDoc).not.toContain('onerror');
    expect(srcDoc).not.toContain('<iframe');
    expect(srcDoc).not.toContain('javascript:');

    const markup = renderToStaticMarkup(element);
    expect(markup).toContain('<iframe ');
    expect(markup).toContain('title="ZAP Scan Report"');
    expect(markup).toContain(`sandbox="${SANDBOX}"`);
    expect(markup).toMatch(/srcdoc="/i);
  });

  it.each([
    ['report data is missing', null, 'This ZAP scan report could not be found.'],
    ['the report HTML is empty', { id: 'report-1', html: '' }, 'This ZAP scan report is empty.'],
    [
      'the report has no content left after sanitizing',
      { id: 'report-1', html: '<script>bad()</script>' },
      'This ZAP scan report is empty.',
    ],
  ])('shows a message instead of an iframe when %s', async (_case, data, message) => {
    mockedGetServerSession.mockResolvedValue({ user: { email: 'user@example.com' } });
    zapResultGetSpy.mockResolvedValue({ data, error: null });

    const element = await Page({ params: Promise.resolve({ id: 'report-1' }) });
    const markup = renderToStaticMarkup(element as React.ReactElement);

    expect(markup).toContain(message);
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('<iframe');
  });
});
