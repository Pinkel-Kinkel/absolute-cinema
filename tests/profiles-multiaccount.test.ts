// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
// @ts-ignore
import { resolve } from 'node:path';
import {
  DEFAULT_FIREBASE_SLOT,
  emptyDeviceProfilesRegistry,
  getDisplayNameForAccount,
  getLegacySubProfiles,
  removeDeviceProfileFromRegistry,
  setActiveDeviceSlot,
  upsertDeviceProfile,
} from '../src/api/accountSyncCore.ts';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('device profile registry: adding multiple Google accounts, deduplication, and explicit-only switching', () => {
  let reg = emptyDeviceProfilesRegistry();

  // 1) Existing/first user migrates into [DEFAULT] slot and becomes active
  const r1 = upsertDeviceProfile(
    reg,
    {
      slotId: DEFAULT_FIREBASE_SLOT,
      accountUid: 'uid_alice',
      authUid: 'uid_alice',
      isPaired: false,
      profile: { email: 'alice@gmail.com', displayName: 'Alice', photoURL: 'https://img/alice.jpg' },
      signedInAt: 1000,
    },
    { activate: true, now: 1000 },
  );
  reg = r1.registry;
  assert.equal(reg.activeSlotId, DEFAULT_FIREBASE_SLOT);
  assert.equal(reg.profiles.length, 1);

  // 2) Adding roommate's Google account via QR pairing in a secondary slot does NOT overwrite Alice unless explicitly switched
  const r2 = upsertDeviceProfile(
    reg,
    {
      slotId: 'prof_bob',
      accountUid: 'uid_bob',
      authUid: 'anon_tv_bob',
      isPaired: true,
      profile: { email: 'bob@gmail.com', displayName: 'Bob' },
      signedInAt: 2000,
      pairedAt: 2000,
    },
    { activate: false, now: 2000 },
  );
  reg = r2.registry;
  assert.equal(reg.profiles.length, 2);
  assert.equal(reg.activeSlotId, DEFAULT_FIREBASE_SLOT, 'must not auto-switch active slot');

  // 3) Explicit user switch moves activeSlotId to Bob
  reg = setActiveDeviceSlot(reg, 'prof_bob');
  assert.equal(reg.activeSlotId, 'prof_bob');

  // Unknown slot is ignored
  reg = setActiveDeviceSlot(reg, 'prof_nonexistent');
  assert.equal(reg.activeSlotId, 'prof_bob');

  // 4) Adding the exact same Google account (uid_alice) in a temp slot deduplicates cleanly
  const rDup = upsertDeviceProfile(
    reg,
    {
      slotId: 'prof_temp',
      accountUid: 'uid_alice',
      authUid: 'uid_alice',
      isPaired: false,
      profile: { email: 'alice@gmail.com', displayName: 'Alice Updated' },
      signedInAt: 3000,
    },
    { activate: false, now: 3000 },
  );
  reg = rDup.registry;
  assert.equal(reg.profiles.length, 2);
  assert.equal(rDup.slotId, DEFAULT_FIREBASE_SLOT);
  assert.equal(rDup.discardedSlotId, 'prof_temp');
  assert.equal(reg.profiles[0].profile.displayName, 'Alice Updated');

  // 5) Re-pairing an existing paired account with a new anonymous UID replaces the old slot cleanly
  const rRepair = upsertDeviceProfile(
    reg,
    {
      slotId: 'prof_bob_2',
      accountUid: 'uid_bob',
      authUid: 'anon_tv_bob_new',
      isPaired: true,
      profile: { email: 'bob@gmail.com', displayName: 'Bob' },
      signedInAt: 4000,
      pairedAt: 4000,
    },
    { activate: true, now: 4000 },
  );
  reg = rRepair.registry;
  assert.equal(reg.profiles.length, 2);
  assert.equal(rRepair.replacedSlotId, 'prof_bob');
  assert.equal(reg.activeSlotId, 'prof_bob_2');

  // 6) Removing the inactive slot (Alice) keeps Bob active
  const remInactive = removeDeviceProfileFromRegistry(reg, DEFAULT_FIREBASE_SLOT);
  reg = remInactive.registry;
  assert.equal(remInactive.removed?.accountUid, 'uid_alice');
  assert.equal(reg.profiles.length, 1);
  assert.equal(reg.activeSlotId, 'prof_bob_2');

  // 7) Removing the active slot falls back to null when empty
  const remActive = removeDeviceProfileFromRegistry(reg, 'prof_bob_2');
  assert.equal(remActive.registry.profiles.length, 0);
  assert.equal(remActive.nextActiveSlotId, null);
});

