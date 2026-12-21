import _compact from 'lodash-es/compact';
import _trim from 'lodash-es/trim';
import _uniq from 'lodash-es/uniq';
import { NextRequest, NextResponse } from 'next/server';
import { Session, PermissionsKey } from 'next-auth';
import { getServerSession } from 'next-auth/next';
import { z, TypeOf, ZodType } from 'zod';
import { AUTH_SERVER_URL, AUTH_RELM } from '@/config';
import { GlobalRole, TEAM_SA_PREFIX, USER_SA_PREFIX } from '@/constants';
import { authOptions, generateSession } from '@/core/auth-options';
import { findUser } from '@/services/keycloak/app-realm';
import { checkArrayStringCondition, parseQueryString } from '@/utils/js';
import { verifyKeycloakJwtTokenSafe } from '@/utils/node';
import { logger } from './logging';
import { BadRequestResponse, UnauthorizedResponse, InternalServerErrorResponse } from './responses';

interface HandlerProps<TPathParams, TQueryParams, TBody> {
  roles?: string[];
  permissions?: PermissionsKey[];
  validations?: {
    pathParams?: TPathParams;
    queryParams?: TQueryParams;
    body?: TBody;
  };
  keycloakOauth2?: {
    authUrl?: string;
    realm?: string;
    clientId?: string;
    requiredClaims?: string[];
  };
  useServiceAccount?: boolean;
}

interface RouteProps<TPathParams, TQueryParams, TBody> {
  session: Session;
  pathParams: TPathParams;
  queryParams: TQueryParams;
  body: TBody;
  headers: Headers;
  jwtData: any;
}

function createApiHandler<
  TPathParams extends ZodType<any, any> = ZodType<z.ZodTypeAny>,
  TQueryParams extends ZodType<any, any> = ZodType<z.ZodTypeAny>,
  TBody extends ZodType<any, any> = ZodType<z.ZodTypeAny>,
