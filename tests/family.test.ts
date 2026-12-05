import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('family invites: rules let only the invited Gmail join, and members use the owner account', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/invites\/\{email\}/);
  assert.match(rules, /signedInEmail\(\) == email/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(\['members', 'memberProfiles'\]\)/);
  assert.match(rules, /isFamilyMember\(uid\)\)/);
  // members cannot add or remove other members
  assert.match(rules, /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(\['members', 'memberProfiles'\]\)/);
});

test('a device switching to another account forgets the previous account first (no merging into a family profile)', () => {
  const src = read('src/api/accountSync.ts');
  assert.match(src, /ledger\.lastSyncedAccountUid !== accountUid\) \{\s*wipeLocalAccountData\(\);/);
  assert.match(src, /switchProfile\(pid\)/);
});
