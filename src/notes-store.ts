import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const INLINE_NOTES_CHAR_LIMIT = 3500;
const READ_ALL_MAX_FILES = 20;
const READ_ALL_MAX_BYTES = 65536;
const ADVISORY_LINE_THRESHOLD = 70;
const ADVISORY_CHAR_THRESHOLD = 3500;

export type NoteMeta = {
  key: string;
  title: string;
  lineCount: number;
  sizeBytes: number;
  updatedAt: string;
};

export function getNotesDir(): string {
  return path.resolve(
    process.env.PTCG_NOTES_DIR || path.join(os.homedir(), '.agy-ptcg-mcp', 'notes')
  );
}

export function normalizeNoteKey(rawKey: string): string {
  const normalized = rawKey
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.md$/i, '');

  if (!normalized) {
    throw new Error('Note key must not be empty.');
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (
      !seg ||
      seg === '.' ||
      seg === '..' ||
      /[<>:"|?*\x00-\x1f]/.test(seg)
    ) {
      throw new Error(`Invalid note key segment "${seg}" in "${rawKey}".`);
    }
  }

  return segments.join('/');
}

function resolveNotePath(notesDir: string, normalizedKey: string): string {
  const fullPath = path.resolve(notesDir, `${normalizedKey}.md`);
  const rel = path.relative(notesDir, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Note key escapes notes directory: "${normalizedKey}".`);
  }
  return fullPath;
}

export function slugifyDeckName(deckName: string): string {
  const slug = deckName
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? `decks/${slug}` : '';
}

function extractTitle(content: string): string {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.replace(/^#+\s*/, '').slice(0, 80);
  }
  return '(untitled)';
}

function collectMarkdownFiles(baseDir: string, currentDir: string, out: string[]) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(baseDir, full, out);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/').replace(/\.md$/i, '');
      out.push(rel);
    }
  }
}

export function listNotes(): { notesDir: string; count: number; notes: NoteMeta[] } {
  const notesDir = getNotesDir();
  if (!fs.existsSync(notesDir)) {
    return { notesDir, count: 0, notes: [] };
  }

  const keys: string[] = [];
  collectMarkdownFiles(notesDir, notesDir, keys);

  const notes: NoteMeta[] = [];
  for (const key of keys) {
    const filePath = path.join(notesDir, `${key}.md`);
    try {
      const stat = fs.statSync(filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      notes.push({
        key,
        title: extractTitle(content),
        lineCount: content.length === 0 ? 0 : content.split(/\r?\n/).length,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    } catch {
      // skip unreadable files
    }
  }

  notes.sort((a, b) => {
    if (a.key === 'general' && b.key !== 'general') return -1;
    if (b.key === 'general' && a.key !== 'general') return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return { notesDir, count: notes.length, notes };
}

export function readNotes(options?: { key?: string; keys?: string[]; all?: boolean }) {
  const notesDir = getNotesDir();
  const listed = listNotes();

  if (options?.all) {
    const out: Array<{
      key: string;
      exists: boolean;
      content?: string;
      lineCount?: number;
      sizeBytes?: number;
      updatedAt?: string;
    }> = [];
    let totalBytes = 0;
    let truncated = false;

    for (const meta of listed.notes) {
      if (out.length >= READ_ALL_MAX_FILES || totalBytes + meta.sizeBytes > READ_ALL_MAX_BYTES) {
        truncated = true;
        break;
      }
      const filePath = resolveNotePath(notesDir, meta.key);
      const content = fs.readFileSync(filePath, 'utf8');
      totalBytes += meta.sizeBytes;
      out.push({
        key: meta.key,
        exists: true,
        content,
        lineCount: meta.lineCount,
        sizeBytes: meta.sizeBytes,
        updatedAt: meta.updatedAt,
      });
    }
    return { notesDir, ...(truncated ? { truncated: true } : {}), notes: out };
  }

  const rawKeys: string[] = [];
  if (typeof options?.key === 'string' && options.key.trim()) {
    rawKeys.push(options.key);
  }
  if (Array.isArray(options?.keys)) {
    for (const k of options.keys) {
      if (typeof k === 'string' && k.trim()) rawKeys.push(k);
    }
  }

  let requestedKeys: string[];
  if (rawKeys.length === 0) {
    if (listed.count <= 5) {
      requestedKeys = listed.notes.map((n) => n.key);
    } else {
      return { notesDir, error: 'Provide key, keys, or all=true (more than 5 notes exist).' };
    }
  } else {
    requestedKeys = Array.from(new Set(rawKeys.map(normalizeNoteKey)));
  }

  const out = requestedKeys.map((key) => {
    const filePath = resolveNotePath(notesDir, key);
    if (!fs.existsSync(filePath)) {
      return { key, exists: false };
    }
    const stat = fs.statSync(filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    return {
      key,
      exists: true,
      content,
      lineCount: content.length === 0 ? 0 : content.split(/\r?\n/).length,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  });

  return { notesDir, notes: out };
}

export function writeNote(key: string, content: string) {
  const notesDir = getNotesDir();
  const normalizedKey = normalizeNoteKey(key);
  const filePath = resolveNotePath(notesDir, normalizedKey);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');

  const stat = fs.statSync(filePath);
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const advisory =
    lineCount > ADVISORY_LINE_THRESHOLD || content.length > ADVISORY_CHAR_THRESHOLD
      ? 'Note is getting long (>70 lines or >3500 chars). Prune outdated rules, merge duplicates, or split detailed matchups into matchups/<name>.'
      : undefined;

  return {
    ok: true,
    key: normalizedKey,
    lineCount,
    charCount: content.length,
    sizeBytes: stat.size,
    updatedAt: stat.mtime.toISOString(),
    ...(advisory ? { advisory } : {}),
  };
}

export function deleteNote(key: string) {
  const notesDir = getNotesDir();
  const normalizedKey = normalizeNoteKey(key);
  const filePath = resolveNotePath(notesDir, normalizedKey);

  let deleted = false;
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    deleted = true;

    let parent = path.dirname(filePath);
    while (parent !== notesDir && parent.startsWith(notesDir)) {
      try {
        if (fs.readdirSync(parent).length === 0) {
          fs.rmdirSync(parent);
          parent = path.dirname(parent);
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  return { ok: true, key: normalizedKey, deleted };
}

export function buildPreMatchNotesPayload(deckName?: string | null) {
  try {
    const listed = listNotes();
    if (listed.count === 0) {
      return undefined;
    }

    const deckSlugFull = deckName ? slugifyDeckName(deckName) : '';
    const deckSlugBase = deckSlugFull ? deckSlugFull.replace(/^decks\//, '') : '';

    const matchedKeys: string[] = [];
    const otherKeys: string[] = [];

    for (const meta of listed.notes) {
      const keyLower = meta.key.toLowerCase();
      const baseLower = path.posix.basename(keyLower);
      const isGeneral = keyLower === 'general';
      const isMatchupNote = keyLower.startsWith('matchups/');
      const isDeckMatch =
        !isMatchupNote &&
        Boolean(deckSlugBase) &&
        (keyLower === deckSlugFull || baseLower === deckSlugBase);

      if (isGeneral || isDeckMatch) {
        matchedKeys.push(meta.key);
      } else {
        otherKeys.push(meta.key);
      }
    }

    if (matchedKeys.length > 0) {
      const notesDir = getNotesDir();
      const loaded: Array<{ key: string; content: string }> = [];
      let totalChars = 0;
      let fitsInline = true;

      for (const key of matchedKeys) {
        let content: string;
        try {
          const filePath = resolveNotePath(notesDir, key);
          content = fs.readFileSync(filePath, 'utf8');
        } catch {
          continue;
        }
        if (totalChars + content.length > INLINE_NOTES_CHAR_LIMIT) {
          fitsInline = false;
          break;
        }
        totalChars += content.length;
        loaded.push({ key, content });
      }

      if (fitsInline && loaded.length > 0) {
        return {
          loaded,
          ...(otherKeys.length > 0 ? { otherKeys } : {}),
          hint: 'Prior cross-session notes loaded. Treat as evolving hypotheses—revise or drop outdated rules after the match. If the opponent reveals an archetype in otherKeys, call ptcg_live_read_notes as a baseline (do not assume the same 60 cards).',
        };
      }
    }

    return {
      ...(matchedKeys.length > 0 ? { matchedKeys } : {}),
      ...(otherKeys.length > 0 ? { otherKeys } : {}),
      hint: 'Cross-session notes available. Call ptcg_live_read_notes before Turn 1, or mid-match if the opponent reveals an archetype in otherKeys (not necessarily the same 60 cards).',
    };
  } catch {
    return undefined;
  }
}

export function buildPostMatchReflectionPayload(deckName?: string | null) {
  let existingKeys: string[] = [];
  try {
    existingKeys = listNotes().notes.map((n) => n.key);
  } catch {
    existingKeys = [];
  }
  const suggestedDeckKey = deckName ? slugifyDeckName(deckName) : '';

  return {
    existingKeys,
    ...(suggestedDeckKey ? { suggestedDeckKey } : {}),
    instruction:
      'Cross-session reflection: Write notes in Chinese (keep English card/attack/ability names as needed). Record only reusable, high-signal lessons (1-2 lines each: condition -> action/reason). NEVER write turn-by-turn logs; skip routine matches. Actively review existing notes (ptcg_live_read_notes) and revise, narrow, split, or delete (ptcg_live_write_notes / ptcg_live_delete_notes) outdated or wrong rules. You may also update opponent-archetype/matchup notes or deckbuilding ideas learned from the opponent. Organize keys freely (general, decks/<name>, matchups/<name>).',
  };
}
