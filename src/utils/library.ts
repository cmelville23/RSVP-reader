import AsyncStorage from '@react-native-async-storage/async-storage';
import { WordEntry } from './pdfParser';

export interface LibraryItem {
  id: string;
  title: string;
  url?: string;
  domain?: string;
  addedAt: number;
  readAt?: number;
  status: 'unread' | 'archived';
  wordCount: number;
  numPages: number;
  fileKey: string;
}

const LIBRARY_KEY = 'sr_library';
const WORDS_PREFIX = 'sr_words:';

export async function loadLibrary(): Promise<LibraryItem[]> {
  try {
    const raw = await AsyncStorage.getItem(LIBRARY_KEY);
    return raw ? (JSON.parse(raw) as LibraryItem[]) : [];
  } catch {
    return [];
  }
}

async function saveLibraryItems(items: LibraryItem[]): Promise<void> {
  try {
    await AsyncStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
  } catch {}
}

/** Add or update an item by fileKey. Preserves status/readAt for existing items. */
export async function upsertLibraryItem(
  item: LibraryItem,
  words: WordEntry[],
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      WORDS_PREFIX + item.fileKey,
      JSON.stringify(words),
    );
  } catch {}
  const items = await loadLibrary();
  const idx = items.findIndex((i) => i.fileKey === item.fileKey);
  if (idx >= 0) {
    items[idx] = {
      ...item,
      status: items[idx].status,
      readAt: items[idx].readAt,
    };
  } else {
    items.unshift(item);
  }
  await saveLibraryItems(items);
}

export async function archiveLibraryItem(id: string): Promise<void> {
  const items = await loadLibrary();
  const idx = items.findIndex((i) => i.id === id);
  if (idx >= 0) {
    items[idx] = { ...items[idx], status: 'archived', readAt: Date.now() };
    await saveLibraryItems(items);
  }
}

export async function unarchiveLibraryItem(id: string): Promise<void> {
  const items = await loadLibrary();
  const idx = items.findIndex((i) => i.id === id);
  if (idx >= 0) {
    items[idx] = { ...items[idx], status: 'unread', readAt: undefined };
    await saveLibraryItems(items);
  }
}

export async function deleteLibraryItem(id: string): Promise<void> {
  const items = await loadLibrary();
  const item = items.find((i) => i.id === id);
  if (item) {
    try {
      await AsyncStorage.removeItem(WORDS_PREFIX + item.fileKey);
    } catch {}
  }
  await saveLibraryItems(items.filter((i) => i.id !== id));
}

export async function loadLibraryWords(
  fileKey: string,
): Promise<WordEntry[] | null> {
  try {
    const raw = await AsyncStorage.getItem(WORDS_PREFIX + fileKey);
    return raw ? (JSON.parse(raw) as WordEntry[]) : null;
  } catch {
    return null;
  }
}

export function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function formatAddedDate(timestamp: number): string {
  const d = new Date(timestamp);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
