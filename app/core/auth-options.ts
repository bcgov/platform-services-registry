import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { addMinutes } from 'date-fns';
import jwt from 'jsonwebtoken';
import _forEach from 'lodash-es/forEach';
import _get from 'lodash-es/get';
import _uniq from 'lodash-es/uniq';
import { Account, AuthOptions, Session, User, SessionKeys, Permissions, SessionTeam } from 'next-auth';
import { JWT } from 'next-auth/jwt';
import KeycloakProvider, { KeycloakProfile } from 'next-auth/providers/keycloak';
import { IS_PROD, AUTH_SERVER_URL, AUTH_RELM, AUTH_RESOURCE, AUTH_SECRET, USER_TOKEN_REFRESH_INTERVAL } from '@/config';
import { TEAM_SA_PREFIX, GlobalRole, RoleToSessionProp, sessionRolePropKeys } from '@/constants';
import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { EventType, Organization, Prisma, TaskStatus, UserSession } from '@/prisma/client';
import { createEvent } from '@/services/db';
import { upsertUser } from '@/services/db/user';

interface DecodedToken {
  resource_access?: Record<string, { roles: string[] }>;
  idir_guid?: string;
  sub: string;
}

type KeycloakProfileWithIdir = KeycloakProfile & { idir_guid?: string };

// Refresh this long before Keycloak's access token expires.
const REFRESH_BEFORE_EXPIRY_MS = 60_000;
// After a temporary refresh failure, retry this soon (but never after the token expires).
const REFRESH_RETRY_MS = 30_000;
// How long one request may hold a refresh; longer than the 10-second Keycloak request timeout.
const REFRESH_LEASE_MS = 15_000;
// How long a request waits for another request's in-flight refresh of an expired token.
const REFRESH_WAIT_MS = 12_000;
const REFRESH_POLL_MS = 250;

function accessTokenExpiry(accessToken: string) {
  const decoded = jwt.decode(accessToken) as { exp?: unknown } | null;
  return typeof decoded?.exp === 'number' ? new Date(decoded.exp * 1000) : null;
}

// Whether the last access token Keycloak issued for this session has not yet expired.
function isAccessTokenUnexpired(accessToken: string) {
  const expiry = accessTokenExpiry(accessToken);
  return expiry !== null && expiry.getTime() > Date.now();
}

function earliest(...dates: Date[]) {
  return new Date(Math.min(...dates.map((date) => date.getTime())));
}

function nextRefreshTime(accessToken: string) {
  const now = new Date();
  const regular = addMinutes(now, USER_TOKEN_REFRESH_INTERVAL);
  const expiry = accessTokenExpiry(accessToken);
  if (!expiry) return regular;
  const beforeExpiry = new Date(Math.max(now.getTime(), expiry.getTime() - REFRESH_BEFORE_EXPIRY_MS));
  return earliest(regular, beforeExpiry);
}

function getSessionData(tokens: { access_token?: string; refresh_token?: string; id_token?: string }) {
  const { access_token, refresh_token = '', id_token = '' } = tokens;

  if (typeof access_token !== 'string') return null;
  // Only called with tokens obtained directly from Keycloak by NextAuth or the refresh exchange.
  const decodedToken = jwt.decode(access_token) as DecodedToken | null;
  if (typeof decodedToken?.idir_guid !== 'string' || !decodedToken.idir_guid || !decodedToken.sub) return null;
  const { resource_access = {}, sub, idir_guid } = decodedToken;
  const roles = _get(resource_access, `${AUTH_RESOURCE}.roles`, []) as string[];
  const teams: SessionTeam[] = [];

  _forEach(resource_access, (val, key) => {
    if (key.startsWith(TEAM_SA_PREFIX)) {
      teams.push({ clientId: key, roles: val.roles });
    }
  });

  const nextTokenRefreshTime = nextRefreshTime(access_token);

  return {
    idirGuid: idir_guid,
    nextTokenRefreshTime,
    roles,
    sub,
    teams,
    accessToken: access_token,
    refreshToken: refresh_token,
    idToken: id_token,
  };
}

// Legacy MongoDB sessions and cookies have no version until their first revocation.
function sessionFilter(idirGuid: string, sessionVersion?: string) {
  return sessionVersion
    ? { idirGuid, sessionVersion }
    : { idirGuid, OR: [{ sessionVersion: null }, { sessionVersion: { isSet: false } }] };
}

function revokedSession() {
  return {
    sessionVersion: randomUUID(),
    nextTokenRefreshTime: new Date(),
    roles: [],
    teams: [],
    accessToken: '',
    refreshToken: '',
    idToken: '',
    sub: '',
  };
}

