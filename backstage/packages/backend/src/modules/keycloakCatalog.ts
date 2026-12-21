import { createBackendModule } from '@backstage/backend-plugin-api';
import {
  keycloakTransformerExtensionPoint,
  type GroupTransformer,
  type UserTransformer,
} from '@backstage-community/plugin-catalog-backend-module-keycloak';

const accessGroup = 'backstage-users';
const validName = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;

// Only top-level groups are eligible. A nested group with the same name must
// never grant access. Strip team- to preserve existing catalog owner refs.
export const catalogGroup: GroupTransformer = async (entity, group) => {
  if (group.path !== '/' + group.name) return undefined;
  if (group.name === accessGroup) return entity;
  if (!group.name?.startsWith('team-')) return undefined;
  const name = group.name.slice(5);
  if (!validName.test(name) || name === accessGroup) return undefined;
  entity.metadata.name = name;
  entity.spec.type = 'team';
  entity.spec.profile = { displayName: name };
  return entity;
};

// The provider builds memberOf from the transformed groups before this hook.
export const catalogUser: UserTransformer = async (entity, user) => {
  if (
    !user.enabled ||
    !user.emailVerified ||
    !user.email?.trim() ||
    user.serviceAccountClientId ||
    !user.username ||
    !validName.test(user.username) ||
    !entity.spec.memberOf?.includes(accessGroup)
  )
    return undefined;
  entity.spec.profile = {
    email: user.email,
    displayName: user.attributes?.backstageDisplayName?.[0] || user.username,
  };
  return entity;
};

export default createBackendModule({
  pluginId: 'catalog',
  moduleId: 'kensan-keycloak-directory',
  register(env) {
    env.registerInit({
      deps: { transformers: keycloakTransformerExtensionPoint },
      async init({ transformers }) {
        transformers.setGroupTransformer(catalogGroup);
        transformers.setUserTransformer(catalogUser);
      },
    });
  },
});
