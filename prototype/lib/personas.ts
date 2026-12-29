export type TeamRole = 'PRODUCT_OWNER' | 'TECHNICAL_LEAD' | 'MEMBER';

export interface Persona {
  id: string;
  name: string;
  initials: string;
  email: string;
  jobTitle: string;
  teamRole: TeamRole;
  isCsbc: boolean;
  csbcBranch?: string;
  ministry?: string;
  // Team IDs (TM-xxxxxx) that the sample data will define.
  teamIds: string[];
  summary: string;
}

export const teamRoleLabels: Record<TeamRole, string> = {
  PRODUCT_OWNER: 'Product Owner',
  TECHNICAL_LEAD: 'Technical Lead',
  MEMBER: 'Team Member',
};

export const personas: Persona[] = [
  {
    id: 'product-owner',
    name: 'Avery Demo',
    initials: 'AD',
    email: 'avery.demo@example.com',
    jobTitle: 'Product Owner',
    teamRole: 'PRODUCT_OWNER',
    isCsbc: true,
    csbcBranch: 'CSBC Branch A (placeholder)',
    teamIds: ['TM-000001'],
    summary: 'Owns products for a CSBC team.',
  },
  {
    id: 'technical-lead',
    name: 'Sam Sample',
    initials: 'SS',
    email: 'sam.sample@example.com',
    jobTitle: 'Technical Lead',
    teamRole: 'TECHNICAL_LEAD',
    isCsbc: true,
    csbcBranch: 'CSBC Branch B (placeholder)',
    teamIds: ['TM-000001', 'TM-000002'],
    summary: 'Technical lead on two teams.',
  },
  {
    id: 'ministry-user',
    name: 'Jordan Example',
    initials: 'JE',
    email: 'jordan.example@example.com',
    jobTitle: 'Business Analyst',
    teamRole: 'MEMBER',
    isCsbc: false,
    ministry: 'HLTH',
    teamIds: ['TM-000003'],
    summary: 'Ministry (non-CSBC) team member.',
  },
];

export function findPersona(id: string | null | undefined) {
  return personas.find((persona) => persona.id === id);
}
