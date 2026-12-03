/**
 * IndexedDB Media & Token Archive for Digital Danjiki Dojo
 *
 * Persists:
 * 1. Exact captured video clips (Blob) + optional high-res keyframes sent to Gemini Decision 1,
 *    together with full modality token breakdowns (text / image / audio) and calibrated scores.
 * 2. Persistent multi-day daily token ledger (`daily_tokens`) keyed by Pacific Time date.
 *
 * Includes automatic storage-cap pruning (oldest non-incident blobs pruned first while retaining
 * token & probability metadata, protecting eating-incident clips longer).
 */

const DB_NAME = 'danjiki_dojo_archive_v1';
const DB_VERSION = 1;
const STORE_CLIPS = 'clips';
const STORE_DAILY = 'daily_tokens';
const MAX_CLIP_RECORDS = 2000;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Pure helper selecting which clip IDs should be deleted when total stored records
 * exceed `maxRecords`. Deletes oldest non-incident records first to protect incidents.
 */
export function selectRecordsToDelete(entries, maxRecords = MAX_CLIP_RECORDS) {
  if (!Array.isArray(entries) || maxRecords <= 0 || entries.length <= maxRecords) return [];
  const excess = entries.length - maxRecords;
  return [...entries]
    .sort((a, b) => {
      const aInc = a.isIncident ? 1 : 0;
      const bInc = b.isIncident ? 1 : 0;
      if (aInc !== bInc) return aInc - bInc;
      return (a.timestamp || 0) - (b.timestamp || 0);
    })
    .slice(0, excess)
    .map((e) => e.id);
}

/**
 * Pure helper selecting which clip IDs should have their media blobs stripped
 * when total stored bytes exceed `capBytes`.
 * Strips oldest non-incident clips first, then oldest incident clips if still over cap.
 */
export function selectClipsToPrune(entries, capBytes) {
  if (!Array.isArray(entries) || capBytes <= 0) return [];
  let totalBytes = 0;
  for (const e of entries) {
    totalBytes += Math.max(0, Number(e.sizeBytes) || 0);
  }
  if (totalBytes <= capBytes) return [];

  // Sort: non-incidents first, then oldest timestamp first
  const sorted = [...entries]
    .filter((e) => (Number(e.sizeBytes) || 0) > 0)
    .sort((a, b) => {
      const aInc = a.isIncident ? 1 : 0;
      const bInc = b.isIncident ? 1 : 0;
      if (aInc !== bInc) return aInc - bInc;
      return (a.timestamp || 0) - (b.timestamp || 0);
    });

  const toStrip = [];
  for (const item of sorted) {
    if (totalBytes <= capBytes) break;
    toStrip.push(item.id);
    totalBytes -= Math.max(0, Number(item.sizeBytes) || 0);
  }
  return toStrip;
}

export class MediaArchive {
  constructor() {
    this.dbPromise = null;
    this.supported = typeof globalThis.indexedDB !== 'undefined';
  }

