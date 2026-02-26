import AsyncStorage from '@react-native-async-storage/async-storage';
import { stripHtml } from './textParser';

const LIBRARY_KEY = 'sr_library';

export interface LibraryItem {
  id: string;
  title: string;
  url: string;
  domain: string;
  addedAt: number;
  archivedAt?: number;
  status: 'queue' | 'archived';
  wordCount: number;
  /** Cached clean text content (HTML stripped) */
  content: string;
}

export async function getLibrary(): Promise<LibraryItem[]> {
  try {
    const raw = await AsyncStorage.getItem(LIBRARY_KEY);
    return raw ? (JSON.parse(raw) as LibraryItem[]) : [];
  } catch {
    return [];
  }
}

async function saveLibrary(items: LibraryItem[]): Promise<void> {
  try {
    await AsyncStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
  } catch {}
}

export async function addToLibrary(item: LibraryItem): Promise<void> {
  const items = await getLibrary();
  items.unshift(item);
  await saveLibrary(items);
}

export async function archiveItem(id: string): Promise<void> {
  const items = await getLibrary();
  const item = items.find((i) => i.id === id);
  if (item) {
    item.status = 'archived';
    item.archivedAt = Date.now();
    await saveLibrary(items);
  }
}

export async function unarchiveItem(id: string): Promise<void> {
  const items = await getLibrary();
  const item = items.find((i) => i.id === id);
  if (item) {
    item.status = 'queue';
    item.archivedAt = undefined;
    await saveLibrary(items);
  }
}

export async function removeFromLibrary(id: string): Promise<void> {
  const items = await getLibrary();
  await saveLibrary(items.filter((i) => i.id !== id));
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function extractTitle(html: string): string {
  const ogMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  if (ogMatch) return ogMatch[1].trim();

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) return titleMatch[1].trim();

  const h1Match = html.match(/<h1[^>]*>([^<]+)<\/h1>/i);
  if (h1Match) return h1Match[1].trim();

  return '';
}

export async function fetchArticle(
  url: string,
): Promise<{ title: string; content: string; wordCount: number; domain: string }> {
  let html = '';

  // Try direct fetch first, fall back to CORS proxy
  try {
    const resp = await fetch(url);
    if (resp.ok) {
      html = await resp.text();
    }
  } catch {
    // CORS blocked — try proxy
  }

  if (!html) {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`;
    const resp = await fetch(proxyUrl);
    if (!resp.ok) throw new Error(`Failed to fetch article (HTTP ${resp.status})`);
    html = await resp.text();
  }

  const title = extractTitle(html) || extractDomain(url);
  const content = stripHtml(html);
  const wordCount = content.split(/\s+/).filter(Boolean).length;
  const domain = extractDomain(url);

  if (wordCount < 10) {
    throw new Error('Could not extract article content from this URL.');
  }

  return { title, content, wordCount, domain };
}

export function makeLibraryFileKey(id: string): string {
  return `library:${id}`;
}

export function timeAgo(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 4) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}
