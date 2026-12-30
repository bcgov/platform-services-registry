import { z } from 'zod';
import { GlobalRole, GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import prisma from '@/core/prisma';
import { BadRequestResponse, OkResponse, UnprocessableEntityResponse } from '@/core/responses';
import { sendRequestNatsMessage } from '@/helpers/nats-message';
import { canManageGpuQuota, sanitizeGpuResourceRequests } from '@/helpers/quota-change';
import { Cluster, DecisionStatus, Prisma, ProjectStatus, RequestType, EventType, TaskType } from '@/prisma/client';
import { sendRequestRejectionEmails, sendRequestApprovalEmails } from '@/services/ches/private-cloud';
import { createEvent, models, privateCloudRequestDetailInclude, tasks } from '@/services/db';
import { validatePrivateCloudNatsCredentials } from '@/services/nats';
import {
  privateCloudRequestDecisionBodySchema,
  PrivateCloudRequestDecisionBody,
} from '@/validation-schemas/private-cloud';
import { deleteRequestApproveBodySchema, deleteRequestRejectBodySchema } from '@/validation-schemas/shared';

const pathParamSchema = z.object({
  id: z.string(),
});

const apiHandler = createApiHandler({
  roles: [GlobalRole.User],
  permissions: [GlobalPermissions.ReviewAllPrivateCloudRequests],
  validations: {
    pathParams: pathParamSchema,
    body: z.union([
      deleteRequestApproveBodySchema,
      deleteRequestRejectBodySchema,
      privateCloudRequestDecisionBodySchema,
    ]),
  },
});
export const POST = apiHandler(async ({ pathParams, body, session }) => {
  const { id } = pathParams;

  const request = await prisma.privateCloudRequest.findUnique({
    where: {
      id,
      active: true,
      decisionStatus: DecisionStatus.PENDING,
    },
    include: {
      project: { select: { cluster: true, isTest: true } },
      decisionData: { select: { cluster: true, isTest: true } },
    },
  });

  if (!request) {
    return BadRequestResponse('request not found');
  }

  const {
    projectOwnerId,
    primaryTechnicalLeadId,
    secondaryTechnicalLeadId,
    type,
    decision,
    decisionComment,
    requestComment,
    quotaContactName,
    quotaContactEmail,
    quotaJustification,
    organizationId,
    isAgMinistry,
    ...validFormData
  } = body as PrivateCloudRequestDecisionBody;

  const dataToUpdate: Prisma.PrivateCloudRequestUpdateInput = {
    active: decision === DecisionStatus.APPROVED,
    decisionStatus: decision,
    decisionComment,
    decisionDate: new Date(),
    decisionMaker: { connect: { idirGuid: session.user.idirGuid } },
  };

  // No need to modify decision data when reviewing deletion requests.
  if (request.type !== RequestType.DELETE) {
    const requestedCluster = validFormData.cluster ?? request.decisionData.cluster;
    const resolvedCluster =
      request.project?.cluster ?? (requestedCluster === Cluster.GOLDDR ? Cluster.GOLD : requestedCluster);
    const canManageGpu = !!session?.previews?.gpu && canManageGpuQuota(session);
    const resourceRequests = sanitizeGpuResourceRequests(validFormData.resourceRequests, resolvedCluster, canManageGpu);

    dataToUpdate.decisionData = {
      update: {
        ...validFormData,
        resourceRequests,
        status: ProjectStatus.ACTIVE,
        licencePlate: request.licencePlate,
        cluster: resolvedCluster,
        isTest: request.project?.isTest ?? request.decisionData.isTest,
        golddrEnabled: resolvedCluster === Cluster.GOLD ? validFormData.golddrEnabled : false,
        organization: { connect: { id: organizationId } },
        projectOwner: { connect: { id: projectOwnerId } },
        primaryTechnicalLead: { connect: { id: primaryTechnicalLeadId } },
        secondaryTechnicalLead: secondaryTechnicalLeadId ? { connect: { id: secondaryTechnicalLeadId } } : undefined,
      },
    };
  }

  if (decision === DecisionStatus.APPROVED) {
    validatePrivateCloudNatsCredentials();
  }

  const updatedRequest = await prisma.privateCloudRequest.update({
    where: {
      id: request.id,
      active: true,
    },
    include: privateCloudRequestDetailInclude,
    data: dataToUpdate,
  });

  if (!updatedRequest) {
    return UnprocessableEntityResponse('failed to update the request');
  }

  if (request.type === RequestType.DELETE) {
    const updatedProduct = await prisma.privateCloudProduct.update({
      where: {
        licencePlate: request.licencePlate,
      },
      data: {
        archivedAt: new Date(),
      },
    });

    if (!updatedProduct) {
      return UnprocessableEntityResponse('failed to update the product');
    }
  }

  const updatedRequestDecorated = await models.privateCloudRequest.decorate(updatedRequest, session, true);

  await Promise.all([
    createEvent(EventType.REVIEW_PRIVATE_CLOUD_REQUEST, session.user.id, { requestId: updatedRequestDecorated.id }),
    tasks.close(TaskType.REVIEW_PRIVATE_CLOUD_REQUEST, {
      requestId: request.id,
      licencePlate: request.licencePlate,
      session,
      decision,
    }),
  ]);

  if (updatedRequestDecorated.decisionStatus === DecisionStatus.REJECTED) {
    await sendRequestRejectionEmails(updatedRequestDecorated);
    return OkResponse(updatedRequestDecorated);
  }

  const proms: any[] = [];

  proms.push(
    sendRequestNatsMessage(updatedRequestDecorated, {
      projectOwner: { email: updatedRequestDecorated.originalData?.projectOwner.email },
      primaryTechnicalLead: { email: updatedRequestDecorated.originalData?.primaryTechnicalLead.email },
      secondaryTechnicalLead: { email: updatedRequestDecorated.originalData?.secondaryTechnicalLead?.email },
    }),
  );

  proms.push(sendRequestApprovalEmails(updatedRequestDecorated, session.user.name));

  await Promise.all(proms);

  return OkResponse(updatedRequest);
});
