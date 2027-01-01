import { Badge, Tooltip } from '@mantine/core';
import CopyableButton from '@/components/generic/button/CopyableButton';
import type { AssignmentStatus } from '@/lib/relations';
import { usesLicencePlateAsId } from '@/lib/relations';
import type { Resource } from '@/lib/types';

export function ResourceDetails({ resource }: { resource: Resource }) {
  switch (resource.type) {
    case 'OPENSHIFT':
      return <div>Cluster: {resource.cluster}</div>;
    case 'AWS':
      return <div>AWS account: {resource.accountId}</div>;
    case 'AZURE':
      return <div>Azure subscription: {resource.accountId}</div>;
    case 'GCP':
      return <div>GCP projects: {(resource.gcpProjects ?? []).join(', ')}</div>;
    case 'ON_PREM':
      return <div>Server: {resource.serverAssetTag}</div>;
    default:
      return null;
  }
}

// OpenShift, AWS and Azure show the licence plate once (it is the ID); others keep a separate ID in the details line.
export function ResourceCopyId({ resource }: { resource: Resource }) {
  let identifier: string | undefined;
  if (usesLicencePlateAsId(resource)) identifier = resource.id;
  else if (resource.type === 'ON_PREM') identifier = resource.serverAssetTag;
  else identifier = resource.licencePlate;

  return identifier ? <CopyableButton className="whitespace-nowrap">{identifier}</CopyableButton> : null;
}

export function AssignmentBadge({ status }: { status: AssignmentStatus }) {
  let color = 'success';
  let label = '100% assigned';
  if (status.state === 'under') {
    color = 'orange';
    label = `${status.unassigned}% unassigned`;
  } else if (status.state === 'over') {
    color = 'danger';
    label = `Over-assigned (${status.total}%)`;
  }

  return (
    <Tooltip label="How this server is shared among products; always totals 100%" offset={10}>
      <Badge autoContrast size="md" radius="sm" color={color}>
        {label}
      </Badge>
    </Tooltip>
  );
}
