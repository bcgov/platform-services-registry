import type { HostingType } from '@/lib/types';

// Copied from sampleMinistries in app/constants/common.ts.
export const ministries = [
  { code: 'AEST', name: 'Post-Secondary Education and Future Skills Contacts' },
  { code: 'AG', name: 'Attorney General' },
  { code: 'AGRI', name: 'Agriculture and Food' },
  { code: 'ALC', name: 'Advisory Committee Revitalization' },
  { code: 'BCPC', name: 'British Columbia Provincial Committee' },
  { code: 'CITZ', name: 'Citizens Services' },
  { code: 'DBC', name: 'Drug Benefit Council' },
  { code: 'EAO', name: 'Environmental Assessment Office' },
  { code: 'EDUC', name: 'Education and Child Care' },
  { code: 'EMCR', name: 'Emergency Management and Climate Readiness' },
  { code: 'EMPR', name: 'Energy, Mines and Low Carbon Innovation' },
  { code: 'ENV', name: 'Environment and Climate Change Strategy' },
  { code: 'FIN', name: 'Finance' },
  { code: 'FLNR', name: 'Forests, Lands, Natural Resource' },
  { code: 'HLTH', name: 'Health' },
  { code: 'IRR', name: 'Indigenous Relations & Reconciliation' },
  { code: 'JEDC', name: 'Jobs, Economic Development and Innovation' },
  { code: 'LBR', name: 'Labour' },
  { code: 'LDB', name: 'Liquor Distribution Branch' },
  { code: 'MCF', name: 'Children and Family Development' },
  { code: 'MMHA', name: 'Mental Health and Addictions' },
  { code: 'PSA', name: 'Public Service Agency' },
  { code: 'PSSG', name: 'Public Safety and Solicitor General' },
  { code: 'SDPR', name: 'Social Development and Poverty Reduction' },
  { code: 'TCA', name: 'Tangible Capital Assets' },
  { code: 'TRAN', name: 'Transportation and Infrastructure' },
  { code: 'HMA', name: 'Housing and Municipal Affairs' },
  { code: 'WLRS', name: 'Water, Land and Resource Stewardship' },
] as const satisfies readonly { code: string; name: string }[];

export const ministryNameByCode: Record<string, string> = Object.fromEntries(
  ministries.map((ministry) => [ministry.code, ministry.name]),
);

// Placeholders until the approved CSBC branch list is available.
export const csbcBranches = [
  'CSBC Branch A (placeholder)',
  'CSBC Branch B (placeholder)',
  'CSBC Branch C (placeholder)',
  'CSBC Branch D (placeholder)',
];

// Copied from the Cluster enum in app/prisma/schema.prisma.
export const openshiftClusters = ['CLAB', 'KLAB', 'SILVER', 'GOLD', 'GOLDDR', 'KLAB2', 'EMERALD'];

export const hostingTypeOptions: { value: HostingType; label: string; description: string }[] = [
  {
    value: 'OPENSHIFT',
    label: 'Private Cloud OpenShift',
    description: 'A namespace set on the B.C. Government Private Cloud OpenShift platform.',
  },
  { value: 'AWS', label: 'AWS', description: 'An account set in the Public Cloud Landing Zone on AWS.' },
  { value: 'AZURE', label: 'Azure', description: 'A subscription in the Public Cloud Landing Zone on Azure.' },
  { value: 'GCP', label: 'GCP', description: 'One or more Google Cloud projects.' },
  { value: 'ON_PREM', label: 'On-premises server', description: 'One or more servers in a government data centre.' },
  { value: 'NONE_TBD', label: 'None / TBD', description: 'No hosting yet, or not decided.' },
];

export const hostingLabel = Object.fromEntries(
  hostingTypeOptions.map((option) => [option.value, option.label]),
) as Record<HostingType, string>;

// Mantine theme colour names from app/mantine-theme.ts.
export const hostingBadgeColor: Record<HostingType, string> = {
  OPENSHIFT: 'primary',
  AWS: 'warning',
  AZURE: 'info',
  GCP: 'success',
  ON_PREM: 'dark',
  NONE_TBD: 'secondary',
};