test('getLegacySubProfiles preserves existing old local sub-profiles while returning empty for single-profile accounts', () => {
  assert.deepEqual(
    getLegacySubProfiles({
      profiles: [{ id: 'p1', name: 'אני', color: '#e50914' }],
      activeProfile: 'p1',
    }),
    [],
  );

  const legacy = getLegacySubProfiles({
    profiles: [
      { id: 'p1', name: 'אני', color: '#e50914' },
      { id: 'p2', name: 'ילד', color: '#2f80ed' },
      { id: 'p3', name: 'אורח', color: '#27ae60' },
    ],
    activeProfile: 'p2',
  });
  assert.deepEqual(legacy.map((p) => p.id), ['p2', 'p3']);

  assert.equal(getDisplayNameForAccount({ email: 'a@gmail.com', displayName: 'Alex' }), 'Alex');
  assert.equal(getDisplayNameForAccount({ email: 'a@gmail.com' }), 'a@gmail.com');
  assert.equal(getDisplayNameForAccount(null, 'Fallback'), 'Fallback');
});

test('no local profile creation exists and auto-switch / family hijacking are completely removed', () => {
  const storeSrc = read('src/store.ts');
  const fbSrc = read('src/api/firebase.ts');
  const syncSrc = read('src/api/accountSync.ts');
  const profilesSrc = read('src/components/Profiles.tsx');
  const profilesGrpSrc = read('src/pages/settings/ProfilesGroup.tsx');
  const settingsSrc = read('src/pages/Settings.tsx');
  const i18nSrc = read('src/i18n.ts');

  // No local profile creation
  assert.doesNotMatch(storeSrc, /export function addProfile\b/);
  assert.doesNotMatch(profilesSrc, /\bProfileEditor\b/);
  assert.doesNotMatch(profilesGrpSrc, /\bFamilyCard\b/);

  // No family auto-hijacking or automatic profile switching
  assert.doesNotMatch(fbSrc, /resolveFamilyLink/);
  assert.doesNotMatch(fbSrc, /familyProfileId/);
  assert.doesNotMatch(syncSrc, /switchProfile\(/);
  assert.doesNotMatch(syncSrc, /switchDeviceProfile\(/);

  // Multi-app Firebase architecture + cache isolation + no cloud deletion on remove
  assert.match(fbSrc, /initializeApp\(firebaseConfig,\s*slotId\)/);
  assert.match(fbSrc, /clearIndexedDbPersistence\(/);
  assert.match(fbSrc, /deleteApp\(/);
  assert.match(fbSrc, /export function switchDeviceProfile\b/);
  assert.match(fbSrc, /export async function removeDeviceProfile\b/);
  assert.doesNotMatch(fbSrc, /deleteDoc\(doc\(db,\s*'users'/);

  // Account & Settings & MobileTabs & Party show active profile display
  assert.match(profilesSrc, /useActiveProfileDisplay/);
  assert.match(settingsSrc, /useActiveProfileDisplay/);
  assert.match(read('src/components/MobileTabs.tsx'), /useActiveProfileDisplay/);
  assert.match(read('src/components/Party.tsx'), /useActiveProfileDisplay/);

  // TV AddProfileDialog uses QR pairing flow; Phone/PC uses Google sign-in
  assert.match(profilesSrc, /<PairingCodeBox[\s\S]*slotId=\{slotId\}/);
  assert.match(profilesSrc, /signInNewProfileWithGoogle/);

  // Confirm dialogs exist for removing profiles from device
  assert.match(profilesSrc, /ConfirmDialog/);
  assert.match(profilesGrpSrc, /ConfirmDialog/);
  assert.match(read('src/components/AccountSection.tsx'), /ConfirmDialog/);

  // New i18n strings exist in both he and en
  const heBlock = i18nSrc.slice(i18nSrc.indexOf('const he = {'), i18nSrc.indexOf('type Dict = typeof he;'));
  const enBlock = i18nSrc.slice(i18nSrc.indexOf('const en: Dict = {'), i18nSrc.indexOf('const dicts:'));
  for (const key of [
    'addProfileDesc',
    'addProfileTvDesc',
    'removeProfileFromDevice',
    'removeProfileFromDeviceConfirm',
    'profileRemovedToast',
    'profileAddedToast',
    'accountAlreadyOnDevice',
    'legacyLocalProfileBadge',
    'legacyLocalProfileHint',
    'switchingProfile',
    'confirm',
  ]) {
    assert.ok(new RegExp(`\\b${key}:`).test(heBlock), `he missing ${key}`);
    assert.ok(new RegExp(`\\b${key}:`).test(enBlock), `en missing ${key}`);
  }
});