type SessionData = NonNullable<ReturnType<typeof getSessionData>>;

type RefreshResult =
  | { status: 'refreshed'; data: SessionData }
  // Keycloak rejected the refresh token, or returned tokens without a valid identity.
  | { status: 'invalid' }
  // Keycloak could not be reached or failed; the refresh token may still be valid.
  | { status: 'unavailable' };

async function refreshSession(current: UserSession): Promise<RefreshResult> {
  if (!current.refreshToken) return { status: 'invalid' };
  const tokenEndpoint = `${AUTH_SERVER_URL}/realms/${AUTH_RELM}/protocol/openid-connect/token`;
  const params = new URLSearchParams({
    client_id: AUTH_RESOURCE,
    client_secret: AUTH_SECRET,
    grant_type: 'refresh_token',
    refresh_token: current.refreshToken,
  });

  try {
    const response = await axios.post(tokenEndpoint, params, {
      timeout: 10000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });

    // Keycloak may omit unchanged refresh and ID tokens.
    const data = getSessionData({ refresh_token: current.refreshToken, id_token: current.idToken, ...response.data });
    return data ? { status: 'refreshed', data } : { status: 'invalid' };
  } catch (error) {
    // invalid_grant covers expired, revoked or ended sessions and disabled users.
    if (axios.isAxiosError(error) && error.response?.status === 400 && error.response.data?.error === 'invalid_grant') {
      return { status: 'invalid' };
    }
    logger.warn('Keycloak token refresh unavailable', {
      status: axios.isAxiosError(error) ? error.response?.status : undefined,
    });
    return { status: 'unavailable' };
  }
}

function nextSessionState(current: UserSession, result: RefreshResult) {
  if (result.status === 'refreshed') {
    const { data } = result;
    return data.idirGuid === current.idirGuid && data.sub === current.sub ? data : revokedSession();
  }
  // Keep the session through a temporary failure only while Keycloak's own access token is valid.
  if (result.status === 'unavailable' && isAccessTokenUnexpired(current.accessToken)) {
    const retry = new Date(Date.now() + REFRESH_RETRY_MS);
    return { nextTokenRefreshTime: earliest(retry, accessTokenExpiry(current.accessToken)!) };
  }
  return revokedSession();
}

async function getUserSessionToRefresh(idirGuid: string, sessionVersion?: string) {
  try {
    const now = new Date();
    const userSession = await prisma.userSession.update({
      where: {
        ...sessionFilter(idirGuid, sessionVersion),
        accessToken: { not: '' },
        nextTokenRefreshTime: { lt: now },
      },
      data: {
        nextTokenRefreshTime: new Date(now.getTime() + REFRESH_LEASE_MS),
      },
    });

    return userSession;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
    throw error;
  }
}

async function refreshClaimedSession(current: UserSession, sessionVersion?: string) {
  const result = await refreshSession(current);
  // A sign-out or a new login may have replaced these credentials during the network request.
  await prisma.userSession.updateMany({
    where: {
      ...sessionFilter(current.idirGuid, sessionVersion),
      id: current.id,
      refreshToken: current.refreshToken,
      nextTokenRefreshTime: current.nextTokenRefreshTime,
    },
    data: nextSessionState(current, result),
  });
}

// Refresh the session when it is due. If another request is already refreshing an expired
// access token, wait briefly for it so concurrent requests don't see the session as expired.
async function refreshOrAwaitSession(idirGuid: string, sessionVersion?: string) {
  const deadline = Date.now() + REFRESH_WAIT_MS;
  for (;;) {
    const current = await getUserSessionToRefresh(idirGuid, sessionVersion);
    if (current) return refreshClaimedSession(current, sessionVersion);

    const stored = await prisma.userSession.findFirst({
      where: sessionFilter(idirGuid, sessionVersion),
      select: { accessToken: true, nextTokenRefreshTime: true },
    });
    if (!stored?.accessToken || isAccessTokenUnexpired(stored.accessToken)) return;
    // Only wait while a refresh lease is held; otherwise the expired session stays rejected.
    const leaseHeld = stored.nextTokenRefreshTime.getTime() <= Date.now() + REFRESH_LEASE_MS;
    if (!leaseHeld || Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, REFRESH_POLL_MS));
  }
}

