import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  User,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  AuditLogEntry,
  DbSnapshotRecord,
  FormulaRecord,
  MasteryRecord,
  SavedImportMappingPreset,
} from '../types/formula';
import {
  chunkFormulasForSnapshot,
  chunkRelationalDatasetJson,
  formatNonPiiCreatorLabel,
  reassembleRelationalDatasetJson,
  reassembleSnapshotFormulas,
} from './cloudSyncHelpers';
import { sanitizeFormulaRecord } from './storageAdapter';
import type { RelationalChapterPackage } from './v120Schema';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const auth = getAuth(app);

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
] as const;

export const GOOGLE_DRIVE_SCOPES = [...GOOGLE_WORKSPACE_SCOPES];

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedAccessTokenObtainedAt = 0;
const ACCESS_TOKEN_SOFT_TTL_MS = 50 * 60 * 1000; // 50 minutes (Google OAuth tokens expire at 60 min)

export const BOOTSTRAPPED_ADMIN_EMAILS = ['psaad2009@gmail.com', 'psaad005@gmail.com'];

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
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

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

export const initAuth = (
  onAuthChange: (user: User | null, token: string | null, isAdmin: boolean) => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      const adminStatus = await checkUserAdminStatus(user);
      if (!cachedAccessToken && !isSigningIn) {
        onAuthChange(user, null, adminStatus);
      } else {
        onAuthChange(user, cachedAccessToken, adminStatus);
      }
    } else {
      cachedAccessToken = null;
      onAuthChange(null, null, false);
    }
  });
};

export async function checkUserAdminStatus(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email && BOOTSTRAPPED_ADMIN_EMAILS.includes(user.email)) return true;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists() && snap.data()?.role === 'admin';
  } catch {
    return false;
  }
}

