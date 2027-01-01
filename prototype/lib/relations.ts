import type { Persona } from '@/lib/personas';
import type { PrototypeData, Product, Resource, Team, TeamMember } from '@/lib/types';

export function findMember(team: Team, role: TeamMember['role']) {
  return team.members.find((member) => member.role === role) ?? null;
}

// A persona's teams: those listed in personas.ts plus any team that has them as a member.
export function getMyTeamIds(data: PrototypeData, persona: Persona | null) {
  if (!persona) return new Set<string>();
  const email = persona.email.toLowerCase();
  const ids = new Set(persona.teamIds);
  for (const team of data.teams) {
    if (team.members.some((member) => member.email.toLowerCase() === email)) ids.add(team.id);
  }
  return ids;
}

export function getMyProducts(data: PrototypeData, persona: Persona | null) {
  const teamIds = getMyTeamIds(data, persona);
  return data.products.filter((product) => product.teamIds.some((id) => teamIds.has(id)));
}

export function productsForTeam(data: PrototypeData, teamId: string) {
  return data.products.filter((product) => product.teamIds.includes(teamId));
}

export function productsForResource(data: PrototypeData, resourceId: string) {
  return data.products.flatMap((product) => {
    const link = product.resourceLinks.find((item) => item.resourceId === resourceId);
    return link ? [{ product, allocationPercent: link.allocationPercent }] : [];
  });
}

export function productsForService(data: PrototypeData, serviceId: string) {
  return data.products.filter((product) => product.csbcServiceIds.includes(serviceId));
}

export function totalAssigned(data: PrototypeData, resource: Resource) {
  return productsForResource(data, resource.id).reduce(
    (sum, { allocationPercent }) => sum + (allocationPercent ?? 0),
    0,
  );
}

export type AssignmentStatus =
  | { state: 'complete'; total: number }
  | { state: 'under'; total: number; unassigned: number }
  | { state: 'over'; total: number };

// On-prem server assignments must total exactly 100% across all linked products.
export function assignmentStatus(data: PrototypeData, resource: Resource): AssignmentStatus {
  const total = totalAssigned(data, resource);
  if (total === 100) return { state: 'complete', total };
  if (total < 100) return { state: 'under', total, unassigned: 100 - total };
  return { state: 'over', total };
}

// Existing OpenShift, AWS and Azure resources use their licence plate as the resource ID.
export function usesLicencePlateAsId(resource: Resource) {
  return resource.type === 'OPENSHIFT' || resource.type === 'AWS' || resource.type === 'AZURE';
}

export function teamNames(data: PrototypeData, product: Product) {
  return product.teamIds.map((id) => data.teams.find((team) => team.id === id)?.name ?? id);
}
