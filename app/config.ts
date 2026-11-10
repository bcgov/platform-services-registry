import { normalizeUrl, decodeEscapedNewlines } from '@/utils/js/string';

export const SECURE_HEADERS = process.env.SECURE_HEADERS || '';
export const LOG_LEVEL = process.env.LOG_LEVEL || 'debug';
export const NODE_ENV = process.env.NODE_ENV || '';
export const APP_ENV = process.env.APP_ENV || 'localdev';
export const IS_LOCAL = APP_ENV === 'localdev';
export const IS_DEV = APP_ENV === 'dev';
export const IS_TEST = APP_ENV === 'test';
export const IS_PROD = APP_ENV === 'prod';
export const EMAIL_PREFIX = IS_PROD ? '' : `[${process.env.APP_ENV}] `;
export const DEPLOYMENT_TAG = process.env.DEPLOYMENT_TAG || 'localdev';
export const BUILD_TIMESTAMP = process.env.BUILD_TIMESTAMP || new Date().toISOString();
export const LOG_DATABASE = process.env.LOG_DATABASE === 'true';
export const ENABLE_DELETION_CHECK = !['localdev', 'dev'].includes(APP_ENV);
export const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
export const POWER_BI_TEAM_METRICS_URL =
  process.env.POWER_BI_TEAM_METRICS_URL ||
  'https://app.powerbi.com/reportEmbed?reportId=15c3c401-8c88-4ed5-8c86-d932528bb39f&groupId=504fc8bb-87db-4d59-b170-ee7d168e3d27';
export const POWER_BI_CODE_QUALITY_URL =
  process.env.POWER_BI_CODE_QUALITY_URL ||
  'https://app.powerbi.com/reportEmbed?reportId=1d4f431b-b553-47d4-9dd9-ed981f6f6b16';

// Keycloak environments
export const AUTH_BASE_URL = process.env.AUTH_BASE_URL || 'http://localhost:8080';
export const AUTH_SERVER_URL = process.env.AUTH_SERVER_URL || 'http://localhost:8080';
export const AUTH_RELM = process.env.AUTH_RELM || 'platform-services';
export const AUTH_RESOURCE = process.env.AUTH_RESOURCE || 'pltsvc';
export const AUTH_SECRET = process.env.AUTH_SECRET || 'testsecret';
export const KEYCLOAK_ADMIN_CLIENT_ID = process.env.KEYCLOAK_ADMIN_CLIENT_ID || 'pltsvc-admin-cli';
export const KEYCLOAK_ADMIN_CLIENT_SECRET = process.env.KEYCLOAK_ADMIN_CLIENT_SECRET || 'testsecret';
export const USER_TOKEN_REFRESH_INTERVAL = Number(process.env.USER_TOKEN_REFRESH_INTERVAL || 3);
export const AWS_ROLES_BASE_URL = process.env.AWS_ROLES_BASE_URL || 'http://localhost:8080';
export const AWS_ROLES_REALM_NAME = process.env.AWS_ROLES_REALM_NAME || 'public-cloud';
export const AWS_ROLES_CLIENT_ID = process.env.AWS_ROLES_CLIENT_ID || 'roles';
export const AWS_ROLES_CLIENT_SECRET = process.env.AWS_ROLES_CLIENT_SECRET || 'testsecret';
export const AWS_ROLES_IDENTITY_PROVIDER = process.env.AWS_ROLES_IDENTITY_PROVIDER || 'azureidir';

export const CHES_TOKEN_URL =
  process.env.CHES_TOKEN_URL || 'http://localhost:8080/realms/platform-services/protocol/openid-connect/token';
export const CHES_API_URL = normalizeUrl(process.env.CHES_API_URL || 'http://localhost:3025');
export const CHES_CLIENT_ID = process.env.CHES_CLIENT_ID || 'pltsvc';
export const CHES_CLIENT_SECRET = process.env.CHES_CLIENT_SECRET || 'testsecret';
export const CLAB_SERVICE_ACCOUNT_TOKEN = process.env.CLAB_SERVICE_ACCOUNT_TOKEN || '';
export const KLAB_SERVICE_ACCOUNT_TOKEN = process.env.KLAB_SERVICE_ACCOUNT_TOKEN || '';
export const KLAB2_SERVICE_ACCOUNT_TOKEN = process.env.KLAB2_SERVICE_ACCOUNT_TOKEN || '';
export const GOLDDR_SERVICE_ACCOUNT_TOKEN = process.env.GOLDDR_SERVICE_ACCOUNT_TOKEN || '';
export const GOLD_SERVICE_ACCOUNT_TOKEN = process.env.GOLD_SERVICE_ACCOUNT_TOKEN || '';
export const SILVER_SERVICE_ACCOUNT_TOKEN = process.env.SILVER_SERVICE_ACCOUNT_TOKEN || '';
export const EMERALD_SERVICE_ACCOUNT_TOKEN = process.env.EMERALD_SERVICE_ACCOUNT_TOKEN || '';
export const CLAB_METRICS_READER_TOKEN = process.env.CLAB_METRICS_READER_TOKEN || '';
export const KLAB_METRICS_READER_TOKEN = process.env.KLAB_METRICS_READER_TOKEN || '';
export const KLAB2_METRICS_READER_TOKEN = process.env.KLAB2_METRICS_READER_TOKEN || '';
export const GOLDDR_METRICS_READER_TOKEN = process.env.GOLDDR_METRICS_READER_TOKEN || '';
export const GOLD_METRICS_READER_TOKEN = process.env.GOLD_METRICS_READER_TOKEN || '';
export const SILVER_METRICS_READER_TOKEN = process.env.SILVER_METRICS_READER_TOKEN || '';
export const EMERALD_METRICS_READER_TOKEN = process.env.EMERALD_METRICS_READER_TOKEN || '';
export const PRIVATE_NATS_HOST = process.env.PRIVATE_NATS_HOST || 'localhost';
export const PRIVATE_NATS_PORT = process.env.PRIVATE_NATS_PORT || '4222';
export const PUBLIC_NATS_HOST = process.env.PUBLIC_NATS_HOST || 'localhost';
export const PUBLIC_NATS_PORT = process.env.PUBLIC_NATS_PORT || '4222';