  async open() {
    if (!this.supported) return null;
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        this.supported = false;
        resolve(null);
        return;
      }

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CLIPS)) {
          const clipStore = db.createObjectStore(STORE_CLIPS, { keyPath: 'id' });
          clipStore.createIndex('by_timestamp', 'timestamp', { unique: false });
          clipStore.createIndex('by_dateKey', 'dateKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_DAILY)) {
          db.createObjectStore(STORE_DAILY, { keyPath: 'dateKey' });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
    }).catch(() => {
      this.dbPromise = null;
      return null;
    });

    return this.dbPromise;
  }

  /**
   * Saves a captured clip record (with optional video & keyframe Blobs) and enforces capMb.
   */
  async saveClip(record, { capMb = 150 } = {}) {
    const db = await this.open();
    if (!db) return false;

    const cleanRecord = {
      id: String(record.id),
      timestamp: Number(record.timestamp) || Date.now(),
      dateKey: String(record.dateKey || ''),
      verdict: String(record.verdict || 'fasting'),
      isIncident: Boolean(record.isIncident),
      tier: String(record.tier || 'high_video'),
      resolution: String(record.resolution || 'high'),
      clipDurationSec: Number(record.clipDurationSec) || 6,
      latencyMs: Number(record.latencyMs) || 0,
      nextIntervalSec: Number(record.nextIntervalSec) || 6,
      tokens: {
        totalInput: Number(record.tokens?.totalInput) || 0,
        text: Number(record.tokens?.text) || 0,
        image: Number(record.tokens?.image) || 0,
        audio: Number(record.tokens?.audio) || 0,
        output: 0,
      },
      metrics: record.metrics ? { ...record.metrics } : {},
      mediaType: String(record.mediaType || 'video'),
      mimeType: String(record.mimeType || 'video/webm'),
      sizeBytes: Number(record.sizeBytes) || 0,
      videoBlob: record.videoBlob || null,
      keyframeBlobs: Array.isArray(record.keyframeBlobs) ? record.keyframeBlobs : [],
    };

    const writeOnce = async () => {
      const tx = db.transaction(STORE_CLIPS, 'readwrite');
      tx.objectStore(STORE_CLIPS).put(cleanRecord);
      await txDone(tx);
    };

    try {
      await writeOnce();
    } catch {
      // Likely QuotaExceededError: free half of actual stored bytes (or half of capMb, whichever is smaller) and retry once
      await this.pruneToCap(Math.max(10, Math.floor(capMb * 0.5)) * 1024 * 1024, { halveActualBytes: true });
      try {
        await writeOnce();
      } catch {
        // Still out of space: save metadata + tokens without blobs
        cleanRecord.videoBlob = null;
        cleanRecord.keyframeBlobs = [];
        cleanRecord.sizeBytes = 0;
        try {
          await writeOnce();
        } catch {
          return false;
        }
      }
    }

    await this.pruneToCap(Math.max(10, Number(capMb) || 150) * 1024 * 1024);
    return true;
  }

  /**
   * Marks an existing clip record as an eating incident (protecting it longer during pruning).
   */
  async markClipAsIncident(id, isIncident = true) {
    const db = await this.open();
    if (!db || !id) return false;
    try {
      const tx = db.transaction(STORE_CLIPS, 'readwrite');
      const store = tx.objectStore(STORE_CLIPS);
      const existing = await reqToPromise(store.get(id));
      if (existing) {
        existing.isIncident = Boolean(isIncident);
        store.put(existing);
      }
      await txDone(tx);
      return true;
    } catch {
      return false;
    }
  }

  async pruneToCap(capBytes, { halveActualBytes = false } = {}) {
    const db = await this.open();
    if (!db) return;

    try {
      const tx = db.transaction(STORE_CLIPS, 'readwrite');
      const store = tx.objectStore(STORE_CLIPS);
      const all = await reqToPromise(store.getAll());

      // 1. Cap total metadata records (deleting oldest non-incidents first, protecting incidents)
      const deleteIds = selectRecordsToDelete(all, MAX_CLIP_RECORDS);
      const deletedSet = new Set(deleteIds);
      for (const id of deleteIds) {
        store.delete(id);
      }

      const remaining = deleteIds.length > 0 ? all.filter((r) => !deletedSet.has(r.id)) : all;

      // 2. Cap total stored media blob bytes while retaining token/probability metadata
      let targetCap = capBytes;
      if (halveActualBytes) {
        const currentBytes = remaining.reduce((sum, r) => sum + Math.max(0, Number(r.sizeBytes) || 0), 0);
        if (currentBytes > 0) {
          targetCap = Math.min(capBytes, Math.max(1, Math.floor(currentBytes * 0.5)));
        }
      }
      const stripIds = selectClipsToPrune(remaining, targetCap);
      if (stripIds.length > 0) {
        const byId = new Map(remaining.map((r) => [r.id, r]));
        for (const id of stripIds) {
          const rec = byId.get(id);
          if (rec) {
            rec.videoBlob = null;
            rec.keyframeBlobs = [];
            rec.sizeBytes = 0;
            store.put(rec);
          }
        }
      }
      await txDone(tx);
    } catch {
      // Ignore pruning errors cleanly
    }
  }

  /**
   * Upserts daily token usage breakdown in IndexedDB so multi-day token history survives across days.
   */
  async recordDailyTokens({
    dateKey,
    totalInput = 0,
    text = 0,
    image = 0,
    audio = 0,
    tier = 'high_video',
    savedDelta = 0,
    requestDelta = 1,
  }) {
    const db = await this.open();
    if (!db || !dateKey) return false;
    try {
      const tx = db.transaction(STORE_DAILY, 'readwrite');
      const store = tx.objectStore(STORE_DAILY);
      const prev = (await reqToPromise(store.get(dateKey))) || {
        dateKey,
        requests: 0,
        totalTokens: 0,
        textTokens: 0,
        imageTokens: 0,
        audioTokens: 0,
        savedByBackoff: 0,
        tierCounts: {},
        updatedAt: Date.now(),
      };

      prev.requests += Math.max(0, Number(requestDelta) || 0);
      prev.totalTokens += Math.max(0, Math.round(Number(totalInput) || 0));
      prev.textTokens += Math.max(0, Math.round(Number(text) || 0));
      prev.imageTokens += Math.max(0, Math.round(Number(image) || 0));
      prev.audioTokens += Math.max(0, Math.round(Number(audio) || 0));
      prev.savedByBackoff += Math.max(0, Math.round(Number(savedDelta) || 0));
      if (requestDelta > 0 && tier) {
        prev.tierCounts = prev.tierCounts || {};
        prev.tierCounts[tier] = (prev.tierCounts[tier] || 0) + requestDelta;
      }
      prev.updatedAt = Date.now();
      store.put(prev);
      await txDone(tx);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Fetches one full clip record (including videoBlob & keyframeBlobs) for playback/download.
   */
  async getClip(id) {
    const db = await this.open();
    if (!db || !id) return null;
    try {
      const tx = db.transaction(STORE_CLIPS, 'readonly');
      return (await reqToPromise(tx.objectStore(STORE_CLIPS).get(id))) || null;
    } catch {
      return null;
    }
  }

  /**
   * Returns lightweight metadata summaries (newest first, omitting Blobs) plus aggregate stats.
   */
  async listSummaries(limit = 80) {
    const db = await this.open();
    if (!db) {
      return {
        clips: [],
        dailyHistory: [],
        stats: {
          savedVideoCount: 0,
          totalMediaBytes: 0,
          lifetimeRequests: 0,
          lifetimeTokens: 0,
          lifetimeTextTokens: 0,
          lifetimeImageTokens: 0,
          lifetimeAudioTokens: 0,
        },
      };
    }

    try {
      const tx = db.transaction([STORE_CLIPS, STORE_DAILY], 'readonly');
      const [allClips, allDaily] = await Promise.all([
        reqToPromise(tx.objectStore(STORE_CLIPS).getAll()),
        reqToPromise(tx.objectStore(STORE_DAILY).getAll()),
      ]);

      let savedVideoCount = 0;
      let totalMediaBytes = 0;

      const sortedClips = [...allClips].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      const summaries = [];
      for (const c of sortedClips) {
        const hasMedia = Boolean(c.videoBlob || (Array.isArray(c.keyframeBlobs) && c.keyframeBlobs.length > 0));
        if (hasMedia) {
          savedVideoCount += 1;
          totalMediaBytes += Math.max(0, Number(c.sizeBytes) || 0);
        }
        if (summaries.length < limit) {
          summaries.push({
            id: c.id,
            timestamp: c.timestamp,
            dateKey: c.dateKey,
            verdict: c.verdict,
            isIncident: Boolean(c.isIncident),
            tier: c.tier,
            resolution: c.resolution,
            clipDurationSec: c.clipDurationSec,
            latencyMs: c.latencyMs,
            nextIntervalSec: c.nextIntervalSec,
            tokens: c.tokens,
            metrics: c.metrics,
            mediaType: c.mediaType,
            mimeType: c.mimeType,
            sizeBytes: c.sizeBytes,
            hasVideo: Boolean(c.videoBlob),
            keyframeCount: Array.isArray(c.keyframeBlobs) ? c.keyframeBlobs.length : 0,
          });
        }
      }

      const dailyHistory = [...allDaily].sort((a, b) => String(b.dateKey).localeCompare(String(a.dateKey)));
      let lifetimeRequests = 0;
      let lifetimeTokens = 0;
      let lifetimeTextTokens = 0;
      let lifetimeImageTokens = 0;
      let lifetimeAudioTokens = 0;
      for (const d of dailyHistory) {
        lifetimeRequests += Number(d.requests) || 0;
        lifetimeTokens += Number(d.totalTokens) || 0;
        lifetimeTextTokens += Number(d.textTokens) || 0;
        lifetimeImageTokens += Number(d.imageTokens) || 0;
        lifetimeAudioTokens += Number(d.audioTokens) || 0;
      }

      return {
        clips: summaries,
        dailyHistory,
        stats: {
          savedVideoCount,
          totalMediaBytes,
          lifetimeRequests,
          lifetimeTokens,
          lifetimeTextTokens,
          lifetimeImageTokens,
          lifetimeAudioTokens,
        },
      };
    } catch {
      return {
        clips: [],
        dailyHistory: [],
        stats: {
          savedVideoCount: 0,
          totalMediaBytes: 0,
          lifetimeRequests: 0,
          lifetimeTokens: 0,
          lifetimeTextTokens: 0,
          lifetimeImageTokens: 0,
          lifetimeAudioTokens: 0,
        },
      };
    }
  }

  /**
   * Strips video/keyframe Blobs to reclaim disk space while keeping token history intact.
   */
  async clearVideosOnly() {
    const db = await this.open();
    if (!db) return false;
    try {
      const tx = db.transaction(STORE_CLIPS, 'readwrite');
      const store = tx.objectStore(STORE_CLIPS);
      const all = await reqToPromise(store.getAll());
      for (const rec of all) {
        rec.videoBlob = null;
        rec.keyframeBlobs = [];
        rec.sizeBytes = 0;
        store.put(rec);
      }
      await txDone(tx);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Deletes all archived clips and video blobs (optionally also clearing multi-day token history).
   */
  async clearAll({ includeDailyTokens = false } = {}) {
    const db = await this.open();
    if (!db) return false;
    try {
      const stores = includeDailyTokens ? [STORE_CLIPS, STORE_DAILY] : [STORE_CLIPS];
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(STORE_CLIPS).clear();
      if (includeDailyTokens) tx.objectStore(STORE_DAILY).clear();
      await txDone(tx);
      return true;
    } catch {
      return false;
    }
  }
}
