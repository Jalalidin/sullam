// Admin feature: /api/admin (overview, people, branding, emergency stop, reset, identity),
// the OIDC sign-in routes under /api/auth/oidc and the admin ⌘K entries.
import type { Feature } from '../feature.ts';
import { registerSearchProvider } from '../search.ts';
import { adminRoutes } from './routes.ts';
import { oidcAuthRoutes, clearIdentityCaches, syncSsoPublic } from './identity.ts';
import { adminSearch } from './search.ts';

export const feature: Feature = {
  id: 'admin',
  register(api) {
    api.route('/admin', adminRoutes());
    api.route('/auth/oidc', oidcAuthRoutes());
    registerSearchProvider('admin', adminSearch);
  },
  seed() {
    syncSsoPublic();
  },
  reset() {
    clearIdentityCaches();
  },
};
