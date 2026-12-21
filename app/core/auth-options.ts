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
import { EventType, Organization, TaskStatus, UserSession } from '@/prisma/client';
import { createEvent } from '@/services/db';
import { upsertUser } from '@/services/db/user';
interface DecodedToken {
  resource_access?: Record<string, { roles: string[] }>;
  idir_guid?: string;
  email: string;
  sub: string;
}
type KeycloakProfileWithIdir = KeycloakProfile & { idir_guid?: string };
async function updateUserSession(tokens?: { access_token?: string; refresh_token?: string; id_token?: string }) {
  const { access_token = '', refresh_token = '', id_token = '' } = tokens ?? {};

  const decodedToken = jwt.decode(access_token) as DecodedToken;
  const { resource_access = {}, sub = '', email = '', idir_guid = '' } = decodedToken || {};
  const roles = _get(resource_access, `${AUTH_RESOURCE}.roles`, []) as string[];
  const teams: SessionTeam[] = [];

  _forEach(resource_access, (val, key) => {
    if (key.startsWith(TEAM_SA_PREFIX)) {
      teams.push({ clientId: key, roles: val.roles });
    }
  });

  const nextTokenRefreshTime = addMinutes(new Date(), USER_TOKEN_REFRESH_INTERVAL);

  const userSessionData = {
    idirGuid: idir_guid,
    nextTokenRefreshTime,
    roles,
    sub,
    teams,
    accessToken: access_token,
    refreshToken: refresh_token,
    idToken: id_token,
  };

  const userSession = await prisma.userSession.upsert({
    where: { idirGuid: userSessionData.idirGuid },
    create: userSessionData,
    update: userSessionData,
  });

  return userSession;
}

async function endUserSession(idirGuid: string) {
  const nextTokenRefreshTime = new Date();

  const userSessionData = {
    idirGuid: idirGuid,
    nextTokenRefreshTime,
    roles: [],
    teams: [],
    accessToken: '',
    refreshToken: '',
  };

  const userSession = await prisma.userSession.upsert({
    where: { idirGuid: idirGuid },
    create: { ...userSessionData, sub: '', idToken: '' },
    update: userSessionData,
  });

  return userSession;
}

async function getNewTokens(refreshToken: string) {
  const tokenEndpoint = `${AUTH_SERVER_URL}/realms/${AUTH_RELM}/protocol/openid-connect/token`;
  const params = new URLSearchParams({
    client_id: AUTH_RESOURCE,
    client_secret: AUTH_SECRET,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  try {
    const response = await axios.post(tokenEndpoint, params, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });

    return response.data;
  } catch (error) {
    return null;
  }
}

async function getUserSessionToRefresh(idirGuid: string) {
  try {
    const now = new Date();
    const userSession = await prisma.userSession.update({
      where: {
        idirGuid: idirGuid,
        nextTokenRefreshTime: { lt: now },
      },
      data: {
        nextTokenRefreshTime: addMinutes(now, USER_TOKEN_REFRESH_INTERVAL),
      },
    });

    return userSession;
  } catch {
    return null;
  }
}

export async function generateSession({
  session,
  token,
  userSession: userSessionOverride,
}: {
  session: Session;
  token?: JWT;
  userSession?: Omit<UserSession, 'id' | 'nextTokenRefreshTime'> & { nextTokenRefreshTime?: Date };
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

  if (token?.idirGuid) {
    const [user, userSession] = await Promise.all([
      prisma.user.findFirst({
        where: { idirGuid: token.idirGuid },
        select: { id: true, email: true, image: true, idirGuid: true },
      }),
      userSessionOverride ??
        prisma.userSession.findFirst({
          where: { idirGuid: token.idirGuid },
        }),
    ]);

    const isInvalidDbSession = !userSessionOverride && (!userSession || !userSession.accessToken);

    if (isInvalidDbSession) {
      session.idToken = '';
      session.kcUserId = '';
      session.roles = [];
      session.teams = [];
      session.userId = null;
      session.userEmail = null;
      session.requiresRelogin = true;
    } else {
      if (userSession) {
        session.user.idirGuid = userSession.idirGuid;
        session.idToken = userSession.idToken;
        session.kcUserId = userSession.sub;
        // Copy to avoid mutating the caller's array when roles are appended below.
        session.roles = [...userSession.roles];
        session.teams = userSession.teams;
        session.requiresRelogin = false;
        session.nextTokenRefreshTime = userSession.nextTokenRefreshTime;
      }

      if (user) {
        session.user.id = user.id;
        session.user.email = user.email;
        session.user.image = user.image;
        session.user.idirGuid = user.idirGuid;
        session.userId = user.id;
        session.userEmail = user.email;
        session.roles.push(GlobalRole.User);
      }

      session.user.name = token.name ?? '';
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
        const updatedSession = await updateUserSession(account);
        if (updatedSession.idirGuid) token.idirGuid = updatedSession.idirGuid;
        return token;
      }

      if (!token.idirGuid) {
        return token;
      }

      const userSessToRefresh = await getUserSessionToRefresh(token.idirGuid);
      if (userSessToRefresh) {
        const newTokens = userSessToRefresh.refreshToken ? await getNewTokens(userSessToRefresh.refreshToken) : null;
        if (newTokens) {
          const refreshedSession = await updateUserSession(newTokens);
          if (refreshedSession.idirGuid) token.idirGuid = refreshedSession.idirGuid;
        } else {
          await endUserSession(token.idirGuid);
        }
      }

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

      await endUserSession(token.idirGuid);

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
