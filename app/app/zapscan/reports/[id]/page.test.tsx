import { getServerSession } from 'next-auth/next';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { models } from '@/services/db';
import Page from './page';
import { sanitizeZapReportHtml } from './sanitize';

describe('sanitizeZapReportHtml', () => {
  it('returns an empty string for empty input', () => {
    expect(sanitizeZapReportHtml('')).toBe('');
  });

  it('strips script tags and inline script contents', () => {
    const input = '<h1>Report</h1><script>window.__ran = true;</script><p>Summary</p>';
    const output = sanitizeZapReportHtml(input);

    expect(output).toContain('<h1>Report</h1>');
    expect(output).toContain('<p>Summary</p>');
    expect(output).not.toContain('<script');
    expect(output).not.toContain('window.__ran');
  });

  it('strips img with event handlers and strips on* attributes from allowed tags', () => {
    const input =
      '<div onclick="doBad()" onmouseover="doBad2()">' +
      '<img src="x" onerror="doBad3()" />' +
      '<p onload="doBad4()">Safe text</p>' +
      '</div>';
    const output = sanitizeZapReportHtml(input);

    expect(output).toContain('<div><p>Safe text</p></div>');
    expect(output).not.toContain('<img');
    expect(output).not.toContain('onerror');
    expect(output).not.toContain('onclick');
    expect(output).not.toContain('onmouseover');
    expect(output).not.toContain('onload');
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

    expect(output).toContain('<title>ZAP Report</title>');
    expect(output).toContain('<p>Details</p>');
    expect(output).not.toContain('<iframe');
    expect(output).not.toContain('frame content');
    expect(output).not.toContain('<object');
    expect(output).not.toContain('object content');
    expect(output).not.toContain('<embed');
    expect(output).not.toContain('<form');
    expect(output).not.toContain('<input');
    expect(output).not.toContain('<meta');
    expect(output).not.toContain('<base');
    expect(output).not.toContain('<link');
  });

  it('restricts anchor href schemes to http, https, mailto, and relative fragments', () => {
    const input = [
      '<a href="javascript:void(0)">JS Link</a>',
      '<a href="JAVASCRIPT:void(0)">Upper JS Link</a>',
      '<a href="data:text/html,hello">Data Link</a>',
      '<a href="//example.invalid/proto-rel">Protocol Relative</a>',
      '<a href="https://owasp.org/www-project-zap/">HTTPS Link</a>',
      '<a href="http://example.com/info">HTTP Link</a>',
      '<a href="mailto:security@example.com">Mail Link</a>',
      '<a href="#alert-1">Anchor Link</a>',
    ].join('');

    const output = sanitizeZapReportHtml(input);

    expect(output).not.toContain('javascript:');
    expect(output).not.toContain('JAVASCRIPT:');
    expect(output).not.toContain('data:text/html');
    expect(output).not.toContain('//example.invalid');
    expect(output).toContain('href="https://owasp.org/www-project-zap/"');
    expect(output).toContain('href="http://example.com/info"');
    expect(output).toContain('href="mailto:security@example.com"');
    expect(output).toContain('href="#alert-1"');
  });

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

    expect(output).toContain('<style>table { border-collapse: collapse; }</style>');
    expect(output).toContain('<h1>ZAP Scanning Report</h1>');
    expect(output).toContain('<h2>Summary of Alerts</h2>');
    expect(output).toContain('<th scope="col">Risk Level</th>');
    expect(output).toContain('<td><strong>Medium</strong></td>');
    expect(output).toContain('<code>2</code>');
    expect(output).toContain('<ul><li>Item 1</li><li><em>Item 2</em></li></ul>');
    expect(output).toContain('<pre>GET /health HTTP/1.1</pre>');
  });
});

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
    expect(element.props.sandbox).toBe('');
    expect(element.props.className).toBe('w-full h-screen border-0');
    expect(element.props.dangerouslySetInnerHTML).toBeUndefined();

    const srcDoc = element.props.srcDoc ?? '';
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
    expect(markup).toContain('sandbox=""');
    expect(markup).toMatch(/srcdoc="/i);
  });

  it('renders an empty srcDoc when report data is missing', async () => {
    mockedGetServerSession.mockResolvedValue({ user: { email: 'user@example.com' } });
    zapResultGetSpy.mockResolvedValue({ data: null, error: null });

    const element = await Page({ params: Promise.resolve({ id: 'missing-id' }) });

    expect(isValidElement(element)).toBe(true);
    if (!isValidElement<React.IframeHTMLAttributes<HTMLIFrameElement>>(element)) {
      throw new Error('Expected React element');
    }
    expect(element.type).toBe('iframe');
    expect(element.props.sandbox).toBe('');
    expect(element.props.srcDoc).toBe('');
  });
});
