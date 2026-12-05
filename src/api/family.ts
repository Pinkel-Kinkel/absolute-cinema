// Family profiles: the account owner gives a profile someone's Gmail; when that person signs in with
// it, they join the owner's account (keys, add-ons, settings) and land in their own profile, with
// their own history and list. Firestore layout:
//   invites/{email}            { ownerUid, profileId, profileName, at }   written by the owner
//   users/{ownerUid}.members   [memberUid…], .memberProfiles { memberUid: profileId }
// The rules (firestore.rules) let a member read/write the owner's account only through an invite.
import { arrayRemove, arrayUnion, deleteDoc, deleteField, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { getFirebaseDb } from './firebase';

export interface FamilyLink { email: string; ownerUid: string; profileId: string; profileName?: string }

const FAMILY_KEY = 'ac-family-link';

export function normEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function readFamilyLink(): FamilyLink | null {
  try { return JSON.parse(localStorage.getItem(FAMILY_KEY) || 'null'); } catch { return null; }
}

function writeFamilyLink(link: FamilyLink | null) {
  try {
    if (link) localStorage.setItem(FAMILY_KEY, JSON.stringify(link));
    else localStorage.removeItem(FAMILY_KEY);
  } catch { /* ignore */ }
}

/**
 * For a Google user: is there a family invite for their email? If so, join the owner's account (once)
 * and return the link. A remembered link is used when offline. Null = use their own account.
 */
export async function resolveFamilyLink(uid: string, email: string | null): Promise<FamilyLink | null> {
  const mail = email ? normEmail(email) : '';
  const cached = readFamilyLink();
  if (!mail) return null;
  try {
    const snap = await Promise.race([
      getDoc(doc(getFirebaseDb(), 'invites', mail)),
      new Promise<null>((r) => setTimeout(() => r(null), 5000)),
    ]);
    if (snap === null) return cached && cached.email === mail ? cached : null; // slow network: keep what we had
    if (!snap.exists()) { writeFamilyLink(null); return null; }
    const d = snap.data() as { ownerUid?: string; profileId?: string; profileName?: string };
    if (!d.ownerUid || !d.profileId || d.ownerUid === uid) { writeFamilyLink(null); return null; }
    if (!(cached && cached.email === mail && cached.ownerUid === d.ownerUid)) {
      await updateDoc(doc(getFirebaseDb(), 'users', d.ownerUid), {
        members: arrayUnion(uid),
        [`memberProfiles.${uid}`]: d.profileId,
      });
    }
    const link: FamilyLink = { email: mail, ownerUid: d.ownerUid, profileId: d.profileId, profileName: d.profileName };
    writeFamilyLink(link);
    return link;
  } catch {
    return cached && cached.email === mail ? cached : null;
  }
}

export function forgetFamilyLink() {
  writeFamilyLink(null);
}

/** Owner: give a profile an email (or change/remove it). Removing it also removes that person's access. */
export async function setProfileEmail(ownerUid: string, profileId: string, profileName: string, prevEmail: string | undefined, nextEmail: string): Promise<void> {
  const db = getFirebaseDb();
  const prev = prevEmail ? normEmail(prevEmail) : '';
  const next = nextEmail ? normEmail(nextEmail) : '';
  if (prev && prev !== next) {
    await deleteDoc(doc(db, 'invites', prev)).catch(() => {});
    await removeProfileMembers(ownerUid, profileId).catch(() => {});
  }
  if (next) await setDoc(doc(db, 'invites', next), { ownerUid, profileId, profileName, at: Date.now() });
}

/** Owner: drop the members who were linked to this profile. */
async function removeProfileMembers(ownerUid: string, profileId: string): Promise<void> {
  const db = getFirebaseDb();
  const snap = await getDoc(doc(db, 'users', ownerUid));
  const map = (snap.data()?.memberProfiles || {}) as Record<string, string>;
  const gone = Object.entries(map).filter(([, p]) => p === profileId).map(([u]) => u);
  if (!gone.length) return;
  const patch: Record<string, unknown> = { members: arrayRemove(...gone) };
  for (const u of gone) patch[`memberProfiles.${u}`] = deleteField();
  await updateDoc(doc(db, 'users', ownerUid), patch);
}
