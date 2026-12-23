import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import prisma from '@/core/prisma';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { getQuotaChangeStatus } from '@/helpers/auto-approval-check';
import { sendRequestNatsMessage } from '@/helpers/nats-message';
import { comparePrivateProductData } from '@/helpers/product-change';
import { canManageGpuQuota, sanitizeGpuResourceRequests } from '@/helpers/quota-change';
import { DecisionStatus, Cluster, RequestType, EventType, TaskType } from '@/prisma/client';
import { sendEditRequestEmails, sendRequestApprovalEmails } from '@/services/ches/private-cloud';
import {
  createEvent,
  privateCloudRequestDetailInclude,
  getLastEffectivePrivateCloudRequest,
  models,
  tasks,
  getUsersEmailsByIds,
} from '@/services/db';
import { validatePrivateCloudNatsCredentials } from '@/services/nats';
import { PrivateCloudEditRequestBody } from '@/validation-schemas/private-cloud';
import { putPathParamSchema } from '../[licencePlate]/schema';

export default async function updateOp({
  session,
  body,
  pathParams,
}: {
  session: Session;
  body: PrivateCloudEditRequestBody;
  pathParams: TypeOf<typeof putPathParamSchema>;
}) {
  const { licencePlate } = pathParams;

  const { data: product } = await models.privateCloudProduct.get({ where: { licencePlate } }, session);

  if (!product?._permissions.edit) {
    return UnauthorizedResponse();
  }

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
    organizationId,
    ...rest
  } = body;

  if (!product._permissions.manageMembers) {
    rest.members = product.members.map(({ userId, roles }) => ({ userId, roles }));
  }
  const canManageGpu = !!session.previews?.gpu && canManageGpuQuota(session);
  rest.resourceRequests = sanitizeGpuResourceRequests(
    rest.resourceRequests,
    product.cluster,
    canManageGpu,
    product.resourceRequests,
  );
  rest.isTest = product.isTest;
  rest.golddrEnabled = product.cluster === Cluster.GOLD && Boolean(rest.golddrEnabled);

  const productData = {
    ...rest,
    licencePlate: product.licencePlate,
    status: product.status,
    cluster: product.cluster,
    createdAt: product.createdAt,
    organization: { connect: { id: organizationId } },
    projectOwner: { connect: { id: projectOwnerId } },
    primaryTechnicalLead: { connect: { id: primaryTechnicalLeadId } },
    secondaryTechnicalLead: secondaryTechnicalLeadId ? { connect: { id: secondaryTechnicalLeadId } } : undefined,
  };

  let decisionStatus: DecisionStatus;

  const hasGolddrEnabledChanged = product.cluster === Cluster.GOLD && product.golddrEnabled !== rest.golddrEnabled;

  const quotaChangeStatus = await getQuotaChangeStatus({
    licencePlate: product.licencePlate,
    cluster: product.cluster,
    currentResourceRequests: product.resourceRequests,
    requestedResourceRequests: rest.resourceRequests,
  });

  // If there is no quota change or no quota upgrade and no golddr flag changes, the request is automatically approved
  if (quotaChangeStatus.isEligibleForAutoApproval && !hasGolddrEnabledChanged) {
    decisionStatus = DecisionStatus.AUTO_APPROVED;
  } else {
    decisionStatus = DecisionStatus.PENDING;
  }

  if (decisionStatus === DecisionStatus.AUTO_APPROVED) {
    validatePrivateCloudNatsCredentials();
  }

  const [projectOwner, primaryTechnicalLead, secondaryTechnicalLead] = await getUsersEmailsByIds([
    projectOwnerId,
    primaryTechnicalLeadId,
    secondaryTechnicalLeadId,
  ]);

  const comparisonData = {
    ...rest,
    projectOwner,
    primaryTechnicalLead,
    secondaryTechnicalLead,
  };

  // Retrieve the latest request data to acquire the decision data ID that can be assigned to the incoming request's original data.
  const previousRequest = await getLastEffectivePrivateCloudRequest(product.licencePlate);

  const newOrganization = await prisma.organization.findUnique({ where: { id: organizationId } });
  // Admin flag changes happen independently of the last provisioned request.
  const { changes, ...otherChangeMeta } = comparePrivateProductData(
    { ...previousRequest?.decisionData, isTest: product.isTest },
    { ...comparisonData, organization: newOrganization },
  );

  const quotaChangeInfo = quotaChangeStatus.isEligibleForAutoApproval
    ? {}
    : {
        quotaContactName,
        quotaContactEmail,
        quotaJustification,
      };

  const newRequest = (
    await models.privateCloudRequest.create(
      {
        data: {
          active: true,
          type: RequestType.EDIT,
          decisionStatus,
          decisionDate: decisionStatus === DecisionStatus.AUTO_APPROVED ? new Date() : null,
          isQuotaChanged: quotaChangeStatus.hasChange,
          quotaUpgradeResourceDetailList: quotaChangeStatus.resourceDetailList,
          ...quotaChangeInfo,
          createdBy: { connect: { id: session.user.id } },
          licencePlate: product.licencePlate,
          requestComment,
          changes: otherChangeMeta,
          originalData: { connect: { id: previousRequest?.decisionDataId } },
          decisionData: { create: productData },
          requestData: { create: productData },
          project: { connect: { licencePlate: product.licencePlate } },
        },
        include: privateCloudRequestDetailInclude,
      },
      session,
    )
  ).data;

  await Promise.all([
    createEvent(EventType.UPDATE_PRIVATE_CLOUD_PRODUCT, session.user.id, { requestId: newRequest.id }),
    tasks.create(TaskType.REVIEW_PRIVATE_CLOUD_REQUEST, { request: newRequest, requester: session.user.name }),
  ]);

  if (newRequest.decisionStatus === DecisionStatus.PENDING) {
    await sendEditRequestEmails(newRequest, session.user.name);
    return OkResponse(newRequest);
  }

  const proms: any[] = [];

  proms.push(
    sendRequestNatsMessage(newRequest, {
      projectOwner: { email: newRequest.originalData?.projectOwner.email },
      primaryTechnicalLead: { email: newRequest.originalData?.primaryTechnicalLead.email },
      secondaryTechnicalLead: { email: newRequest.originalData?.secondaryTechnicalLead?.email },
    }),
  );

  proms.push(sendRequestApprovalEmails(newRequest, session.user.name));

  await Promise.all(proms);

  return OkResponse(newRequest);
}
