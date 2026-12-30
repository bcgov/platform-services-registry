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

const webhookProductSelect = {
  projectOwnerId: true,
  primaryTechnicalLeadId: true,
  secondaryTechnicalLeadId: true,
  members: true,
  organizationId: true,
  status: true,
} satisfies Prisma.PrivateCloudProductSelect;

type WebhookProductContextSource = Prisma.PrivateCloudProductGetPayload<{
  select: typeof webhookProductSelect;
}>;

type PrivateCloudProductWebhookUpsertData = Pick<
  Prisma.PrivateCloudProductWebhookCreateInput,
  'url' | 'secret' | 'username' | 'password'
>;

type PrivateCloudProductWebhookByLicencePlateResult =
  | { status: 'ok'; data: PrivateCloudProductWebhookDetailDecorated }
  | { status: 'not_found'; data: null }
  | { status: 'forbidden'; data: null };

function getPrivateCloudProductWebhookPermissions(
  product: WebhookProductContextSource | null,
  session: Session,
): PrivateCloudProductWebhookDecorate['_permissions'] {
  if (!product || (!session.isUser && !session.isServiceAccount)) {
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

function getAccessibleProductFilters(session: Session): Prisma.PrivateCloudProductWhereInput[] {
  const { user, organizationIds } = session;
  const productFilters: Prisma.PrivateCloudProductWhereInput[] = [];

  if (organizationIds.editor.length > 0) {
    productFilters.push({ organizationId: { in: organizationIds.editor } });
  }

  if (organizationIds.reader.length > 0) {
    productFilters.push({ organizationId: { in: organizationIds.reader } });
  }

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

  return productFilters;
}

function extractLicencePlateScope(
  licencePlate: Prisma.PrivateCloudProductWebhookWhereInput['licencePlate'],
): string | string[] | undefined {
  if (typeof licencePlate === 'string') {
    return licencePlate;
  }

  if (licencePlate && typeof licencePlate === 'object') {
    if ('mode' in licencePlate && licencePlate.mode === 'insensitive') {
      return undefined;
    }

    if ('equals' in licencePlate && typeof licencePlate.equals === 'string') {
      return licencePlate.equals;
    }

    if ('in' in licencePlate && Array.isArray(licencePlate.in)) {
      return licencePlate.in;
    }
  }

  return undefined;
}

async function baseFilter(session: Session, where?: Prisma.PrivateCloudProductWebhookWhereInput) {
  if (!session.isUser && !session.isServiceAccount) return false;
  if (session.permissions.viewPrivateProductWebhook) return true;

  const licencePlateScope = extractLicencePlateScope(where?.licencePlate);

  if (typeof licencePlateScope === 'string') {
    const product = await prisma.privateCloudProduct.findUnique({
      where: { licencePlate: licencePlateScope },
      select: webhookProductSelect,
    });

    return getPrivateCloudProductWebhookPermissions(product, session).view
      ? ({ licencePlate: licencePlateScope } satisfies Prisma.PrivateCloudProductWebhookWhereInput)
      : false;
  }

  const productFilters = getAccessibleProductFilters(session);
  if (productFilters.length === 0) return false;

  if (Array.isArray(licencePlateScope)) {
    if (licencePlateScope.length === 0) return false;

    const products = await prisma.privateCloudProduct.findMany({
      where: { licencePlate: { in: licencePlateScope }, OR: productFilters },
      select: { licencePlate: true },
    });
    const licencePlates = products.map((product) => product.licencePlate);

    return licencePlates.length > 0 ? { licencePlate: { in: licencePlates } } : false;
  }

  const products = await prisma.privateCloudProduct.findMany({
    where: { OR: productFilters },
    select: { licencePlate: true },
  });
  const licencePlates = products.map((product) => product.licencePlate);
  if (licencePlates.length === 0) return false;

  const filter: Prisma.PrivateCloudProductWebhookWhereInput = { licencePlate: { in: licencePlates } };
  return filter;
}

function decorateWithPermissions<T extends PrivateCloudProductWebhookSimple | PrivateCloudProductWebhookDetail>(
  doc: T,
  permissions: PrivateCloudProductWebhookDecorate['_permissions'],
): T & PrivateCloudProductWebhookDecorate {
  return {
    ...doc,
    username: permissions.edit ? doc.username : null,
    secret: null,
    password: null,
    hasSecret: Boolean(doc.secret),
    hasPassword: Boolean(doc.password),
    _permissions: permissions,
  } as T & PrivateCloudProductWebhookDecorate;
}

async function decorate<T extends PrivateCloudProductWebhookSimple | PrivateCloudProductWebhookDetail>(
  doc: T,
  session: Session,
) {
  const product = doc.licencePlate
    ? await prisma.privateCloudProduct.findUnique({
        where: { licencePlate: doc.licencePlate },
        select: webhookProductSelect,
      })
    : null;

  const _permissions = getPrivateCloudProductWebhookPermissions(product, session);

  return decorateWithPermissions(doc, _permissions);
}

async function getByLicencePlate(
  licencePlate: string,
  session: Session,
): Promise<PrivateCloudProductWebhookByLicencePlateResult> {
  if (!session.isUser && !session.isServiceAccount) {
    return { status: 'forbidden', data: null };
  }

  const product = await prisma.privateCloudProduct.findUnique({
    where: { licencePlate },
    select: webhookProductSelect,
  });

  if (!product) {
    return { status: 'not_found', data: null };
  }

  const permissions = getPrivateCloudProductWebhookPermissions(product, session);
  if (!permissions.view) {
    return { status: 'forbidden', data: null };
  }

  const webhook = await prisma.privateCloudProductWebhook.findUnique({
    where: { licencePlate },
  });

  const data: PrivateCloudProductWebhookDetailDecorated = webhook
    ? decorateWithPermissions(webhook, permissions)
    : {
        id: '',
        licencePlate,
        url: null,
        secret: null,
        username: null,
        password: null,
        hasSecret: false,
        hasPassword: false,
        _permissions: permissions,
      };

  return { status: 'ok', data };
}

async function upsertByLicencePlate(
  {
    licencePlate,
    update,
    create,
  }: {
    licencePlate: string;
    update: PrivateCloudProductWebhookUpsertData;
    create: PrivateCloudProductWebhookUpsertData;
  },
  session: Session,
): Promise<PrivateCloudProductWebhookByLicencePlateResult> {
  if (!session.isUser && !session.isServiceAccount) {
    return { status: 'forbidden', data: null };
  }

  const product = await prisma.privateCloudProduct.findUnique({
    where: { licencePlate },
    select: webhookProductSelect,
  });

  if (!product) {
    return { status: 'not_found', data: null };
  }

  const permissions = getPrivateCloudProductWebhookPermissions(product, session);
  if (!permissions.edit) {
    return { status: 'forbidden', data: null };
  }

  const webhook = await prisma.privateCloudProductWebhook.upsert({
    where: { licencePlate },
    update,
    create: { ...create, licencePlate },
  });

  return {
    status: 'ok',
    data: decorateWithPermissions(webhook, permissions),
  };
}

const basePrivateCloudProductWebhookModel = createSessionModel<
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

export const privateCloudProductWebhookModel = {
  ...basePrivateCloudProductWebhookModel,
  getByLicencePlate,
  upsertByLicencePlate,
};
