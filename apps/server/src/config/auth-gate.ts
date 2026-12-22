import { getEnvironment } from './env';

// Read through getters so settings written by the first-start setup wizard
// (which reloads the environment without restarting) take effect immediately.
export const authGateConfig = {
  get enabled() {
    return getEnvironment().authGate.enabled;
  },
  get password() {
    return getEnvironment().authGate.password;
  },
  cookieName: 'access_token',
  get cookieSecret() {
    return getEnvironment().authGate.cookieSecret;
  },
  cookieMaxAgeSeconds: 60 * 60 * 24 * 365,
  cookieSameSite: 'lax',
  cookieSecure: true,
  authProject: 'auth',
  excludedProjects: ['404', 'auth'] as string[],
};