>({
  roles,
  permissions,
  validations,
  keycloakOauth2,
  useServiceAccount,
}: HandlerProps<TPathParams, TQueryParams, TBody>) {
  return function apiHandler(
    fn: (
      props: RouteProps<TypeOf<TPathParams>, TypeOf<TQueryParams>, TypeOf<TBody>>,
    ) => Promise<NextResponse<unknown> | Response>,
  ) {
    return async function (req: NextRequest, context: any) {
      const { params: paramsProm } = context ?? {};
      const params = (paramsProm && (await paramsProm)) ?? {};
      let pathParams: TypeOf<TPathParams> = {} as TypeOf<TPathParams>;
      let queryParams: TypeOf<TQueryParams> = {} as TypeOf<TQueryParams>;
      let body: TypeOf<TBody> = {} as TypeOf<TBody>;
      try {
        let session = await getServerSession(authOptions);
        let jwtData!: any;

        if (session?.requiresRelogin) {
          return UnauthorizedResponse('session requires relogin');
        }

        const needsServiceAccount = !session && useServiceAccount && !keycloakOauth2;
        if (keycloakOauth2 || needsServiceAccount) {
          const bearerToken = req.headers.get('authorization');
          if (!bearerToken) return UnauthorizedResponse();

          jwtData = await verifyKeycloakJwtTokenSafe({
            jwtToken: bearerToken,
            authUrl: keycloakOauth2?.authUrl ?? AUTH_SERVER_URL,
            realm: keycloakOauth2?.realm ?? AUTH_RELM,
            authorizedPresenter: keycloakOauth2?.clientId,
            requiredClaims: keycloakOauth2 ? keycloakOauth2.requiredClaims : ['service_account_type'],
          });

          if (!jwtData) return UnauthorizedResponse('token verification failed: missing or invalid claims');
        }

        if (needsServiceAccount) {
          const saType = jwtData.service_account_type;

          if (saType === 'user') {
            if (typeof jwtData.azp !== 'string' || !jwtData.azp.startsWith(USER_SA_PREFIX)) {
              return UnauthorizedResponse('invalid service account client');
            }

            const kcUserId = jwtData['kc-userid'];
            if (typeof kcUserId !== 'string' || !kcUserId.trim())
              return UnauthorizedResponse("token missing required 'kc-userid' claim");

            const kcUser = await findUser(kcUserId);

            if (kcUser?.enabled !== true) {
              return UnauthorizedResponse('keycloak user not found or disabled');
            }

            const rawGuid = kcUser.attributes?.idir_guid;
            const idirGuid = Array.isArray(rawGuid) ? rawGuid[0] : rawGuid;
            if (typeof idirGuid !== 'string' || !idirGuid.trim())
              return UnauthorizedResponse('missing service account owner');

            session = await generateSession({
              session: {} as Session,
              token: {
                idirGuid,
                email: kcUser.email,
              },
              userSession: {
                roles: kcUser.authRoleNames.concat(GlobalRole.ServiceAccount),
                idirGuid,
                teams: [],
                sub: kcUserId,
                accessToken: '',
                refreshToken: '',
                idToken: '',
              },
            });
            if (session.requiresRelogin || jwtData.azp !== `${USER_SA_PREFIX}${session.user.id}`) {
              return UnauthorizedResponse('invalid service account owner');
            }
          } else if (saType === 'team') {
            if (
              typeof jwtData.azp !== 'string' ||
              !jwtData.azp.startsWith(TEAM_SA_PREFIX) ||
              !jwtData.azp.slice(TEAM_SA_PREFIX.length).trim()
            ) {
              return UnauthorizedResponse('invalid service account client');
            }

            const rolesStr = typeof jwtData.roles === 'string' ? jwtData.roles : '';
            const rolesArr: string[] = _uniq(_compact(rolesStr.split(',').map(_trim)));

            session = await generateSession({
              session: {} as Session,
              token: {
                email: '',
              },
              userSession: {
                roles: rolesArr.concat(GlobalRole.ServiceAccount),
                idirGuid: '',
                teams: [],
                sub: '',
                accessToken: '',
                refreshToken: '',
                idToken: '',
              },
            });
          } else {
            return UnauthorizedResponse('invalid service account type');
          }
        }

        if (!session) session = await generateSession({ session: {} as Session });

        // Validate user roles
        if (roles && roles.length > 0) {
          const allowed = checkArrayStringCondition(roles, session.roles);
          if (!allowed) {
            return UnauthorizedResponse('not allowed to perform the task');
          }
        }

        // Validate user permissions
        if (permissions && permissions.length > 0) {
          const allowed = permissions.some(
            (permKey) => session.permissions[permKey as keyof typeof session.permissions],
          );
          if (!allowed) {
            return UnauthorizedResponse('not allowed to perform the task');
          }
        }

        // Parse & validate path params
        if (validations?.pathParams) {
          const parsed = validations.pathParams.safeParse(params);
          if (!parsed.success) {
            return BadRequestResponse(parsed.error);
          }

          pathParams = parsed.data;
        }

        // Parse & validate query params
        if (validations?.queryParams) {
          const query = parseQueryString(req.nextUrl.search);
          const parsed = validations.queryParams.safeParse(query);
          if (!parsed.success) {
            return BadRequestResponse(parsed.error);
          }

          queryParams = parsed.data;
        }

        // Parse & validate request data
        if (validations?.body) {
          let json;
          let failed = false;
          try {
            json = await req.json();
          } catch {
            failed = true;
          }

          if (failed) {
            return BadRequestResponse('invalid request data');
          }

          const parsed = validations.body.safeParse(json);
          if (!parsed.success) {
            return BadRequestResponse(parsed.error);
          }

          body = parsed.data;
        }

        return await fn({ session, pathParams, queryParams, body, headers: req.headers, jwtData });
      } catch (error) {
        logger.error('apiHandler:', error);
        return InternalServerErrorResponse(String(error));
      }
    };
  };
}

export default createApiHandler;