export async function generateSession({
  session,
  token,
  userSession: userSessionOverride,
}: {
  session: Session;
  token?: JWT;
  userSession?: Omit<UserSession, 'id' | 'nextTokenRefreshTime' | 'sessionVersion'> & { nextTokenRefreshTime?: Date };
}) {
  sessionRolePropKeys.forEach((key: SessionKeys) => {
    // @ts-ignore: Ignore TypeScript error for dynamic property assignment
    session[key] = false;
  });
  // Copy to avoid mutating the caller's array when roles are appended below.
  session.roles = [...(userSessionOverride?.roles || [])];
  session.ministries = {
    editor: [],
    reader: [],
  };
  session.organizationIds = {
    editor: [],
    reader: [],
  };

  session.user = {
    id: '',
    name: '',
    email: '',
    image: '',
    idirGuid: '',
  };

  session.tasks = [];
  session.requiresRelogin = false;
  session.teams = [];
  session.userId = null;
  session.userEmail = null;
  session.idToken = '';
  session.kcUserId = '';

  if (token?.idirGuid) {
    const [user, userSession] = await Promise.all([
      prisma.user.findFirst({
        where: { idirGuid: token.idirGuid },
        select: { id: true, email: true, image: true, idirGuid: true },
      }),
      userSessionOverride ??
        prisma.userSession.findFirst({
          where: sessionFilter(token.idirGuid, token.sessionVersion),
        }),
    ]);

    // Browser sessions are only valid while Keycloak's access token is; explicit overrides
    // (service accounts) carry no Keycloak access token.
    if (!user || !userSession || (!userSessionOverride && !isAccessTokenUnexpired(userSession.accessToken))) {
      session.roles = [];
      session.requiresRelogin = true;
    } else {
      session.idToken = userSession.idToken;
      session.kcUserId = userSession.sub;
      session.roles = [...userSession.roles, GlobalRole.User];
      session.teams = userSession.teams;
      session.nextTokenRefreshTime = userSession.nextTokenRefreshTime;
      session.user = {
        id: user.id,
        email: user.email,
        image: user.image,
        idirGuid: user.idirGuid,
        name: token.name ?? '',
      };
      session.userId = user.id;
      session.userEmail = user.email;
    }
  } else if (!userSessionOverride && token) {
    session.requiresRelogin = true;
  }

  session.roles = [..._uniq(session.roles)];

  let organizations: Organization[] = [];
  if (session.roles.some((role) => role.startsWith('ministry-'))) {
    organizations = await prisma.organization.findMany();
  }

  session.roles.forEach((role) => {
    const roleKey = RoleToSessionProp[role as GlobalRole];
    if (roleKey && roleKey in session) {
      // @ts-ignore: Ignore TypeScript error for dynamic property assignment
      session[roleKey] = true;
      return;
    }

    const regexPattern = /^ministry-(\w+)-(.+)$/;
    const match = regexPattern.exec(role);
    if (match) {
      const ministryCode = match[1].toUpperCase();
      const ministryRole = match[2];
      if (!Array.isArray(session.ministries[ministryRole])) {
        session.ministries[ministryRole] = [];
        session.organizationIds[ministryRole] = [];
      }

      session.ministries[ministryRole].push(ministryCode);

      const organization = organizations.find((org) => org.code === ministryCode);
      if (organization) {
        session.organizationIds[ministryRole].push(organization.id);
      }
    }
  });

  session.previews = {
    security: !IS_PROD,
    apiAccount: !IS_PROD,
    costRecovery: !IS_PROD,
    publicCloudFinance: !IS_PROD,
    gpu: !IS_PROD,
  };

  session.permissions = {
    // Private Products
    createPrivateCloudProducts: session.isAdmin || session.isPrivateAdmin,
    viewAllPrivateCloudProducts:
      session.isAdmin ||
      session.isEditor ||
      session.isReader ||
      session.isPrivateAdmin ||
      session.isPrivateEditor ||
      session.isPrivateReader ||
      session.isPrivateReviewer,

    viewAllPrivateCloudProductsHistory: session.isAdmin || session.isPrivateAdmin,

    editAllPrivateCloudProducts:
      session.isAdmin || session.isEditor || session.isPrivateAdmin || session.isPrivateEditor,
    deleteAllPrivateCloudProducts:
      session.isAdmin || session.isEditor || session.isPrivateAdmin || session.isPrivateEditor,
    reviewAllPrivateCloudRequests: session.isAdmin || session.isPrivateAdmin || session.isPrivateReviewer,

    createPrivateCloudProductsAsAssignee: session.isUser,
    viewAssignedPrivateCloudProducts: session.isUser,
    editAssignedPrivateCloudProducts: session.isUser,
    deleteAssignedPrivateCloudProducts: session.isUser,

    editPrivateProductWebhook: session.isAdmin || session.isEditor || session.isPrivateAdmin || session.isPrivateEditor,
    viewPrivateProductWebhook:
      session.isAdmin ||
      session.isEditor ||
      session.isReader ||
      session.isPrivateAdmin ||
      session.isPrivateEditor ||
      session.isPrivateReader,

    // Public Products
    createPublicCloudProducts: session.isAdmin || session.isPublicAdmin,
    viewAllPublicCloudProducts:
      session.isAdmin ||
      session.isEditor ||
      session.isReader ||
      session.isPublicAdmin ||
      session.isPublicEditor ||
      session.isPublicReader ||
      session.isBillingReviewer ||
      session.isBillingManager ||
      session.isBillingReader ||
      session.isPublicReviewer,

    viewAllPublicCloudProductsHistory: session.isAdmin || session.isPublicAdmin,

    editAllPublicCloudProducts: session.isAdmin || session.isEditor || session.isPublicAdmin || session.isPublicEditor,
    deleteAllPublicCloudProducts:
      session.isAdmin || session.isEditor || session.isPublicAdmin || session.isPublicEditor,
    reviewAllPublicCloudRequests: session.isAdmin || session.isPublicAdmin || session.isPublicReviewer,

    createPrivateProductComments: session.isAdmin || session.isPrivateAdmin,
    viewAllPrivateProductComments: session.isAdmin || session.isPrivateAdmin,
    editAllPrivateProductComments: session.isAdmin || session.isPrivateAdmin,
    deleteAllPrivateProductComments: session.isAdmin || session.isPrivateAdmin,

    createPublicProductComments: session.isAdmin || session.isPublicAdmin,
    viewAllPublicProductComments: session.isAdmin || session.isPublicAdmin,
    editAllPublicProductComments: session.isAdmin || session.isPublicAdmin,
    deleteAllPublicProductComments: session.isAdmin || session.isPublicAdmin,

    createPublicCloudProductsAsAssignee: session.isUser,
    viewAssignedPublicCloudProducts: session.isUser,
    editAssignedPublicCloudProducts: session.isUser,
    deleteAssignedPublicCloudProducts: session.isUser,

    viewZapscanResults: session.isAdmin || session.isAnalyzer,
    viewSonarscanResults: session.isAdmin || session.isAnalyzer,
    viewGeneralAnalytics: session.isAdmin || session.isAnalyzer,
    viewPublicAnalytics: session.isAdmin || session.isAnalyzer || session.isPublicAnalyzer,
    viewPrivateAnalytics: session.isAdmin || session.isAnalyzer || session.isPrivateAnalyzer,
    reviewPublicCloudBilling: session.isAdmin || session.isBillingReviewer,

    viewPublicCloudBilling:
      session.isAdmin ||
      session.isPublicAdmin ||
      session.isPublicReviewer ||
      session.isBillingReviewer ||
      session.isBillingManager ||
      session.isBillingReader,

    viewPublicCloudForecast: session.isAdmin || session.isPublicAdmin,

    // Public Cloud TCO showback (central cost). Also needs the publicCloudFinance preview.
    managePublicCloudCentralCost: session.isAdmin || session.isPublicAdmin || session.isFinanceManager,
    viewPublicCloudCentralCost:
      session.isAdmin ||
      session.isPublicAdmin ||
      session.isFinanceManager ||
      session.isBillingReviewer ||
      session.isBillingManager ||
      session.isBillingReader,

    viewPrivateCloudBilling:
      session.isAdmin || session.isBillingManager || session.isBillingReader || session.isFinanceManager,

    downloadPublicCloudBillingMou:
      session.isAdmin ||
      session.isPublicAdmin ||
      session.isBillingReviewer ||
      session.isBillingManager ||
      session.isBillingReader,

    viewUsers: session.isAdmin || session.isUserReader,
    viewEvents: session.isAdmin || session.isEventReader,
    viewTasks: session.isAdmin || session.isTaskReader,
    viewPrivateCloudUnitPrices:
      session.isAdmin || session.isPrivateAdmin || session.isPrivateEditor || session.isPrivateReader,
    managePrivateCloudUnitPrices: session.isAdmin || session.isFinanceManager,
    sendTaskEmails: session.isAdmin || session.isBillingReviewer || session.isBillingManager || session.isBillingReader,
    editUsers: session.isAdmin,
    editUserRoles: session.isAdmin,
    editUserOnboardingDate: session.isPrivateReviewer,

    cancelPrivateCloudRequest: session.isUser,
    cancelPublicCloudRequest: session.isPublicAdmin,

    viewOrganizations: session.isUser,
    manageOrganizations: session.isAdmin || session.isPrivateAdmin,

    viewTeams: session.isUser,
    manageTeams: session.isAdmin || session.isPrivateAdmin || session.isPublicAdmin,
  };

  session.permissionList = Object.keys(session.permissions).filter(
    (key) => session.permissions[key as keyof Permissions],
  );

  if (session.user.id) {
    session.tasks = await prisma.task.findMany({
      where: {
        OR: [
          { userIds: { has: session.user.id } },
          { roles: { hasSome: session.roles } },
          { permissions: { hasSome: session.permissionList } },
        ],
        status: {
          in: [TaskStatus.ASSIGNED, TaskStatus.STARTED],
        },
      },
      include: {
        startedByUser: {
          select: {
            id: true,
            email: true,
          },
        },
      },
    });
  }
  return session;
}

