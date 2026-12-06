import type { User } from 'firebase/auth';
import {
  doc,
  getDoc,
  increment,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';

export interface AutoFeedbackLocalItem {
  id: string;
  type: 'evolution' | 'bug';
  comment: string;
  createdAt: string;
  synced: boolean;
  context?: string;
  tags?: string[];
  fingerprint?: string;
}

export interface AutoErrorReporterConfig {
  appId: string;
  appName: string;
  storageKey: string;
  getDb: () => Firestore | null;
  getUser: () => User | null;
  getContext?: () => string;
  onLocalChange?: () => void;
}

const FINGERPRINT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_FINGERPRINTS = 100;
const MAX_REPORTS_PER_MINUTE = 5;
const MAX_REPORTS_PER_SESSION = 10;

const IGNORED_MESSAGE_PATTERNS: RegExp[] = [
  /^script error\.?$/i,
  /resizeobserver loop/i,
  /non-error promise rejection captured/i,
  /loading chunk \d+ failed/i,
  /chunkloaderror/i,
  /networkerror when attempting to fetch resource/i,
  /failed to fetch/i,
  /load failed/i,
  /the operation was aborted/i,
];

const IGNORED_SOURCE_PATTERNS: RegExp[] = [
  /chrome-extension:\/\//i,
  /moz-extension:\/\//i,
  /safari-extension:\/\//i,
  /safari-web-extension:\/\//i,
  /autoErrorReporter\.(ts|js)\b/i,
  /hub_feedbacks/i,
];

function fnv1aHex(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function normalizeErrorText(text: string): string {
  return text
    .replace(/:\d+:\d+/g, '')
    .replace(/https?:\/\/[^\s)]+/gi, (url) => {
      try {
        const u = new URL(url);
        const file = u.pathname.split('/').pop() || u.pathname;
        return file.replace(/-[a-z0-9_-]{6,}\.(js|ts|tsx|css)$/i, '.$1');
      } catch {
        return '<url>';
      }
    })
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 240);
}

export function extractTopStackFrame(stack?: string): string {
  if (!stack) return '';
  const lines = stack
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^error:?/i.test(l) && !/^[a-z]*error:/i.test(l));
  return lines[0] ? normalizeErrorText(lines[0]) : '';
}

export function computeErrorFingerprint(
  appId: string,
  name: string,
  message: string,
  stack?: string
): string {
  const normName = (name || 'Error').trim().toLowerCase().slice(0, 60);
  const normMsg = normalizeErrorText(message);
  const topFrame = extractTopStackFrame(stack);
  const raw = `${appId}|${normName}|${normMsg}|${topFrame}`;
  return `${fnv1aHex(raw, 0x811c9dc5)}${fnv1aHex(raw, 0x9e3779b9)}`;
}

export function shouldIgnoreError(message: string, stack?: string, filename?: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length < 3) return true;
  if (IGNORED_MESSAGE_PATTERNS.some((rx) => rx.test(trimmed))) return true;
  const combinedSource = `${filename || ''}\n${stack || ''}\n${trimmed}`;
  if (IGNORED_SOURCE_PATTERNS.some((rx) => rx.test(combinedSource))) return true;
  return false;
}

export function buildAutoBugDocId(appId: string, fingerprint: string): string {
  const safeApp = appId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
  const safeFp = fingerprint.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return `auto_${safeApp}_${safeFp}`;
}

