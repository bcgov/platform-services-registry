export const SERVICE_ACCOUNT_DATA = {
  jwtData: null as Record<string, any> | null,

  user: null as {
    email: string;
    enabled?: boolean;
    authRoleNames: string[];
    attributes: { idir_user_guid?: string | string[] };
  } | null,

  team: null as { roles: string[] } | null,
};

export const DB_DATA = {
  organizations: [{ id: '', code: '', name: '', isAgMinistry: false }] as {
    id: string;
    code: string;
    name: string;
    isAgMinistry: boolean;
  }[],
};
