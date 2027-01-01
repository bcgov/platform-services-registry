import type { TeamRole } from '@/lib/personas';

export type HostingType = 'OPENSHIFT' | 'AWS' | 'AZURE' | 'GCP' | 'ON_PREM' | 'NONE_TBD';
export type ResourceType = Exclude<HostingType, 'NONE_TBD'>;

export interface TeamMember {
  name: string;
  email: string;
  role: TeamRole;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  isCsbc: boolean;
  csbcBranch?: string;
  ministry?: string;
  members: TeamMember[];
  createdAt: string;
  updatedAt: string;
}

export type ProductStatus = 'DRAFT' | 'REGISTERED';

export interface ResourceLink {
  resourceId: string;
  // 0-100; this product's share of an on-prem server. Shares total 100% per server (assignment, not utilization).
  allocationPercent?: number;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  status: ProductStatus;
  teamIds: string[];
  ministriesSupported: string[];
  csbcServiceIds: string[];
  urls: string[];
  repositories: string[];
  contractNumbers: string[];
  internalUserCount?: number;
  externalUserCount?: number;
  ministryMandate?: string;
  hostingTypes: HostingType[];
  resourceLinks: ResourceLink[];
  isExistingCloudExample?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Resource {
  id: string;
  type: ResourceType;
  name: string;
  licencePlate?: string;
  cluster?: string;
  accountId?: string;
  gcpProjects?: string[];
  serverAssetTag?: string;
  createdAt: string;
}

export interface CsbcService {
  id: string;
  name: string;
  description: string;
}

export interface PrototypeData {
  version: number;
  teams: Team[];
  products: Product[];
  resources: Resource[];
  csbcServices: CsbcService[];
}