function loadFingerprintCache(cacheKey: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(cacheKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const cleaned: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && now - v < FINGERPRINT_TTL_MS) {
        cleaned[k] = v;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function saveFingerprintCache(cacheKey: string, cache: Record<string, number>): void {
  try {
    const entries = Object.entries(cache)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_STORED_FINGERPRINTS);
    localStorage.setItem(cacheKey, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors
  }
}

function loadLocalFeedbacks(storageKey: string): AutoFeedbackLocalItem[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalFeedbacks(storageKey: string, items: AutoFeedbackLocalItem[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(items.slice(0, 30)));
  } catch {
    // Ignore storage quota errors
  }
}

export async function syncAutoBugToFirestore(params: {
  db: Firestore;
  user: User;
  appId: string;
  appName: string;
  comment: string;
  context?: string;
  fingerprint: string;
}): Promise<'created' | 'incremented' | 'skipped'> {
  const { db, user, appId, appName, comment, context, fingerprint } = params;
  const email = (user.email || '').trim().toLowerCase();
  if (!email) return 'skipped';

  const docId = buildAutoBugDocId(appId, fingerprint);
  const ref = doc(db, 'hub_feedbacks', docId);
  const snap = await getDoc(ref);

  if (snap.exists()) {
    const existing = snap.data();
    const status = typeof existing.status === 'string' ? existing.status : 'open';
    if (status === 'open' || status === 'in_progress') {
      await updateDoc(ref, {
        occurrences: increment(1),
        lastOccurredAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return 'incremented';
    }
    return 'skipped';
  }

  await setDoc(ref, {
    appId,
    appName,
    type: 'bug',
    tags: ['auto'],
    fingerprint,
    occurrences: 1,
    lastOccurredAt: serverTimestamp(),
    comment: comment.slice(0, 2000),
    status: 'open',
    authorUid: user.uid,
    authorEmail: email,
    authorName: (user.displayName || '').trim().slice(0, 80),
    context: (context || '').slice(0, 300),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return 'created';
}

function formatAutoErrorComment(params: {
  source: string;
  name: string;
  message: string;
  stack?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
}): string {
  const { source, name, message, stack, filename, lineno, colno } = params;
  const lines: string[] = [`[Auto] ${name}: ${message}`];
  lines.push(`Source : ${source}`);
  if (typeof window !== 'undefined') {
    const loc = `${window.location.pathname}${window.location.hash || ''}`;
    if (loc) lines.push(`Page : ${loc}`);
  }
  if (filename) {
    const pos = lineno ? `:${lineno}${colno ? `:${colno}` : ''}` : '';
    lines.push(`Fichier : ${filename}${pos}`);
  }
  if (stack) {
    const stackLines = stack
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (stackLines.length > 0) {
      lines.push('Pile :');
      for (const sl of stackLines) lines.push(`  ${sl}`);
    }
  }
  return lines.join('\n').slice(0, 2000);
}

function extractErrorDetails(reason: unknown): { name: string; message: string; stack?: string } {
  if (reason instanceof Error) {
    return {
      name: reason.name || 'Error',
      message: reason.message || String(reason),
      stack: reason.stack,
    };
  }
  if (reason && typeof reason === 'object') {
    const obj = reason as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name : 'Error';
    const message =
      typeof obj.message === 'string'
        ? obj.message
        : (() => {
            try {
              return JSON.stringify(reason);
            } catch {
              return String(reason);
            }
          })();
    const stack = typeof obj.stack === 'string' ? obj.stack : undefined;
    return { name, message, stack };
  }
  return { name: 'Error', message: String(reason ?? '') };
}

export function installAutoErrorReporter(config: AutoErrorReporterConfig): {
  uninstall: () => void;
  reportError: (err: unknown, source?: string) => Promise<void>;
} {
  const cacheKey = `${config.storageKey}_auto_fp`;
  const sessionSeen = new Set<string>();
  const recentTimestamps: number[] = [];
  let sessionCount = 0;
  let isReporting = false;

  async function reportInternal(details: {
    source: string;
    name: string;
    message: string;
    stack?: string;
    filename?: string;
    lineno?: number;
    colno?: number;
  }): Promise<void> {
    if (isReporting) return;
    if (shouldIgnoreError(details.message, details.stack, details.filename)) return;

    const now = Date.now();
    if (sessionCount >= MAX_REPORTS_PER_SESSION) return;
    while (recentTimestamps.length > 0 && now - recentTimestamps[0] > 60_000) {
      recentTimestamps.shift();
    }
    if (recentTimestamps.length >= MAX_REPORTS_PER_MINUTE) return;

    const fingerprint = computeErrorFingerprint(
      config.appId,
      details.name,
      details.message,
      details.stack
    );

    if (sessionSeen.has(fingerprint)) return;
    const fpCache = loadFingerprintCache(cacheKey);
    if (fpCache[fingerprint]) {
      sessionSeen.add(fingerprint);
      return;
    }

    const existingLocal = loadLocalFeedbacks(config.storageKey);
    if (existingLocal.some((item) => item.fingerprint === fingerprint)) {
      sessionSeen.add(fingerprint);
      fpCache[fingerprint] = now;
      saveFingerprintCache(cacheKey, fpCache);
      return;
    }

    sessionSeen.add(fingerprint);
    fpCache[fingerprint] = now;
    saveFingerprintCache(cacheKey, fpCache);
    recentTimestamps.push(now);
    sessionCount++;

    const comment = formatAutoErrorComment(details);
    const ctx = config.getContext?.() || '';
    const db = config.getDb();
    const user = config.getUser();
    let synced = false;

    isReporting = true;
    try {
      if (db && user && user.email && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          await syncAutoBugToFirestore({
            db,
            user,
            appId: config.appId,
            appName: config.appName,
            comment,
            context: ctx,
            fingerprint,
          });
          synced = true;
        } catch {
          synced = false;
        }
      }

      const nextItem: AutoFeedbackLocalItem = {
        id: `auto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        type: 'bug',
        comment,
        createdAt: new Date().toISOString(),
        synced,
        context: ctx,
        tags: ['auto'],
        fingerprint,
      };
      const updated = [nextItem, ...loadLocalFeedbacks(config.storageKey)].slice(0, 30);
      saveLocalFeedbacks(config.storageKey, updated);
      config.onLocalChange?.();
    } finally {
      isReporting = false;
    }
  }

  const onWindowError = (event: ErrorEvent) => {
    const errObj = event.error;
    const extracted = errObj
      ? extractErrorDetails(errObj)
      : { name: 'Error', message: event.message || '', stack: undefined };
    void reportInternal({
      source: 'window.error',
      name: extracted.name,
      message: extracted.message || event.message || '',
      stack: extracted.stack,
      filename: event.filename || undefined,
      lineno: event.lineno || undefined,
      colno: event.colno || undefined,
    });
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const extracted = extractErrorDetails(event.reason);
    void reportInternal({
      source: 'unhandledrejection',
      name: extracted.name,
      message: extracted.message,
      stack: extracted.stack,
    });
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
  }

  return {
    uninstall: () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('error', onWindowError);
        window.removeEventListener('unhandledrejection', onUnhandledRejection);
      }
    },
    reportError: async (err: unknown, source = 'manual.catch') => {
      const extracted = extractErrorDetails(err);
      await reportInternal({
        source,
        name: extracted.name,
        message: extracted.message,
        stack: extracted.stack,
      });
    },
  };
}
