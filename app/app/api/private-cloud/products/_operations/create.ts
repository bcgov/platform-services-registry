import { Session } from 'next-auth';
import prisma from '@/core/prisma';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import generateLicencePlate from '@/helpers/licence-plate';
import { sendRequestNatsMessage } from '@/helpers/nats-message';
import { canManageGpuQuota, sanitizeGpuResourceRequests } from '@/helpers/quota-change';
import { DecisionStatus, ProjectStatus, RequestType, EventType, TaskType, Cluster } from '@/prisma/client';
import { sendCreateRequestEmails, sendRequestApprovalEmails } from '@/services/ches/private-cloud';
import { createEvent, models, privateCloudRequestDetailInclude, tasks } from '@/services/db';
import { validatePrivateCloudNatsCredentials } from '@/services/nats';
import { encryptWebhookSecret } from '@/utils/node/webhook-crypto';
import { PrivateCloudCreateRequestBody } from '@/validation-schemas/private-cloud';

export default async function createOp({ session, body }: { session: Session; body: PrivateCloudCreateRequestBody }) {
  const { user, permissions, organizationIds } = session;

  const canCreate =
    // 1. can create one globally
    permissions.createPrivateCloudProducts ||
    // 2. can create one as an product member
    [body.projectOwnerId, body.primaryTechnicalLeadId, body.secondaryTechnicalLeadId].includes(user.id) ||
    // 3. can create one as a ministry editor
    organizationIds.editor.includes(body.organizationId);

  if (!canCreate) {
    return UnauthorizedResponse();
  }

  const licencePlate = await generateLicencePlate();

  const {
    projectOwnerId,
    primaryTechnicalLeadId,
    secondaryTechnicalLeadId,
    requestComment,
    quotaContactName,
    quotaContactEmail,
    quotaJustification,
    isAgMinistry,
    isAgMinistryChecked,
    url,
    secret,
    username,
    password,
    organizationId,
    ...rest
  } = body;

  if (rest.cluster === Cluster.GOLDDR) rest.cluster = Cluster.GOLD;
  const canManageGpu = !!session?.previews?.gpu && canManageGpuQuota(session);
  rest.resourceRequests = sanitizeGpuResourceRequests(rest.resourceRequests, rest.cluster, canManageGpu);

  const productData = {
    ...rest,
    licencePlate,
    status: ProjectStatus.ACTIVE,
    organization: { connect: { id: organizationId } },
    projectOwner: { connect: { id: projectOwnerId } },
    primaryTechnicalLead: { connect: { id: primaryTechnicalLeadId } },
    secondaryTechnicalLead: secondaryTechnicalLeadId ? { connect: { id: secondaryTechnicalLeadId } } : undefined,
  };

  const decisionStatus = productData.isTest ? DecisionStatus.AUTO_APPROVED : DecisionStatus.PENDING;
  const decisionDate = decisionStatus === DecisionStatus.AUTO_APPROVED ? new Date() : null;

  if (decisionStatus === DecisionStatus.AUTO_APPROVED) {
    validatePrivateCloudNatsCredentials();
  }

  const newRequest = (
    await models.privateCloudRequest.create(
      {
        data: {
          active: true,
          licencePlate,
          type: RequestType.CREATE,
          decisionStatus,
          decisionDate,
          createdBy: { connect: { idirGuid: session.user.idirGuid } },
          requestComment: body.requestComment,
          decisionData: { create: productData },
          requestData: { create: productData },
        },
        include: privateCloudRequestDetailInclude,
      },
      session,
    )
  ).data;

  const proms: (Promise<any> | undefined)[] = [
    createEvent(EventType.CREATE_PRIVATE_CLOUD_PRODUCT, session.user.id, { requestId: newRequest.id }),
    prisma.privateCloudProductWebhook.create({
      data: {
        licencePlate,
        url: url ? url.trim() : null,
        secret: encryptWebhookSecret(secret, licencePlate),
        username: username || null,
        password: encryptWebhookSecret(password, licencePlate),
      },
    }),
  ];

  if (decisionStatus === DecisionStatus.AUTO_APPROVED) {
    proms.push(
      sendRequestNatsMessage(newRequest, {
        projectOwner: { email: newRequest.originalData?.projectOwner.email },
        primaryTechnicalLead: { email: newRequest.originalData?.primaryTechnicalLead.email },
        secondaryTechnicalLead: { email: newRequest.originalData?.secondaryTechnicalLead?.email },
      }),
      sendRequestApprovalEmails(newRequest, session.user.name),
    );
  } else {
    proms.push(
      sendCreateRequestEmails(newRequest, user.name),
      tasks.create(TaskType.REVIEW_PRIVATE_CLOUD_REQUEST, { request: newRequest, requester: user.name }),
    );
  }

  await Promise.all(proms);

  return OkResponse(newRequest);
}