export const authOptions: AuthOptions = {
  providers: [
    // See https://github.com/nextauthjs/next-auth/blob/93e108763f434a4fd33c74ed79d17d7368dfd27b/packages/next-auth/src/providers/keycloak.ts#L27
    KeycloakProvider({
      clientId: AUTH_RESOURCE!,
      clientSecret: AUTH_SECRET!,
      issuer: `${AUTH_SERVER_URL}/realms/${AUTH_RELM}`,
    }),
  ],
  session: {
    strategy: 'jwt',
    /**
     * Relative time from now in seconds when to expire the session
     * @default 2592000 // 30 days
     */
    maxAge: 86400, // 1 day
    /**
     * How often the session should be updated in seconds.
     * If set to `0`, session is updated every time.
     * @default 86400 // 1 day
     */
    updateAge: 3600, // 1 hour
  },
  secret: AUTH_SECRET,
  callbacks: {
    async signIn({ user, account, profile }) {
      const { name, given_name, family_name, email, idir_guid } = profile as KeycloakProfileWithIdir;

      if (!email || !idir_guid) {
        const missingField = !email ? 'email' : 'idirGuid';
        logger.info(`Login blocked: Missing ${missingField} for user ${name}`);
        return false;
      }

      const loweremail = email.toLowerCase();

      const lastSeen = new Date();

      const upsertedUser = await upsertUser(idir_guid, { lastSeen });
      if (!upsertedUser) {
        const data = {
          providerUserId: '',
          firstName: given_name,
          lastName: family_name,
          email: loweremail,
          ministry: '',
          idir: '',
          idirGuid: idir_guid,
          upn: '',
          image: '',
          officeLocation: '',
          jobTitle: '',
          lastSeen,
        };
        await prisma.user.upsert({
          where: { idirGuid: idir_guid },
          update: data,
          create: data,
        });
      }

      return true;
    },
    async jwt({ token, account }: { token: JWT; account: Account | null }) {
      if (account) {
        const data = getSessionData(account);
        if (!data) throw new Error('Missing identity in Keycloak access token');
        const session = await prisma.userSession.upsert({
          where: { idirGuid: data.idirGuid },
          create: { ...data, sessionVersion: randomUUID() },
          update: data,
        });
        token.idirGuid = session.idirGuid;
        token.sessionVersion = session.sessionVersion ?? undefined;
        return token;
      }

      if (!token.idirGuid) return token;

      await refreshOrAwaitSession(token.idirGuid, token.sessionVersion);
      return token;
    },
    session: generateSession.bind(this),
  },
  events: {
    async signIn({ user, account }: { user: User; account: Account | null }) {
      if (!user?.idirGuid) return;

      const loggedInUser = await prisma.user.findUnique({
        where: { idirGuid: user.idirGuid },
        select: { id: true },
      });

      if (!loggedInUser) return;

      await createEvent(EventType.LOGIN, loggedInUser.id);
    },
    async signOut({ session, token }: { session: Session; token: JWT }) {
      if (!token?.idirGuid) return;

      const { count } = await prisma.userSession.updateMany({
        where: sessionFilter(token.idirGuid, token.sessionVersion),
        data: revokedSession(),
      });
      if (!count) return;

      const loggedInUser = await prisma.user.findUnique({
        where: { idirGuid: token.idirGuid },
        select: { id: true },
      });

      if (!loggedInUser) return;

      await createEvent(EventType.LOGOUT, loggedInUser.id);
    },
    async session({ session, token }: { session: Session; token: JWT }) {
      if (!session.user.id) return;
      await prisma.user.update({ where: { id: session.user.id }, data: { lastSeen: new Date() } });
    },
  },
};
