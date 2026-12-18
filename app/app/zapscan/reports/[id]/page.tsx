import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/core/auth-options';
import { models } from '@/services/db';
import { sanitizeZapReportHtml } from './sanitize';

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

  const sanitizedHtml = sanitizeZapReportHtml(result?.html || '');

  return <iframe title="ZAP Scan Report" sandbox="" srcDoc={sanitizedHtml} className="w-full h-screen border-0" />;
}
