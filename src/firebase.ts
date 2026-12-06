import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut as fbSignOut,
  onAuthStateChanged,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { UserProfile } from './types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Startup Firestore connection validation
async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

function mapFirebaseAuthError(err: unknown): Error {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return new Error(
      `Domain "${host}" is not authorized in Firebase Console -> Authentication -> Settings -> Authorized domains.`
    );
  }
  if (code === 'auth/popup-closed-by-user') {
    return new Error('Google sign-in popup was closed before completing.');
  }
  if (err instanceof Error) return err;
  return new Error('Firebase authentication failed.');
}

export async function signInWithFirebaseGoogle(): Promise<
  { user: FirebaseUser; idToken: string; redirected?: false } | { redirected: true }
> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    const idToken = await cred.user.getIdToken();
    return { user: cred.user, idToken, redirected: false };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return { redirected: true };
    }
    throw mapFirebaseAuthError(err);
  }
}

export async function consumeFirebaseRedirectResult(): Promise<{ user: FirebaseUser; idToken: string } | null> {
  try {
    const cred = await getRedirectResult(auth);
    if (!cred?.user) return null;
    const idToken = await cred.user.getIdToken();
    return { user: cred.user, idToken };
  } catch {
    return null;
  }
}

export async function signInWithFirebaseEmail(
  email: string,
  password: string
): Promise<{ user: FirebaseUser; idToken: string }> {
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    const idToken = await cred.user.getIdToken();
    return { user: cred.user, idToken };
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function registerWithFirebaseEmail(
  name: string,
  email: string,
  password: string
): Promise<{ user: FirebaseUser; idToken: string }> {
  try {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    if (name.trim()) {
      await updateProfile(cred.user, { displayName: name.trim() }).catch(() => undefined);
    }
    const idToken = await cred.user.getIdToken(true);
    return { user: cred.user, idToken };
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export function waitForInitialFirebaseUser(timeoutMs = 2500): Promise<FirebaseUser | null> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, timeoutMs);
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(fbUser);
      }
    });
  });
}

export async function firebaseSignOut(): Promise<void> {
  try {
    if (auth.currentUser) {
      await fbSignOut(auth);
    }
  } catch {
    // ignore sign-out error
  }
}

export function subscribeFirebaseAuth(cb: (user: FirebaseUser | null) => void): () => void {
  return onAuthStateChanged(auth, cb);
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
function clampId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return VALID_ID_RE.test(cleaned) ? cleaned : 'default_id';
}

export async function buildUserProfileFromFirebase(fbUser: FirebaseUser): Promise<UserProfile> {
  const email = (fbUser.email || '').toLowerCase();
  const isOwnerAdmin = email === 'muokltd@gmail.com';
  const uid = clampId(fbUser.uid);

  let role: 'admin' | 'trader' = isOwnerAdmin ? 'admin' : 'trader';
  let subscriptionStatus: 'active' | 'pending_payment' | 'expired' = isOwnerAdmin ? 'active' : 'pending_payment';
  let autoRenew = 1;

  if (fbUser.emailVerified) {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) {
        const data = snap.data() as {
          role?: string;
          subscriptionStatus?: string;
          autoRenew?: boolean;
        };
        if (data.role === 'admin') role = 'admin';
        if (
          data.subscriptionStatus === 'active' ||
          data.subscriptionStatus === 'pending_payment' ||
          data.subscriptionStatus === 'expired'
        ) {
          subscriptionStatus = data.subscriptionStatus;
        }
        if (typeof data.autoRenew === 'boolean') autoRenew = data.autoRenew ? 1 : 0;
      }
    } catch {
      // ignore Firestore read error
    }
  }

  return {
    id: uid,
    email,
    name: fbUser.displayName || email.split('@')[0] || 'Trader',
    role,
    auth_provider: fbUser.providerData?.[0]?.providerId === 'google.com' ? 'google' : 'firebase',
    avatar_url: fbUser.photoURL || null,
    subscription_status: role === 'admin' ? 'active' : subscriptionStatus,
    subscription_tier_id: null,
    subscription_expires_at: null,
    auto_renew: autoRenew,
    is_suspended: 0,
    created_at: fbUser.metadata?.creationTime || new Date().toISOString(),
  };
}

export async function syncFirebaseUserDocs(fbUser: FirebaseUser): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== fbUser.uid || !fbUser.emailVerified) return;
  const uid = clampId(fbUser.uid);
  const displayName = (fbUser.displayName || fbUser.email?.split('@')[0] || 'Trader').slice(0, 120);
  const email = (fbUser.email || '').slice(0, 180);

  const userPath = `users/${uid}`;
  try {
    const existingSnap = await getDoc(doc(db, 'users', uid));
    if (!existingSnap.exists()) {
      await setDoc(doc(db, 'users', uid), {
        uid,
        displayName,
        role: 'trader',
        subscriptionStatus: 'pending_payment',
        autoRenew: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'users', uid), {
        displayName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    // Do not crash login if rules intentionally prevent non-admin overwrite, but surface structured info in console
    try {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    } catch {
      // logged structurally
    }
  }

  if (email) {
    const privatePath = `users/${uid}/private/info`;
    try {
      await setDoc(doc(db, 'users', uid, 'private', 'info'), {
        uid,
        email,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, privatePath);
      } catch {
        // logged structurally
      }
    }
  }
}

export async function syncMt5AccountToFirestore(acc: {
  id: string;
  broker_name: string;
  server: string;
  login: string;
  bridge_mode: 'metaapi' | 'mt5_bridge';
  balance: number;
  equity: number;
  connection_status: 'connected' | 'disconnected' | 'error';
  admin_managed_granted: number;
}): Promise<void> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) return;
  const uid = clampId(fbUser.uid);
  const accountId = clampId(acc.id);
  const path = `mt5Accounts/${accountId}`;

  try {
    await setDoc(doc(db, 'mt5Accounts', accountId), {
      userId: uid,
      brokerName: acc.broker_name.slice(0, 100),
      server: acc.server.slice(0, 120),
      login: acc.login.slice(0, 64),
      bridgeMode: acc.bridge_mode,
      balance: Math.max(0, Number(acc.balance) || 0),
      equity: Math.max(0, Number(acc.equity) || 0),
      connectionStatus: acc.connection_status,
      adminManagedGranted: acc.admin_managed_granted === 1,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // logged structurally
    }
  }
}
