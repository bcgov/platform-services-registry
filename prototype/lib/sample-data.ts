import type { CsbcService, Product, PrototypeData, Resource, Team } from '@/lib/types';

// Bump when the shape or content changes so saved browser data falls back to the new sample data.
export const SAMPLE_DATA_VERSION = 2;

const CREATED = '2026-09-15T17:00:00.000Z';
const UPDATED = '2026-11-20T18:30:00.000Z';

// Shared by PD-000001 and PD-000002.
const SHARED_CONTRACT = 'C-2026-0412';

function csbcServices(): CsbcService[] {
  return Array.from({ length: 8 }, (_, index) => {
    const n = index + 1;
    return {
      id: `SVC-00${n}`,
      name: `CSBC Service ${n} (placeholder)`,
      description:
        'Placeholder service until the Service Catalogue working group provides the approved CSBC service list.',
    };
  });
}

// Team IDs, CSBC/ministry settings and persona roles must match lib/personas.ts.
function teams(): Team[] {
  return [
    {
      id: 'TM-000001',
      name: 'Digital Permits Team',
      description: 'Builds and runs online permit services.',
      isCsbc: true,
      csbcBranch: 'CSBC Branch A (placeholder)',
      members: [
        { name: 'Avery Demo', email: 'avery.demo@example.com', role: 'PRODUCT_OWNER' },
        { name: 'Sam Sample', email: 'sam.sample@example.com', role: 'TECHNICAL_LEAD' },
        { name: 'Robin Placeholder', email: 'robin.placeholder@example.com', role: 'MEMBER' },
      ],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'TM-000002',
      name: 'Data Platform Team',
      description: 'Shared data and analytics platform for CSBC.',
      isCsbc: true,
      csbcBranch: 'CSBC Branch B (placeholder)',
      members: [
        { name: 'Riley Fictional', email: 'riley.fictional@example.com', role: 'PRODUCT_OWNER' },
        { name: 'Sam Sample', email: 'sam.sample@example.com', role: 'TECHNICAL_LEAD' },
      ],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'TM-000003',
      name: 'Health Programs Delivery Team',
      description: 'Delivers digital services for health programs.',
      isCsbc: false,
      ministry: 'HLTH',
      members: [
        { name: 'Morgan Mock', email: 'morgan.mock@example.com', role: 'PRODUCT_OWNER' },
        { name: 'Casey Sample', email: 'casey.sample@example.com', role: 'TECHNICAL_LEAD' },
        { name: 'Jordan Example', email: 'jordan.example@example.com', role: 'MEMBER' },
      ],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'TM-000004',
      name: 'Environmental Reporting Team',
      description: 'Maintains environmental monitoring and reporting systems.',
      isCsbc: false,
      ministry: 'ENV',
      members: [
        { name: 'Taylor Demo', email: 'taylor.demo@example.com', role: 'PRODUCT_OWNER' },
        { name: 'Jamie Test', email: 'jamie.test@example.com', role: 'TECHNICAL_LEAD' },
      ],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
  ];
}

// Existing OpenShift, AWS and Azure resources use their licence plate as the resource ID.
// On-prem allocationPercent values are assignments and must total 100% per server across all products.
function resources(): Resource[] {
  return [
    {
      id: 'abc123',
      type: 'OPENSHIFT',
      name: 'Permit tracker namespaces',
      licencePlate: 'abc123',
      cluster: 'SILVER',
      createdAt: CREATED,
    },
    {
      id: 'def456',
      type: 'AWS',
      name: 'Data platform AWS account set',
      licencePlate: 'def456',
      accountId: '000000000001',
      createdAt: CREATED,
    },
    {
      id: 'ghi789',
      type: 'AZURE',
      name: 'Data platform Azure subscription',
      licencePlate: 'ghi789',
      accountId: '00000000-0000-0000-0000-000000000001',
      createdAt: CREATED,
    },
    {
      id: 'RS-000004',
      type: 'GCP',
      name: 'Mapping GCP projects',
      licencePlate: 'gcp-demo-01',
      gcpProjects: ['demo-mapping-dev', 'demo-mapping-prod'],
      createdAt: CREATED,
    },
    {
      id: 'RS-000005',
      type: 'ON_PREM',
      name: 'Demo application server 01',
      serverAssetTag: 'demo-app01.dmz',
      createdAt: CREATED,
    },
    {
      id: 'RS-000006',
      type: 'ON_PREM',
      name: 'Demo database server 01',
      serverAssetTag: 'demo-db01.dmz',
      createdAt: CREATED,
    },
  ];
}

function products(): Product[] {
  return [
    {
      id: 'PD-000001',
      name: 'Fictional Permit Tracker',
      description: 'Lets applicants submit permit applications and follow their progress online.',
      status: 'REGISTERED',
      teamIds: ['TM-000001'],
      ministriesSupported: ['CITZ', 'FLNR'],
      csbcServiceIds: ['SVC-001', 'SVC-002'],
      urls: ['https://permit-tracker.example.com'],
      repositories: ['https://github.com/example-org/permit-tracker'],
      contractNumbers: [SHARED_CONTRACT],
      internalUserCount: 120,
      externalUserCount: 4500,
      ministryMandate: 'Sample mandate text: supports permit services under a fictional program.',
      hostingTypes: ['OPENSHIFT'],
      resourceLinks: [{ resourceId: 'abc123' }],
      isExistingCloudExample: true,
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'PD-000002',
      name: 'Sample Analytics Hub',
      description: 'Shared reporting and analytics running across AWS and Azure.',
      status: 'REGISTERED',
      teamIds: ['TM-000002', 'TM-000003'],
      ministriesSupported: ['HLTH', 'MMHA'],
      csbcServiceIds: ['SVC-003'],
      urls: ['https://analytics-hub.example.com'],
      repositories: ['https://github.com/example-org/analytics-hub'],
      contractNumbers: [SHARED_CONTRACT, 'C-2026-0518'],
      internalUserCount: 300,
      hostingTypes: ['AWS', 'AZURE'],
      resourceLinks: [{ resourceId: 'def456' }, { resourceId: 'ghi789' }],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'PD-000003',
      name: 'Demo Air Quality Reporter',
      description: 'Collects and publishes air quality readings.',
      status: 'REGISTERED',
      teamIds: ['TM-000004'],
      ministriesSupported: ['ENV'],
      csbcServiceIds: ['SVC-004', 'SVC-005'],
      urls: [],
      repositories: [],
      contractNumbers: ['C-2026-0623'],
      internalUserCount: 40,
      externalUserCount: 0,
      hostingTypes: ['ON_PREM'],
      resourceLinks: [
        { resourceId: 'RS-000005', allocationPercent: 70 },
        { resourceId: 'RS-000006', allocationPercent: 100 },
      ],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'PD-000004',
      name: 'Mock Clinic Scheduler',
      description: 'Internal scheduling tool that shares an on-premises server with another product.',
      status: 'REGISTERED',
      teamIds: ['TM-000003'],
      ministriesSupported: ['HLTH'],
      csbcServiceIds: [],
      urls: [],
      repositories: ['https://github.com/example-org/clinic-scheduler'],
      contractNumbers: [],
      internalUserCount: 75,
      hostingTypes: ['ON_PREM'],
      resourceLinks: [{ resourceId: 'RS-000005', allocationPercent: 30 }],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'PD-000005',
      name: 'Placeholder Mapping Service',
      description: 'Map tiles and geocoding for other products.',
      status: 'REGISTERED',
      teamIds: ['TM-000002'],
      ministriesSupported: ['WLRS', 'TRAN'],
      csbcServiceIds: ['SVC-006'],
      urls: ['https://mapping.example.com'],
      repositories: [],
      contractNumbers: ['C-2026-0731'],
      hostingTypes: ['GCP'],
      resourceLinks: [{ resourceId: 'RS-000004' }],
      createdAt: CREATED,
      updatedAt: UPDATED,
    },
    {
      id: 'PD-000006',
      name: 'Draft Learning Portal',
      description: '',
      status: 'DRAFT',
      teamIds: ['TM-000001'],
      ministriesSupported: ['EDUC'],
      csbcServiceIds: [],
      urls: [],
      repositories: [],
      contractNumbers: [],
      hostingTypes: ['NONE_TBD'],
      resourceLinks: [],
      createdAt: UPDATED,
      updatedAt: UPDATED,
    },
  ];
}

export function createSampleData(): PrototypeData {
  return {
    version: SAMPLE_DATA_VERSION,
    teams: teams(),
    products: products(),
    resources: resources(),
    csbcServices: csbcServices(),
  };
}