export const PRIVATE_NATS_URL = `${PRIVATE_NATS_HOST}:${PRIVATE_NATS_PORT}`;
export const PUBLIC_NATS_URL = `${PUBLIC_NATS_HOST}:${PUBLIC_NATS_PORT}`;

export const PRIVATE_NATS_USERNAME = process.env.PRIVATE_NATS_USERNAME;
export const PRIVATE_NATS_PASSWORD = process.env.PRIVATE_NATS_PASSWORD;

export const PUBLIC_NATS_USERNAME = process.env.PUBLIC_NATS_USERNAME;
export const PUBLIC_NATS_PASSWORD = process.env.PUBLIC_NATS_PASSWORD;

function validateNatsCredentials(name: string, username?: string, password?: string) {
  if (Boolean(username) !== Boolean(password)) {
    throw new Error(`${name} NATS username and password must both be provided`);
  }
}

validateNatsCredentials('Private Cloud', PRIVATE_NATS_USERNAME, PRIVATE_NATS_PASSWORD);
validateNatsCredentials('Public Cloud', PUBLIC_NATS_USERNAME, PUBLIC_NATS_PASSWORD);

export const MS_GRAPH_API_URL = process.env.MS_GRAPH_API_URL || 'https://graph.microsoft.com';
export const MS_GRAPH_API_TENANT_ID = process.env.MS_GRAPH_API_TENANT_ID || '';
export const MS_GRAPH_API_TOKEN_ENDPOINT =
  process.env.MS_GRAPH_API_TOKEN_ENDPOINT ||
  (MS_GRAPH_API_TENANT_ID
    ? `https://login.microsoftonline.com/${MS_GRAPH_API_TENANT_ID}/oauth2/v2.0/token`
    : 'https://localhost:8443/realms/platform-services/protocol/openid-connect/token');

export const MS_GRAPH_API_CLIENT_ID = process.env.MS_GRAPH_API_CLIENT_ID || AUTH_RESOURCE;
export const MS_GRAPH_API_CLIENT_SECRET = process.env.MS_GRAPH_API_CLIENT_SECRET || AUTH_SECRET;
export const MS_GRAPH_API_CLIENT_PRIVATE_KEY = decodeEscapedNewlines(process.env.MS_GRAPH_API_CLIENT_PRIVATE_KEY ?? '');
export const MS_GRAPH_API_CLIENT_CERTIFICATE = decodeEscapedNewlines(process.env.MS_GRAPH_API_CLIENT_CERTIFICATE ?? '');
export const MS_GRAPH_API_PROXY_URL = process.env.MS_GRAPH_API_PROXY_URL || 'http://localhost:8000';
export const USE_MS_GRAPH_API_PROXY = process.env.USE_MS_GRAPH_API_PROXY === 'true';

// Fabric / Power BI "app owns data" embedding via a service principal.
export const POWER_BI_API_URL = process.env.POWER_BI_API_URL || 'https://api.powerbi.com/v1.0/myorg';
export const FABRIC_TENANT_ID = process.env.FABRIC_TENANT_ID || '';
export const FABRIC_CLIENT_ID = process.env.FABRIC_CLIENT_ID || '';
export const FABRIC_CLIENT_SECRET = process.env.FABRIC_CLIENT_SECRET || '';
export const FABRIC_WORKSPACE_ID = process.env.FABRIC_WORKSPACE_ID || '';
export const FABRIC_AI_USAGE_TEAM_REPORT_ID = process.env.FABRIC_AI_USAGE_TEAM_REPORT_ID || '';
export const FABRIC_AI_USAGE_CODE_QUALITY_REPORT_ID = process.env.FABRIC_AI_USAGE_CODE_QUALITY_REPORT_ID || '';

export const PUBLIC_AZURE_ACCESS_EMAILS = process.env.PUBLIC_AZURE_ACCESS_EMAILS || '';
export const WEASYPRINT_URL = process.env.WEASYPRINT_URL || 'http://localhost:8090';

export const GITHUB_API_URL = process.env.GITHUB_API_URL || 'https://api.github.com';

export const GITHUB_API_TOKEN = process.env.GITHUB_API_TOKEN || '';
