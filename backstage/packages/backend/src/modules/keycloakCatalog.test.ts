import { catalogGroup, catalogUser } from './keycloakCatalog';

const group = (name: string, path = '/' + name) =>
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
const user = (
  memberOf: string[],
  overrides: Partial<Parameters<typeof catalogUser>[1]> = {},
) =>
  catalogUser(
    {
      apiVersion: 'backstage.io/v1beta1',
      kind: 'User',
      metadata: { name: 'member' },
      spec: { memberOf, profile: { displayName: 'Private Name' } },
    },
    {
      username: 'member',
      enabled: true,
      emailVerified: true,
      email: 'member@example.com',
      ...overrides,
    },
    'test',
    [],
  );

it('retains team owner refs and excludes unrelated or lookalike access groups', async () => {
  expect((await group('team-platform-engineering'))?.metadata.name).toBe(
    'platform-engineering',
  );
  expect((await group('backstage-users'))?.metadata.name).toBe(
    'backstage-users',
  );
  for (const name of [
    'platform-admin',
    'platform-dev',
    'team-backstage-users',
    'team-',
  ]) {
    expect(await group(name)).toBeUndefined();
  }
  expect(
    await group('backstage-users', '/another/backstage-users'),
  ).toBeUndefined();
});
it('requires direct access and a verified, enabled human account', async () => {
  expect(await user(['platform-engineering'])).toBeUndefined();
  for (const override of [
    { enabled: false },
    { emailVerified: false },
    { email: '' },
    { serviceAccountClientId: 'service' },
  ]) {
    expect(await user(['backstage-users'], override)).toBeUndefined();
  }
  const member = await user(['backstage-users', 'platform-engineering']);
  expect(member?.spec.profile).toEqual({
    email: 'member@example.com',
    displayName: 'member',
  });
  expect(member?.spec.memberOf).toEqual([
    'backstage-users',
    'platform-engineering',
  ]);
});
