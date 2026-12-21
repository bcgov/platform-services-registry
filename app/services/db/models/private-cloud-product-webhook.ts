import { Session } from 'next-auth';
import prisma from '@/core/prisma';
import { getPrivateCloudProductContext } from '@/helpers/product';
import { Prisma, PrivateCloudProductMemberRole, ProjectStatus } from '@/prisma/client';
import { PrivateCloudProductWebhookDecorate } from '@/types/doc-decorate';
import {
  PrivateCloudProductWebhookDetail,
  PrivateCloudProductWebhookSimple,
  PrivateCloudProductWebhookDetailDecorated,
  PrivateCloudProductWebhookSimpleDecorated,
} from '@/types/private-cloud';
import { createSessionModel } from './core';

export const webhookProductSelect = {
  projectOwnerId: true,
  primaryTechnicalLeadId: true,
  secondaryTechnicalLeadId: true,
  members: true,
  organizationId: true,
  status: true,
} satisfies Prisma.PrivateCloudProductSelect;

export type WebhookProductContextSource = Prisma.PrivateCloudProductGetPayload<{
  select: typeof webhookProductSelect;
}>;

export function getPrivateCloudProductWebhookPermissions(
  product: WebhookProductContextSource | null,
  session: Session,
) {
  if (!product) {
    return {
      view: false,
      edit: false,
      delete: false,
    };
  }

  const { permissions } = session;
  const isActive = product.status === ProjectStatus.ACTIVE;
  const { isMaintainer, isViewer, isEditor, isMinistryReader, isMinistryEditor } = getPrivateCloudProductContext(
    product,
    session,
  );

  const canView =
    permissions.viewPrivateProductWebhook ||
    isMaintainer ||
    isViewer ||
    isEditor ||
    isMinistryReader ||
    isMinistryEditor;

  const canEdit = isActive && (permissions.editPrivateProductWebhook || isMaintainer || isEditor || isMinistryEditor);

  return {
    view: canView,
    edit: canEdit,
    delete: canEdit,
  };
}

async function baseFilter(session: Session) {
  if (!session.isUser && !session.isServiceAccount) return false;
  if (session.permissions.viewPrivateProductWebhook) return true;

  const { user, organizationIds } = session;

  const productFilters: Prisma.PrivateCloudProductWhereInput[] = [
    { organizationId: { in: organizationIds.editor } },
    { organizationId: { in: organizationIds.reader } },
  ];

  if (user.id) {
    productFilters.push(
      { projectOwnerId: user.id },
      { primaryTechnicalLeadId: user.id },
      { secondaryTechnicalLeadId: user.id },
      {
        members: {
          some: {
            userId: user.id,
            roles: {
              hasSome: [PrivateCloudProductMemberRole.EDITOR, PrivateCloudProductMemberRole.VIEWER],
            },
          },
        },
      },
    );
  }

  const products = await prisma.privateCloudProduct.findMany({
    where: { OR: productFilters },
    select: { licencePlate: true },
  });
  const licencePlates = products.map((product) => product.licencePlate);

  const filter: Prisma.PrivateCloudProductWebhookWhereInput = { licencePlate: { in: licencePlates } };
  return filter;
}

async function decorate<T extends PrivateCloudProductWebhookSimple | PrivateCloudProductWebhookDetail>(
  doc: T,
  session: Session,
) {
  const decoratedDoc = doc as T & PrivateCloudProductWebhookDecorate;

  const product = doc.licencePlate
    ? await prisma.privateCloudProduct.findUnique({
        where: { licencePlate: doc.licencePlate },
        select: webhookProductSelect,
      })
    : null;

  decoratedDoc._permissions = getPrivateCloudProductWebhookPermissions(product, session);

  return decoratedDoc;
}

export const privateCloudProductWebhookModel = createSessionModel<
  PrivateCloudProductWebhookSimple,
  PrivateCloudProductWebhookDetail,
  PrivateCloudProductWebhookSimpleDecorated,
  PrivateCloudProductWebhookDetailDecorated,
  NonNullable<Parameters<typeof prisma.privateCloudProductWebhook.create>[0]>,
  NonNullable<Parameters<typeof prisma.privateCloudProductWebhook.findFirst>[0]>,
  NonNullable<Parameters<typeof prisma.privateCloudProductWebhook.update>[0]>,
  NonNullable<Parameters<typeof prisma.privateCloudProductWebhook.upsert>[0]>
>({
  model: prisma.privateCloudProductWebhook,
  baseFilter,
  decorate,
});
