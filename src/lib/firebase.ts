import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { CropRect, VideoArchiveItem, WatermarkRegion } from '../types/video.ts';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue =
  (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationTypeValue,
  path: string | null
): never {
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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export async function signInWithGooglePopup(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, provider);
    await ensureUserProfile(result.user);
    return result.user;
  } catch (err: unknown) {
    const errorObj = err as { code?: string; message?: string };
    if (
      errorObj?.code === 'auth/unauthorized-domain' ||
      errorObj?.code === 'auth/popup-blocked' ||
      errorObj?.code === 'auth/popup-closed-by-user' ||
      errorObj?.code === 'auth/cancelled-popup-request'
    ) {
      try {
        await signInWithRedirect(auth, provider);
        // Will redirect
        return new Promise(() => {});
      } catch (redirectErr) {
        throw redirectErr;
      }
    }
    throw err;
  }
}

// Check redirect result on load
void getRedirectResult(auth)
  .then(async (result) => {
    if (result?.user) {
      await ensureUserProfile(result.user);
    }
  })
  .catch(() => {
    // ignore
  });

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function ensureUserProfile(user: User): Promise<void> {
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = (user.displayName || user.email?.split('@')[0] || 'Người dùng').slice(0, 120);
    const email = (user.email || '').slice(0, 200);
    const photoURL = (user.photoURL || '').slice(0, 500);

    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        email,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName,
        email,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 128);
  return cleaned || `item-${Date.now()}`;
}

function sanitizeCrop(crop: CropRect): CropRect {
  return {
    x: Math.max(0, Math.round(crop.x)),
    y: Math.max(0, Math.round(crop.y)),
    width: Math.max(2, Math.round(crop.width)),
    height: Math.max(2, Math.round(crop.height)),
  };
}

function sanitizeWatermarks(list: WatermarkRegion[]): WatermarkRegion[] {
  return list.slice(0, 12).map((w, idx) => ({
    id: sanitizeId(w.id || `wm-${idx + 1}`),
    label: String(w.label || `Watermark ${idx + 1}`).slice(0, 64),
    x: Math.max(0, Math.round(w.x)),
    y: Math.max(0, Math.round(w.y)),
    width: Math.max(2, Math.round(w.width)),
    height: Math.max(2, Math.round(w.height)),
    mode:
      w.mode === 'alpha-matte' || w.mode === 'edge-lock'
        ? w.mode
        : 'sharp-texture',
    sharpness: Math.max(0, Math.min(100, Math.round(w.sharpness ?? 68))),
    searchRadius: Math.max(16, Math.min(64, Math.round(w.searchRadius ?? 36))),
    alphaStrength: Math.max(10, Math.min(90, Math.round(w.alphaStrength ?? 45))),
  }));
}

export async function saveArchiveItem(
  user: User,
  payload: Omit<VideoArchiveItem, 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<void> {
  await ensureUserProfile(user);
  const archiveId = sanitizeId(payload.id);
  const docPath = `users/${user.uid}/archives/${archiveId}`;
  const cleanWatermarks = sanitizeWatermarks(payload.watermarks);

  const docData = {
    id: archiveId,
    ownerId: user.uid,
    title: (payload.title || 'Video không tên').trim().slice(0, 160) || 'Video không tên',
    sourceWidth: Math.max(2, Math.min(8192, Math.round(payload.sourceWidth))),
    sourceHeight: Math.max(2, Math.min(8192, Math.round(payload.sourceHeight))),
    outputWidth: Math.max(2, Math.min(8192, Math.round(payload.outputWidth))),
    outputHeight: Math.max(2, Math.min(8192, Math.round(payload.outputHeight))),
    aspectPreset: String(payload.aspectPreset || 'original').slice(0, 32),
    duration: Math.max(0, Number(payload.duration) || 0),
    fileSizeBytes: Math.max(0, Math.round(payload.fileSizeBytes || 0)),
    hasExportedFile: Boolean(payload.hasExportedFile),
    archiveFileId: sanitizeId(payload.archiveFileId || archiveId).slice(0, 128),
    thumbnailDataUrl: String(payload.thumbnailDataUrl || '').slice(0, 120000),
    watermarkCount: cleanWatermarks.length,
    watermarks: cleanWatermarks,
    crop: sanitizeCrop(payload.crop),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', user.uid, 'archives', archiveId), docData);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function renameArchiveItem(
  uid: string,
  archiveId: string,
  newTitle: string
): Promise<void> {
  const cleanTitle = newTitle.trim().slice(0, 160);
  if (!cleanTitle) return;
  const docPath = `users/${uid}/archives/${archiveId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'archives', archiveId), {
      title: cleanTitle,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteArchiveItem(
  uid: string,
  archiveId: string
): Promise<void> {
  const docPath = `users/${uid}/archives/${archiveId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'archives', archiveId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeUserArchives(
  uid: string,
  onData: (items: VideoArchiveItem[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const colPath = `users/${uid}/archives`;
  const q = query(
    collection(db, 'users', uid, 'archives'),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc')
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => d.data() as VideoArchiveItem);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}