export const googleSignIn = async (options?: {
  forceConsent?: boolean;
}): Promise<{
  user: User;
  accessToken: string;
  isAdmin: boolean;
} | null> => {
  try {
    isSigningIn = true;
    const provider = new GoogleAuthProvider();
    GOOGLE_WORKSPACE_SCOPES.forEach((scope) => provider.addScope(scope));
    if (options?.forceConsent) {
      provider.setCustomParameters({ prompt: 'consent' });
    }
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken || null;
    cachedAccessTokenObtainedAt = cachedAccessToken ? Date.now() : 0;
    const isAdmin = await checkUserAdminStatus(result.user);
    return { user: result.user, accessToken: cachedAccessToken || '', isAdmin };
  } catch (error) {
    console.error('Sign in error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  if (!cachedAccessToken) return null;
  if (
    cachedAccessTokenObtainedAt > 0 &&
    Date.now() - cachedAccessTokenObtainedAt > ACCESS_TOKEN_SOFT_TTL_MS
  ) {
    cachedAccessToken = null;
    cachedAccessTokenObtainedAt = 0;
    return null;
  }
  return cachedAccessToken;
};

export const invalidateAccessToken = (): void => {
  cachedAccessToken = null;
  cachedAccessTokenObtainedAt = 0;
};

/**
 * Reuses the cached in-memory Google Workspace OAuth token when valid, avoiding
 * redundant authentication popups. Only triggers interactive Google sign-in if
 * the token is missing, expired, or explicitly forced to refresh.
 */
export const ensureGoogleAccessToken = async (options?: {
  forceRefresh?: boolean;
}): Promise<{ accessToken: string; user: User | null; isAdmin: boolean; prompted: boolean }> => {
  if (!options?.forceRefresh) {
    const existing = getAccessToken();
    if (existing) {
      const currentUser = auth.currentUser;
      const isAdmin = currentUser ? await checkUserAdminStatus(currentUser) : false;
      return { accessToken: existing, user: currentUser, isAdmin, prompted: false };
    }
  }
  const signedIn = await googleSignIn({ forceConsent: Boolean(options?.forceRefresh) });
  if (!signedIn?.accessToken) {
    throw new Error('NEEDS_GOOGLE_AUTH');
  }
  return {
    accessToken: signedIn.accessToken,
    user: signedIn.user,
    isAdmin: signedIn.isAdmin,
    prompted: true,
  };
};

export const logout = async (): Promise<void> => {
  await auth.signOut();
  cachedAccessToken = null;
  cachedAccessTokenObtainedAt = 0;
};

// =========================================================================
// PERMANENT CANONICAL FORMULA DATABASE LAYER (Firestore + Audit + Snapshots)
// =========================================================================
export function toFirestoreFormulaPayload(rec: FormulaRecord, uid: string, isCreate = false) {
  const clean = sanitizeFormulaRecord(rec, 0);
  if (!clean) throw new Error('Invalid formula record payload');
  const safeId = (clean.id || `formula-${Date.now()}`)
    .replace(/[^a-zA-Z0-9_\-]/g, '-')
    .slice(0, 128) || `formula-${Date.now()}`;
  const safeSubject = (clean.subject || 'Mathematics').trim().slice(0, 80) || 'Mathematics';
  const safeUnitGroup = (clean.unitGroup || 'General').trim().slice(0, 80) || 'General';
  const safeChapter = (clean.chapter || 'General').trim().slice(0, 160) || 'General';
  const safeTopic = (clean.topic || 'Core Formula').trim().slice(0, 160) || 'Core Formula';
  const safeName = clean.name.trim().slice(0, 240);
  const safeLatex = clean.latex.trim().slice(0, 2000);
  const safeLhs = String(clean.lhs || '').trim().slice(0, 1000);
  const safeRhs = (String(clean.rhs || '').trim() || safeLatex).slice(0, 1500);
  const safeConditions =
    (String(clean.conditions || '').trim() || 'As stated in handbook').slice(0, 2000);
  const safeSourceFile = (String(clean.sourceFile || '').trim() || 'Handbook').slice(0, 240);

  const payload: Record<string, unknown> = {
    id: safeId,
    subject: safeSubject,
    unitGroup: safeUnitGroup,
    chapterNum: Math.max(1, Math.min(200, Math.round(Number(clean.chapterNum) || 1))),
    chapter: safeChapter,
    topic: safeTopic,
    family: (clean.family || safeTopic).trim().slice(0, 160),
    name: safeName,
    latex: safeLatex,
    lhs: safeLhs,
    rhs: safeRhs,
    variables: String(clean.variables || '').slice(0, 1500),
    conditions: safeConditions,
    units: String(clean.units || '').slice(0, 300),
    mnemonic: String(clean.mnemonic || '').slice(0, 1000),
    explanation: String(clean.explanation || '').slice(0, 2000),
    equivalentForms: (clean.equivalentForms || [])
      .map((s) => String(s || '').trim().slice(0, 1000))
      .filter(Boolean)
      .slice(0, 10),
    tags: (clean.tags || [])
      .map((t) => String(t || '').trim().slice(0, 64))
      .filter(Boolean)
      .slice(0, 15),
    isShortcut: Boolean(clean.isShortcut),
    bookPage: Math.max(0, Math.min(9999, Math.round(Number(clean.bookPage) || 1))),
    pdfPage: Math.max(0, Math.min(9999, Math.round(Number(clean.pdfPage) || 1))),
    confidence: Math.max(0, Math.min(1, Number(clean.confidence ?? 0.95))),
    verificationStatus: ['verified', 'needs_review', 'disputed'].includes(clean.verificationStatus)
      ? clean.verificationStatus
      : 'needs_review',
    flagReason: String(clean.flagReason || '').slice(0, 1000),
    sourceFile: safeSourceFile,
    rawExtractSnippet: String(clean.rawExtractSnippet || '').slice(0, 2500),
    distractors: (clean.distractors || [])
      .map((d) => String(d || '').trim().slice(0, 1500))
      .filter(Boolean)
      .slice(0, 6),
    version: Math.max(1, Math.round(Number(clean.version) || 1)),
    updatedBy: uid.slice(0, 128),
    createdAt: isCreate ? serverTimestamp() : rec.createdAt || Timestamp.now(),
    updatedAt: serverTimestamp(),
  };
  if (clean.branch) {
    payload.branch = String(clean.branch).trim().slice(0, 80);
  }
  if (clean.fillBlank) {
    payload.fillBlank = {
      promptLatex: String(clean.fillBlank.promptLatex || '').slice(0, 1500),
      answerLatex: String(clean.fillBlank.answerLatex || '').slice(0, 1000),
      distractors: (clean.fillBlank.distractors || [])
        .map((d) => String(d || '').slice(0, 500))
        .slice(0, 4),
      explanation: String(clean.fillBlank.explanation || '').slice(0, 1000),
    };
  }
  if (clean.spotError) {
    payload.spotError = {
      mutatedLatex: String(clean.spotError.mutatedLatex || '').slice(0, 1500),
      errorPartLatex: String(clean.spotError.errorPartLatex || '').slice(0, 1000),
      correctedPartLatex: String(clean.spotError.correctedPartLatex || '').slice(0, 1000),
      errorType: String(clean.spotError.errorType || 'sign_error').slice(0, 64),
      explanation: String(clean.spotError.explanation || '').slice(0, 1000),
    };
  }
  if (clean.transformation) {
    payload.transformation = {
      promptText: String(clean.transformation.promptText || '').slice(0, 1000),
      targetCondition: String(clean.transformation.targetCondition || '').slice(0, 1000),
      targetLatex: String(clean.transformation.targetLatex || '').slice(0, 1500),
      distractors: (clean.transformation.distractors || [])
        .map((d) => String(d || '').slice(0, 500))
        .slice(0, 4),
    };
  }
  // Optional v1.2.0 relational linkage fields (never alter legacy records)
  if (clean.schemaVersion) {
    payload.schemaVersion = String(clean.schemaVersion).trim().slice(0, 32);
  }
  if (clean.chapterId) {
    payload.chapterId = String(clean.chapterId).trim().slice(0, 64);
  }
  if (clean.topicId) {
    payload.topicId = String(clean.topicId).trim().slice(0, 64);
  }
  if (clean.conceptId) {
    payload.conceptId = String(clean.conceptId).trim().slice(0, 64);
  }
  if (clean.formulaFamilyId) {
    payload.formulaFamilyId = String(clean.formulaFamilyId).trim().slice(0, 64);
  }
  if (clean.relationalPackageId) {
    payload.relationalPackageId = String(clean.relationalPackageId).trim().slice(0, 64);
  }
  if (typeof clean.isActive === 'boolean') {
    payload.isActive = clean.isActive;
  }
  return payload;
}

export function subscribeCanonicalFormulas(
  onUpdate: (formulas: FormulaRecord[], removedIds: string[]) => void,
  onError?: (err: unknown) => void
) {
  const path = 'formulas';
  return onSnapshot(
    query(collection(db, path), limit(2000)),
    (snap) => {
      const list: FormulaRecord[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as Partial<FormulaRecord>;
        const clean = sanitizeFormulaRecord({ ...data, id: docSnap.id });
        if (clean) list.push(clean);
      });
      const removedIds: string[] = [];
      snap.docChanges().forEach((change) => {
        if (change.type === 'removed') {
          removedIds.push(change.doc.id);
        }
      });
      onUpdate(list, removedIds);
    },
    (err) => {
      if (onError) onError(err);
      else console.warn('Firestore formulas listener warning:', err);
    }
  );
}

function mapSnapshotDoc(docId: string, data: Record<string, any>): DbSnapshotRecord {
  return {
    id: String(data.id || docId),
    label: String(data.label || 'Database Snapshot'),
    triggerAction: String(data.triggerAction || 'manual_snapshot'),
    formulaCount: Number(data.formulaCount || 0),
    chunkCount: Number(data.chunkCount || 0),
    createdByUid: String(data.createdByUid || ''),
    createdByName: String(data.createdByName || 'Admin'),
    createdByEmail: typeof data.createdByEmail === 'string' ? data.createdByEmail : undefined,
    payloadJson: typeof data.payloadJson === 'string' ? data.payloadJson : undefined,
    source: 'cloud',
    createdAt: data.createdAt,
    timestampMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
  };
}

/**
 * Real-time Cloud Firestore listener for database snapshots.
 * Works for all admin accounts and all users (even after clearing cookies/reloading).
 */
export function subscribeDatabaseSnapshots(
  onUpdate: (snapshots: DbSnapshotRecord[]) => void,
  onError?: (err: unknown) => void
) {
  const path = 'db_snapshots';
  return onSnapshot(
    query(collection(db, path), orderBy('createdAt', 'desc'), limit(30)),
    (snap) => {
      const list: DbSnapshotRecord[] = [];
      snap.forEach((docSnap) => {
        list.push(mapSnapshotDoc(docSnap.id, docSnap.data()));
      });
      onUpdate(list);
    },
    (err) => {
      if (onError) onError(err);
      else console.warn('Firestore snapshots listener warning:', err);
    }
  );
}

export async function fetchCloudSnapshotsOnly(): Promise<DbSnapshotRecord[]> {
  const path = 'db_snapshots';
  try {
    const snapsSnap = await getDocs(
      query(collection(db, path), orderBy('createdAt', 'desc'), limit(30))
    );
    const list: DbSnapshotRecord[] = [];
    snapsSnap.forEach((d) => {
      list.push(mapSnapshotDoc(d.id, d.data()));
    });
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function recordAdminAuditLog(entry: {
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  previousValue: unknown;
  updatedValue: unknown;
  batchId?: string;
}): Promise<AuditLogEntry | null> {
  const user = auth.currentUser;
  if (!user) return null;
  const logId = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const prevStr = JSON.stringify(entry.previousValue ?? null).slice(0, 48000);
  const nextStr = JSON.stringify(entry.updatedValue ?? null).slice(0, 48000);
  const payload: Record<string, unknown> = {
    id: logId,
    action: entry.action.slice(0, 64),
    targetType: entry.targetType.slice(0, 64),
    targetId: entry.targetId.slice(0, 128),
    summary: entry.summary.slice(0, 1000),
    editorUid: user.uid,
    editorEmail: (user.email || 'admin').slice(0, 160),
    previousValueJson: prevStr,
    updatedValueJson: nextStr,
    createdAt: serverTimestamp(),
  };
  if (entry.batchId) payload.batchId = entry.batchId.slice(0, 128);
  const path = `audit_logs/${logId}`;
  try {
    await setDoc(doc(db, 'audit_logs', logId), payload);
    return {
      ...(payload as unknown as AuditLogEntry),
      timestampMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveFormulaToCanonicalDb(
  rec: FormulaRecord,
  previousRec: FormulaRecord | null = null,
  actionType: 'create' | 'update' = 'update'
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required to write to canonical database.');
  const path = `formulas/${rec.id}`;
  let isCreate = actionType === 'create' || !previousRec;
  try {
    const existingSnap = await getDoc(doc(db, 'formulas', rec.id));
    isCreate = !existingSnap.exists();
    const nextVersion = isCreate
      ? Math.max(1, Math.round(Number(rec.version) || 1))
      : Math.max((existingSnap.data()?.version || 1) + 1, Math.round(Number(rec.version) || 1));
    const payload = toFirestoreFormulaPayload({ ...rec, version: nextVersion }, user.uid, isCreate);
    if (!isCreate && existingSnap.data()?.createdAt) {
      payload.createdAt = existingSnap.data()!.createdAt;
    }
    await setDoc(doc(db, 'formulas', String(payload.id)), payload);
    try {
      await recordAdminAuditLog({
        action: isCreate ? 'create' : 'update',
        targetType: 'formula',
        targetId: String(payload.id),
        summary: `${isCreate ? 'Created' : 'Updated'} formula "${rec.name}" (${rec.subject}${rec.branch ? ' • ' + rec.branch : ''})`,
        previousValue: previousRec ? { ...previousRec, mastery: undefined } : null,
        updatedValue: { ...rec, mastery: undefined },
      });
    } catch {
      // Non-blocking audit log write
    }
  } catch (error) {
    handleFirestoreError(error, isCreate ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteFormulaFromCanonicalDb(rec: FormulaRecord): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required to delete from canonical database.');
  const path = `formulas/${rec.id}`;
  try {
    await deleteDoc(doc(db, 'formulas', rec.id));
    try {
      await recordAdminAuditLog({
        action: 'delete',
        targetType: 'formula',
        targetId: rec.id,
        summary: `Deleted formula "${rec.name}" (${rec.id})`,
        previousValue: { ...rec, mastery: undefined },
        updatedValue: null,
      });
    } catch {
      // Non-blocking audit log write
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function batchWriteFormulasToCanonicalDb(
  records: FormulaRecord[],
  summaryLabel: string,
  actionName = 'bulk_update'
): Promise<number> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required for batch database operations.');
  if (records.length === 0) return 0;

  const chunkSize = 40;
  let totalWritten = 0;
  const batchId = `batch-${Date.now()}`;

  for (let i = 0; i < records.length; i += chunkSize) {
    const slice = records.slice(i, i + chunkSize);
    const existingSnaps = await Promise.all(
      slice.map((rec) => getDoc(doc(db, 'formulas', rec.id)))
    );
    const batch = writeBatch(db);
    for (let j = 0; j < slice.length; j++) {
      const rec = slice[j];
      const snap = existingSnaps[j];
      const isCreate = !snap.exists();
      const payload = toFirestoreFormulaPayload(
        { ...rec, version: isCreate ? 1 : (snap.data()?.version || 1) + 1 },
        user.uid,
        isCreate
      );
      if (!isCreate && snap.data()?.createdAt) {
        payload.createdAt = snap.data()!.createdAt;
      }
      batch.set(doc(db, 'formulas', String(payload.id)), payload);
      totalWritten++;
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'formulas');
    }
  }

  try {
    await recordAdminAuditLog({
      action: actionName,
      targetType: 'batch',
      targetId: batchId,
      summary: `${summaryLabel} (${totalWritten} formula records written)`,
      previousValue: { count: records.length },
      updatedValue: { writtenIds: records.map((r) => r.id).slice(0, 50) },
      batchId,
    });
  } catch {
    // Non-blocking audit log write
  }

  return totalWritten;
}

export async function batchDeleteFormulasFromCanonicalDb(
  idsToDelete: string[],
  summaryLabel = 'Bulk delete formula records'
): Promise<number> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required for batch delete operations.');
  if (idsToDelete.length === 0) return 0;

  const chunkSize = 40;
  let totalDeleted = 0;
  const batchId = `delbatch-${Date.now()}`;

  for (let i = 0; i < idsToDelete.length; i += chunkSize) {
    const slice = idsToDelete.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    for (const id of slice) {
      batch.delete(doc(db, 'formulas', id));
      totalDeleted++;
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'formulas');
    }
  }

  try {
    await recordAdminAuditLog({
      action: 'delete',
      targetType: 'batch',
      targetId: batchId,
      summary: `${summaryLabel} (${totalDeleted} formula records deleted)`,
      previousValue: { deletedIds: idsToDelete.slice(0, 50) },
      updatedValue: null,
      batchId,
    });
  } catch {
    // Non-blocking audit log write
  }

  return totalDeleted;
}

/**
 * Replaces the canonical Cloud Firestore formula collection so it matches `restoredRecords`
 * exactly (upserts every restored record and deletes any stale cloud docs not in the snapshot).
 */
export async function replaceCanonicalFormulasInCloud(
  restoredRecords: FormulaRecord[],
  summaryLabel: string,
  actionName = 'rollback'
): Promise<{ written: number; deleted: number }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required to update canonical cloud database.');

  const existingIds: string[] = [];
  try {
    const snap = await getDocs(query(collection(db, 'formulas'), limit(2000)));
    snap.forEach((d) => existingIds.push(d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'formulas');
  }

  const written = await batchWriteFormulasToCanonicalDb(restoredRecords, summaryLabel, actionName);

  const restoredIdSet = new Set(restoredRecords.map((r) => r.id));
  const staleIds = existingIds.filter((id) => !restoredIdSet.has(id));
  const deleted =
    staleIds.length > 0
      ? await batchDeleteFormulasFromCanonicalDb(
          staleIds,
          `${summaryLabel} (cleanup stale records)`
        )
      : 0;

  return { written, deleted };
}

/**
 * Creates a durable, chunked Cloud Firestore snapshot under /db_snapshots/{snapshotId}
 * and /db_snapshots/{snapshotId}/chunks/{chunkId} so snapshots never truncate or fail 1MB limits,
 * persist across reloads/cookie clears, and are visible to every admin and user.
 */
export async function createDatabaseSnapshot(
  formulas: FormulaRecord[],
  label: string,
  triggerAction = 'manual_snapshot'
): Promise<DbSnapshotRecord> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Administrator sign-in required to save snapshots to Cloud Firestore.');
  }

  const snapshotId = `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const chunks = chunkFormulasForSnapshot(formulas, 35, 360000);
  const totalFormulaCount = chunks.reduce((acc, ch) => acc + ch.items.length, 0);
  const createdByName = formatNonPiiCreatorLabel(user.displayName, user.email);
  const safeLabel = (label.trim() || `Snapshot (${totalFormulaCount} records)`).slice(0, 240);
  const safeTrigger = (triggerAction.trim() || 'manual_snapshot').slice(0, 80);

  const metadataPayload = {
    id: snapshotId,
    label: safeLabel,
    triggerAction: safeTrigger,
    formulaCount: totalFormulaCount,
    chunkCount: chunks.length,
    createdByUid: user.uid,
    createdByName,
    createdAt: serverTimestamp(),
  };

  const path = `db_snapshots/${snapshotId}`;

  try {
    if (chunks.length <= 10) {
      // Single atomic batch for up to ~350 formulas
      const batch = writeBatch(db);
      batch.set(doc(db, 'db_snapshots', snapshotId), metadataPayload);
      for (const ch of chunks) {
        const chunkId = `chunk-${String(ch.chunkIndex).padStart(3, '0')}`;
        batch.set(doc(db, 'db_snapshots', snapshotId, 'chunks', chunkId), {
          id: chunkId,
          snapshotId,
          chunkIndex: ch.chunkIndex,
          formulaCount: ch.items.length,
          items: ch.items,
          createdByUid: user.uid,
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } else {
      // Multi-batch commit for very large databases (> 350 formulas)
      await setDoc(doc(db, 'db_snapshots', snapshotId), metadataPayload);
      const batchSize = 8;
      for (let i = 0; i < chunks.length; i += batchSize) {
        const slice = chunks.slice(i, i + batchSize);
        const batch = writeBatch(db);
        for (const ch of slice) {
          const chunkId = `chunk-${String(ch.chunkIndex).padStart(3, '0')}`;
          batch.set(doc(db, 'db_snapshots', snapshotId, 'chunks', chunkId), {
            id: chunkId,
            snapshotId,
            chunkIndex: ch.chunkIndex,
            formulaCount: ch.items.length,
            items: ch.items,
            createdByUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  try {
    await recordAdminAuditLog({
      action: 'snapshot',
      targetType: 'snapshot',
      targetId: snapshotId,
      summary: `Created Cloud Firestore snapshot "${safeLabel}" (${totalFormulaCount} formulas across ${chunks.length} chunk(s))`,
      previousValue: null,
      updatedValue: { snapshotId, formulaCount: totalFormulaCount, chunkCount: chunks.length },
    });
  } catch {
    // Non-blocking audit log write
  }

  return {
    id: snapshotId,
    label: safeLabel,
    triggerAction: safeTrigger,
    formulaCount: totalFormulaCount,
    chunkCount: chunks.length,
    createdByUid: user.uid,
    createdByName,
    source: 'cloud',
    timestampMs: Date.now(),
  };
}

/**
 * Loads the complete list of formulas stored in a snapshot (supporting both new chunked
 * Cloud Firestore snapshots and legacy single-document payloadJson snapshots).
 */
export async function loadSnapshotFormulas(snapshot: DbSnapshotRecord): Promise<FormulaRecord[]> {
  if (snapshot.source === 'local' && snapshot.payloadJson) {
    return reassembleSnapshotFormulas([], snapshot.payloadJson);
  }

  const chunksPath = `db_snapshots/${snapshot.id}/chunks`;
  try {
    const chunksSnap = await getDocs(
      query(
        collection(db, 'db_snapshots', snapshot.id, 'chunks'),
        orderBy('chunkIndex', 'asc'),
        limit(200)
      )
    );

    if (!chunksSnap.empty) {
      const chunks: Array<{ chunkIndex?: number; items?: unknown[] }> = [];
      chunksSnap.forEach((d) => {
        const data = d.data();
        chunks.push({
          chunkIndex: Number(data.chunkIndex ?? 0),
          items: Array.isArray(data.items) ? data.items : [],
        });
      });
      return reassembleSnapshotFormulas(chunks);
    }

    // Legacy fallback: single-doc payloadJson
    if (snapshot.payloadJson) {
      return reassembleSnapshotFormulas([], snapshot.payloadJson);
    }

    const docSnap = await getDoc(doc(db, 'db_snapshots', snapshot.id));
    if (docSnap.exists() && typeof docSnap.data()?.payloadJson === 'string') {
      return reassembleSnapshotFormulas([], docSnap.data()!.payloadJson);
    }
    return [];
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, chunksPath);
  }
}

export async function deleteDatabaseSnapshot(snapshotId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required to delete cloud snapshots.');
  const path = `db_snapshots/${snapshotId}`;
  try {
    const chunksSnap = await getDocs(
      query(collection(db, 'db_snapshots', snapshotId, 'chunks'), limit(200))
    );
    const chunkDocs = chunksSnap.docs;
    for (let i = 0; i < chunkDocs.length; i += 40) {
      const batch = writeBatch(db);
      chunkDocs.slice(i, i + 40).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(doc(db, 'db_snapshots', snapshotId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchAuditLogsAndSnapshots(isAdminUser = true): Promise<{
  logs: AuditLogEntry[];
  snapshots: DbSnapshotRecord[];
  mappings: SavedImportMappingPreset[];
}> {
  const snapshots = await fetchCloudSnapshotsOnly().catch(() => [] as DbSnapshotRecord[]);

  const user = auth.currentUser;
  if (!user || !isAdminUser) {
    return { logs: [], snapshots, mappings: [] };
  }

  try {
    const [logsSnap, mapsSnap] = await Promise.all([
      getDocs(query(collection(db, 'audit_logs'), orderBy('createdAt', 'desc'), limit(50))),
      getDocs(query(collection(db, 'import_mappings'), limit(100))),
    ]);

    const logs: AuditLogEntry[] = [];
    logsSnap.forEach((d) => {
      const data = d.data();
      logs.push({
        ...(data as AuditLogEntry),
        timestampMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
      });
    });

    const mappings: SavedImportMappingPreset[] = [];
    mapsSnap.forEach((d) => {
      const data = d.data();
      try {
        mappings.push({
          id: d.id,
          name: data.name,
          format: data.format,
          mapping: JSON.parse(data.mappingJson || '{}'),
          defaults: JSON.parse(data.defaultsJson || '{}'),
          createdByUid: data.createdByUid,
        });
      } catch {
        // Skip malformed preset
      }
    });

    return { logs, snapshots, mappings };
  } catch {
    return { logs: [], snapshots, mappings: [] };
  }
}

export async function saveImportMappingPresetToDb(
  preset: SavedImportMappingPreset
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const path = `import_mappings/${preset.id}`;
  try {
    await setDoc(doc(db, 'import_mappings', preset.id), {
      id: preset.id,
      name: preset.name.slice(0, 120),
      format: preset.format.slice(0, 32),
      mappingJson: JSON.stringify(preset.mapping).slice(0, 9500),
      defaultsJson: JSON.stringify(preset.defaults).slice(0, 9500),
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncUserFormulaProgressToCloud(
  formulaId: string,
  mastery: MasteryRecord
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const path = `users/${user.uid}/progress/${formulaId}`;
  try {
    await setDoc(doc(db, 'users', user.uid, 'progress', formulaId), {
      userId: user.uid,
      formulaId: formulaId.slice(0, 128),
      attempts: Math.max(0, Math.round(mastery.attempts || 0)),
      correctCount: Math.max(0, Math.round(mastery.correctCount || 0)),
      incorrectCount: Math.max(0, Math.round(mastery.incorrectCount || 0)),
      avgResponseTimeMs: Math.max(0, Math.round(mastery.avgResponseTimeMs || 0)),
      lastResponseTimeMs: Math.max(0, Math.round(mastery.lastResponseTimeMs || 0)),
      lastSuccessfulRecall: mastery.lastSuccessfulRecall || null,
      recentPerformance: (mastery.recentPerformance || []).slice(0, 10),
      recognitionMastery: Math.max(0, Math.min(100, Math.round(mastery.recognitionMastery || 0))),
      recallMastery: Math.max(0, Math.min(100, Math.round(mastery.recallMastery || 0))),
      masteryEstimate: Math.max(0, Math.min(100, Math.round(mastery.masteryEstimate || 0))),
      fsrsStability: Math.max(0, Number(mastery.fsrsStability || 0)),
      fsrsDifficulty: Math.max(1, Math.min(10, Number(mastery.fsrsDifficulty || 5))),
      nextReviewDate: mastery.nextReviewDate ? Math.round(mastery.nextReviewDate) : null,
      mistakeHistory: mastery.mistakeHistory || {},
      confusedWithIds: mastery.confusedWithIds || {},
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking sync when user is practicing
  }
}

/**
 * Hydrates per-user FSRS progress records from Firestore (`/users/{uid}/progress`).
 * Fixes the cloud progress read gap so returning users recover their FSRS state across devices/reloads.
 */
export async function fetchUserFormulaProgressFromCloud(
  explicitUid?: string
): Promise<Record<string, MasteryRecord>> {
  const user = auth.currentUser;
  const uid = explicitUid || user?.uid;
  if (!uid || !user || !user.emailVerified || user.uid !== uid) return {};

  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'progress'), where('userId', '==', uid), limit(2000))
    );
    const out: Record<string, MasteryRecord> = {};
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const formulaId = String(data.formulaId || docSnap.id);
      out[formulaId] = {
        formulaId,
        attempts: Number(data.attempts || 0),
        correctCount: Number(data.correctCount || 0),
        incorrectCount: Number(data.incorrectCount || 0),
        avgResponseTimeMs: Number(data.avgResponseTimeMs || 0),
        lastResponseTimeMs: Number(data.lastResponseTimeMs || 0),
        lastSuccessfulRecall:
          typeof data.lastSuccessfulRecall === 'number' ? data.lastSuccessfulRecall : null,
        recentPerformance: Array.isArray(data.recentPerformance) ? data.recentPerformance : [],
        recognitionMastery: Number(data.recognitionMastery || 0),
        recallMastery: Number(data.recallMastery || 0),
        masteryEstimate: Number(data.masteryEstimate || 0),
        fsrsStability: Number(data.fsrsStability || 0),
        fsrsDifficulty: Number(data.fsrsDifficulty || 5),
        nextReviewDate: typeof data.nextReviewDate === 'number' ? data.nextReviewDate : null,
        mistakeHistory: (data.mistakeHistory || {}) as MasteryRecord['mistakeHistory'],
        confusedWithIds: (data.confusedWithIds || {}) as Record<string, number>,
      };
    });
    return out;
  } catch (error) {
    console.warn('Could not hydrate user FSRS progress from Firestore:', error);
    return {};
  }
}

// =========================================================================
// STAGED v1.2.0 RELATIONAL CHAPTER PACKAGE PUBLISHING (Recoverable)
// =========================================================================

/**
 * Publishes a validated v1.2.0 RelationalChapterPackage + projected FormulaRecords
 * using a two-phase staged protocol:
 *  1. Write `/chapter_packages/{chapterId}` with `publishState: 'staging'`
 *  2. Write chunked relational dataset documents under `/chapter_packages/{chapterId}/chunks`
 *  3. Batch-upsert projected FormulaRecords into `/formulas` (preserving stable IDs)
 *  4. Flip `/chapter_packages/{chapterId}` to `publishState: 'published'`
 *  5. Record `/import_batches/{batchId}` and `/audit_logs/{logId}`
 *
 * Partially failed imports remain in `'staging'` (hidden from students) and are
 * recoverable via the pre-import database snapshot.
 */
export async function publishRelationalChapterPackageToCloud(
  pkg: RelationalChapterPackage,
  formulasToWrite: FormulaRecord[],
  meta: {
    batchId: string;
    addedCount: number;
    updatedCount: number;
    unchangedCount: number;
    conflictCount: number;
  }
): Promise<{ stagedOnly: boolean; published: boolean }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required to publish relational chapters.');

  const safeChapterId = pkg.chapterId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 64);
  const pkgRef = doc(db, 'chapter_packages', safeChapterId);
  const chunks = chunkRelationalDatasetJson(pkg.dataset, 300000);
  if (chunks.length === 0) {
    throw new Error('Relational chapter package dataset is empty.');
  }

  let existingCreatedAt: unknown = null;
  let existingChunkCount = 0;
  try {
    const existingSnap = await getDoc(pkgRef);
    if (existingSnap.exists()) {
      existingCreatedAt = existingSnap.data()?.createdAt || null;
      existingChunkCount = Number(existingSnap.data()?.chunkCount || 0);
    }
  } catch {
    existingCreatedAt = null;
  }

  const basePkgPayload: Record<string, unknown> = {
    chapterId: safeChapterId,
    schemaVersion: String(pkg.schemaVersion || '1.2.0').slice(0, 32),
    contentVersion: String(pkg.contentVersion || '1.0.0').slice(0, 64),
    subject: String(pkg.subject || 'Mathematics').slice(0, 80),
    chapterName: String(pkg.chapterName || safeChapterId).slice(0, 160),
    sourceHandbook: String(pkg.sourceHandbook || pkg.sourceFilename || 'Workbook').slice(0, 240),
    sourceFilename: String(pkg.sourceFilename || 'workbook.xlsx').slice(0, 240),
    extractionDate: String(pkg.extractionDate || '').slice(0, 32),
    validationStatus: String(pkg.validationStatus || 'passed').slice(0, 32),
    idempotencyKey: String(pkg.idempotencyKey || `${safeChapterId}-${Date.now()}`).slice(0, 200),
    chunkCount: chunks.length,
    entityCounts: pkg.entityCounts,
    publishedFormulaIds: (pkg.publishedFormulaIds || []).slice(0, 2000),
    updatedByUid: user.uid.slice(0, 128),
    sourceType: pkg.sourceType === 'local' || pkg.sourceType === 'google-drive' ? pkg.sourceType : null,
    sourceSpreadsheetId: pkg.sourceSpreadsheetId ? String(pkg.sourceSpreadsheetId).slice(0, 200) : null,
    sourceFileId: pkg.sourceFileId ? String(pkg.sourceFileId).slice(0, 200) : null,
    sourceSheetUrl: pkg.sourceSheetUrl ? String(pkg.sourceSheetUrl).slice(0, 500) : null,
    lastSyncedAtMs: typeof pkg.lastSyncedAtMs === 'number' && Number.isFinite(pkg.lastSyncedAtMs) ? pkg.lastSyncedAtMs : null,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  // Phase 1: Stage parent metadata
  await setDoc(pkgRef, {
    ...basePkgPayload,
    publishState: 'staging',
    updatedAt: serverTimestamp(),
  });

  // Fetch the persisted createdAt timestamp so Phase 4 update satisfies `incoming().createdAt == existing().createdAt`
  const stagedSnap = await getDoc(pkgRef);
  const committedCreatedAt = stagedSnap.data()?.createdAt || existingCreatedAt;

  // Phase 2: Write chunked relational tables
  for (let i = 0; i < chunks.length; i += 20) {
    const batch = writeBatch(db);
    chunks.slice(i, i + 20).forEach((ch) => {
      const chunkId = `chunk-${String(ch.chunkIndex).padStart(4, '0')}`;
      batch.set(doc(db, 'chapter_packages', safeChapterId, 'chunks', chunkId), {
        id: chunkId,
        chapterId: safeChapterId,
        chunkIndex: ch.chunkIndex,
        payloadPart: ch.payloadPart,
        createdByUid: user.uid.slice(0, 128),
        createdAt: serverTimestamp(),
      });
    });
    await batch.commit();
  }

  // Delete any stale trailing chunks from a previous larger version
  if (existingChunkCount > chunks.length) {
    const deleteBatch = writeBatch(db);
    for (let idx = chunks.length; idx < existingChunkCount; idx++) {
      const oldChunkId = `chunk-${String(idx).padStart(4, '0')}`;
      deleteBatch.delete(doc(db, 'chapter_packages', safeChapterId, 'chunks', oldChunkId));
    }
    await deleteBatch.commit().catch(() => {
      // Non-fatal cleanup
    });
  }

  // Phase 3: Batch-upsert projected canonical formulas (preserving stable IDs)
  if (formulasToWrite.length > 0) {
    await batchWriteFormulasToCanonicalDb(
      formulasToWrite,
      `Published v${pkg.schemaVersion} relational chapter ${pkg.chapterName} (${safeChapterId})`,
      'import_v120'
    );
  }

  // Record idempotent import batch metadata
  await setDoc(doc(db, 'import_batches', meta.batchId), {
    id: meta.batchId,
    idempotencyKey: pkg.idempotencyKey.slice(0, 200),
    filename: pkg.sourceFilename.slice(0, 240),
    mode: 'v1.2.0_relational',
    addedCount: meta.addedCount,
    updatedCount: meta.updatedCount,
    skippedCount: meta.unchangedCount + meta.conflictCount,
    createdByUid: user.uid.slice(0, 128),
    createdAt: serverTimestamp(),
  });

  // Phase 4: Promote chapter package from staging -> published
  await setDoc(pkgRef, {
    ...basePkgPayload,
    createdAt: committedCreatedAt || serverTimestamp(),
    publishState: 'published',
    updatedAt: serverTimestamp(),
  });

  // Phase 5: Record audit log
  await recordAdminAuditLog({
    action: 'import',
    targetType: 'batch',
    targetId: safeChapterId,
    summary: `Published v${pkg.schemaVersion} relational chapter ${pkg.chapterName} (${safeChapterId}, v${pkg.contentVersion}): +${meta.addedCount} new, ${meta.updatedCount} updated, ${meta.unchangedCount} unchanged, ${meta.conflictCount} conflicts.`,
    previousValue: null,
    updatedValue: {
      chapterId: safeChapterId,
      schemaVersion: pkg.schemaVersion,
      contentVersion: pkg.contentVersion,
      entityCounts: pkg.entityCounts,
    },
    batchId: meta.batchId,
  });

  return { stagedOnly: false, published: true };
}

/**
 * Fetches published v1.2.0 relational chapter packages from Firestore.
 */
export async function fetchPublishedRelationalPackagesFromCloud(): Promise<RelationalChapterPackage[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'chapter_packages'),
        where('publishState', '==', 'published'),
        limit(100)
      )
    );
    const packages: RelationalChapterPackage[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      try {
        const chunksSnap = await getDocs(
          query(collection(db, 'chapter_packages', d.id, 'chunks'), limit(100))
        );
        const chunks = chunksSnap.docs.map((c) => c.data() as { chunkIndex?: number; payloadPart?: string });
        const dataset = reassembleRelationalDatasetJson(chunks);
        if (!dataset) continue;
        packages.push({
          chapterId: String(data.chapterId || d.id),
          schemaVersion: String(data.schemaVersion || '1.2.0'),
          contentVersion: String(data.contentVersion || '1.0.0'),
          subject: String(data.subject || 'Mathematics'),
          chapterName: String(data.chapterName || d.id),
          sourceHandbook: String(data.sourceHandbook || ''),
          sourceFilename: String(data.sourceFilename || ''),
          extractionDate: String(data.extractionDate || ''),
          validationStatus: String(data.validationStatus || 'passed'),
          publishState: 'published',
          idempotencyKey: String(data.idempotencyKey || ''),
          entityCounts: data.entityCounts,
          publishedFormulaIds: Array.isArray(data.publishedFormulaIds) ? data.publishedFormulaIds : [],
          updatedByUid: data.updatedByUid,
          updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          sourceType:
            data.sourceType === 'local' || data.sourceType === 'google-drive'
              ? data.sourceType
              : undefined,
          sourceSpreadsheetId:
            typeof data.sourceSpreadsheetId === 'string' && data.sourceSpreadsheetId.trim()
              ? data.sourceSpreadsheetId
              : null,
          sourceFileId:
            typeof data.sourceFileId === 'string' && data.sourceFileId.trim()
              ? data.sourceFileId
              : null,
          sourceSheetUrl:
            typeof data.sourceSheetUrl === 'string' && data.sourceSheetUrl.trim()
              ? data.sourceSheetUrl
              : null,
          lastSyncedAtMs:
            typeof data.lastSyncedAtMs === 'number' && Number.isFinite(data.lastSyncedAtMs)
              ? data.lastSyncedAtMs
              : null,
          dataset,
        });
      } catch {
        // Skip unreadable package
      }
    }
    return packages;
  } catch {
    return [];
  }
}

// =========================================================================
// GOOGLE DRIVE INTEGRATION (Client-Side Bearer Token + Confirmation Guard)
// =========================================================================
export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
}

export async function listDriveFormulaFiles(): Promise<DriveFileSummary[]> {
  const token = getAccessToken();
  if (!token) throw new Error('NEEDS_GOOGLE_AUTH');
  const q = encodeURIComponent(
    "trashed = false and (mimeType = 'application/vnd.google-apps.spreadsheet' or mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' or mimeType = 'application/vnd.ms-excel' or mimeType = 'application/json' or name contains 'formulingo' or name contains 'Formula')"
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=30&fields=files(id,name,mimeType,modifiedTime,size)&orderBy=modifiedTime desc`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (res.status === 401) {
    invalidateAccessToken();
    throw new Error('TOKEN_EXPIRED');
  }
  if (!res.ok) {
    throw new Error(`Google Drive API error (${res.status})`);
  }
  const data = await res.json();
  return Array.isArray(data.files) ? data.files : [];
}

export async function saveBackupToGoogleDrive(
  filename: string,
  jsonPayload: unknown,
  existingFileId?: string
): Promise<DriveFileSummary> {
  const token = getAccessToken();
  if (!token) throw new Error('NEEDS_GOOGLE_AUTH');

  const metadata = {
    name: filename,
    mimeType: 'application/json',
  };
  const fileContent = JSON.stringify(jsonPayload, null, 2);
  const boundary = '-------formulingo_drive_boundary_' + Date.now();
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${fileContent}\r\n` +
    `--${boundary}--`;

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,mimeType,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime';

  const res = await fetch(url, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(`Google Drive upload failed (${res.status})`);
  }
  return await res.json();
}

export async function downloadDriveFileAsArrayBuffer(fileId: string): Promise<ArrayBuffer> {
  const token = getAccessToken();
  if (!token) throw new Error('NEEDS_GOOGLE_AUTH');
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    throw new Error(`Google Drive download failed (${res.status})`);
  }
  return await res.arrayBuffer();
}

export async function deleteDriveFileById(fileId: string): Promise<void> {
  const token = getAccessToken();
  if (!token) throw new Error('NEEDS_GOOGLE_AUTH');
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    throw new Error(`Google Drive delete failed (${res.status})`);
  }
}
