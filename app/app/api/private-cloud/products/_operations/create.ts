import { Session } from 'next-auth';
import { defaultResourceRequests, namespaceKeys, resourceKeys } from '@/constants/private-cloud';
import prisma from '@/core/prisma';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import generateLicencePlate from '@/helpers/licence-plate';
import { sendRequestNatsMessage } from '@/helpers/nats-message';
import { canManageGpuQuota, sanitizeGpuResourceRequests } from '@/helpers/quota-change';
import {
  DecisionStatus,
  ProjectStatus,
  RequestType,
  EventType,
  TaskType,
  Cluster,
  ResourceRequestsEnv,
} from '@/prisma/client';
import { sendCreateRequestEmails, sendRequestApprovalEmails } from '@/services/ches/private-cloud';
import { createEvent, models, privateCloudRequestDetailInclude, tasks } from '@/services/db';
import { validatePrivateCloudNatsCredentials } from '@/services/nats';
import { PrivateCloudCreateRequestBody } from '@/validation-schemas/private-cloud';

const labClusters = new Set<Cluster>([Cluster.CLAB, Cluster.KLAB, Cluster.KLAB2]);

function buildDefaultResourceRequestsEnv(): ResourceRequestsEnv {
  return {
    development: { ...defaultResourceRequests },
    test: { ...defaultResourceRequests },
    production: { ...defaultResourceRequests },
    tools: { ...defaultResourceRequests },
  };
}

function hasDefaultResourceRequests(resourceRequests: ResourceRequestsEnv): boolean {
  return namespaceKeys.every((namespace) =>
    resourceKeys.every(
      (resource) => (resourceRequests[namespace][resource] ?? 0) === defaultResourceRequests[resource],
    ),
  );
}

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

  const normalizedCluster = body.cluster === Cluster.GOLDDR ? Cluster.GOLD : body.cluster;

  if (labClusters.has(normalizedCluster) && !permissions.viewAllPrivateCloudProducts) {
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

  rest.cluster = normalizedCluster;

  const isAdmin = session.isAdmin || session.isPrivateAdmin;
  if (!isAdmin || rest.isTest) {
    rest.resourceRequests = buildDefaultResourceRequestsEnv();
  }

  const canManageGpu = !!session.previews?.gpu && canManageGpuQuota(session);
  rest.resourceRequests = sanitizeGpuResourceRequests(rest.resourceRequests, rest.cluster, canManageGpu);
  rest.golddrEnabled = rest.cluster === Cluster.GOLD && !rest.isTest && Boolean(rest.golddrEnabled);

  const productData = {
    ...rest,
    licencePlate,
    status: ProjectStatus.ACTIVE,
    organization: { connect: { id: organizationId } },
    projectOwner: { connect: { id: projectOwnerId } },
    primaryTechnicalLead: { connect: { id: primaryTechnicalLeadId } },
    secondaryTechnicalLead: secondaryTechnicalLeadId ? { connect: { id: secondaryTechnicalLeadId } } : undefined,
  };

  const canAutoApprove =
    productData.isTest && !productData.golddrEnabled && hasDefaultResourceRequests(productData.resourceRequests);
  const decisionStatus = canAutoApprove ? DecisionStatus.AUTO_APPROVED : DecisionStatus.PENDING;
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
        url,
        secret,
        username,
        password,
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
