import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/core/auth-options';
import { models } from '@/services/db';
import { sanitizeZapReportHtml } from './sanitize';

// A sandbox still permits CSS resource requests. Apply this policy before any report styles.
// It does not restrict link navigation; the sandbox allows popups only (no scripts, opaque origin).
const REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function ReportMessage({ children }: { readonly children: React.ReactNode }) {
  return (
    <p role="status" className="p-4 text-gray-600">
      {children}
    </p>
  );
}

export default async function Page({ params: paramsProm }: { params: Promise<{ id: string }> }) {
  const params = await paramsProm;
  const session = await getServerSession(authOptions);

  if (!session || !params.id) {
    return null;
  }

  const { data: result } = await models.privateCloudProductZapResult.get(
    {
      where: { id: params.id },
      select: { id: true, html: true },
    },
    session,
  );

  if (!result) {
    return <ReportMessage>This ZAP scan report could not be found.</ReportMessage>;
  }

  const sanitizedHtml = sanitizeZapReportHtml(result.html || '');
  if (!sanitizedHtml.trim()) {
    return <ReportMessage>This ZAP scan report is empty.</ReportMessage>;
  }

  const srcDoc = `<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">${sanitizedHtml}`;

  return (
    <iframe
      title="ZAP Scan Report"
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      className="w-full h-screen border-0"
    />
  );
}
