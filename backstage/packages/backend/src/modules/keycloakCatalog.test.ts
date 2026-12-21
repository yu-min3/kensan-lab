import { catalogGroup, catalogUser } from './keycloakCatalog';

it('maps team names to owners without creating an access group alias', async () => {
  const group = (name: string, path = `/${name}`) =>
    catalogGroup(
      {
        apiVersion: 'backstage.io/v1beta1',
        kind: 'Group',
        metadata: { name },
        spec: { type: 'group', children: [] },
      },
      { name, path },
      'test',
    );

  expect((await group('team-platform'))?.metadata.name).toBe('platform');
  expect(await group('team-backstage-users')).toBeUndefined();
  expect(await group('backstage-users', '/a/backstage-users')).toBeUndefined();
});

it('requires explicit access even for a verified team member', async () => {
  const username = 'member';
  const email = 'member@example.com';
  const user = (memberOf: string[]) =>
    catalogUser(
      {
        apiVersion: 'backstage.io/v1beta1',
        kind: 'User',
        metadata: { name: username },
        spec: { memberOf, profile: {} },
      },
      { username, email, enabled: true, emailVerified: true },
      'test',
      [],
    );

  expect(await user(['platform'])).toBeUndefined();
  const allowed = await user(['platform', 'backstage-users']);
  expect(allowed?.spec.profile?.email).toBe(email);
});
