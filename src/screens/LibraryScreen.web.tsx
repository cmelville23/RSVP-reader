/**
 * Web Library Screen — Pocket/Matter-style reading list.
 * Articles can be saved via URL fetch, file upload, or Project Gutenberg.
 * Reading an article to completion auto-archives it.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import Logo from "../components/Logo";
import {
  buildWordList,
  PARSER_HTML,
  WordEntry,
} from "../utils/pdfParser";
import {
  detectFileType,
  FileType,
  parseTextContent,
} from "../utils/textParser";
import { loadProgress, makeFileKey } from "../utils/progress";
import {
  GutenbergBook,
  GutenbergFormat,
  bestGutenbergFormat,
  fetchGutenbergSearch,
} from "../utils/gutenberg";
import {
  LibraryItem,
  upsertLibraryItem,
  archiveLibraryItem,
  unarchiveLibraryItem,
  deleteLibraryItem,
  loadLibrary,
  loadLibraryWords,
  generateId,
  extractDomain,
  formatAddedDate,
} from "../utils/library";
import { t, formatTimeLeft } from "../utils/i18n";
import { useLanguage } from "../contexts/LanguageContext";
import { useTheme } from "../contexts/ThemeContext";
import { getTheme, ThemeColors } from "../utils/theme";
import type { RootStackParamList } from "../../App";

type Props = NativeStackScreenProps<RootStackParamList, "Library">;
type AddTab = "url" | "file" | "gutenberg";
type ParseState = "idle" | "loading" | "parsing" | "ready" | "error";

const SERIF = Platform.select({ ios: "Georgia", android: "serif", default: "Georgia" });
const MAX_WPM = 750;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsText(file, "utf-8");
  });
}

function extractTitle(html: string, fallback: string): string {
  const m = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  if (m?.[1]?.trim()) return m[1].trim();
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,200})["']/i);
  if (og?.[1]?.trim()) return og[1].trim();
  return fallback;
}

// ── Article Card ──────────────────────────────────────────────────────────────

interface CardProps {
  item: LibraryItem;
  wpm: number;
  lang: ReturnType<typeof useLanguage>["lang"];
  c: ThemeColors;
  styles: ReturnType<typeof makeStyles>;
  onRead: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
}

function ArticleCard({ item, wpm, lang, c, styles, onRead, onArchive, onUnarchive, onDelete }: CardProps) {
  const mins = Math.ceil(item.wordCount / wpm);
  const timeLabel = mins < 60
    ? t(lang, "minRead", { m: mins })
    : t(lang, "hrRead", { h: Math.floor(mins / 60), m: mins % 60 });

  const meta = [
    item.domain,
    timeLabel,
    item.wordCount > 0 ? `${item.wordCount.toLocaleString()} ${t(lang, "words")}` : null,
  ].filter(Boolean).join(" · ");

  const dateLabel = item.status === "archived" && item.readAt
    ? t(lang, "addedArchivedMsg", { date: formatAddedDate(item.readAt) })
    : formatAddedDate(item.addedAt);

  return (
    <View style={styles.card}>
      <TouchableOpacity style={styles.cardBody} onPress={onRead} activeOpacity={0.7}>
        <Text style={styles.cardTitle} numberOfLines={3}>{item.title}</Text>
        {meta ? <Text style={styles.cardMeta}>{meta}</Text> : null}
        <Text style={styles.cardDate}>{dateLabel}</Text>
      </TouchableOpacity>
      <View style={styles.cardActions}>
        <TouchableOpacity style={styles.readBtn} onPress={onRead}>
          <Text style={styles.readBtnText}>
            {item.status === "archived" ? t(lang, "rereadBtn") : t(lang, "readBtn")}
          </Text>
        </TouchableOpacity>
        <View style={styles.cardSecondaryActions}>
          {item.status === "unread" ? (
            <TouchableOpacity style={styles.actionBtn} onPress={onArchive}>
              <Text style={styles.actionBtnText}>{t(lang, "archiveBtn")}</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.actionBtn} onPress={onUnarchive}>
              <Text style={styles.actionBtnText}>{t(lang, "unarchiveBtn")}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.deleteBtn} onPress={onDelete}>
            <Text style={styles.deleteBtnText}>{t(lang, "deleteBtn")}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

// ── Main Screen ───────────────────────────────────────────────────────────────

export default function LibraryScreen({ navigation }: Props) {
  const { lang, toggleLang } = useLanguage();
  const { scheme, toggleTheme } = useTheme();
  const c = getTheme(scheme);
  const styles = useMemo(() => makeStyles(c), [scheme]);

  // Library state
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [activeTab, setActiveTab] = useState<"unread" | "archived">("unread");
  const [wpm, setWpm] = useState(250);

  // Add modal state
  const [showAdd, setShowAdd] = useState(false);
  const [addTab, setAddTab] = useState<AddTab>("url");
  const [urlInput, setUrlInput] = useState("");
  const [parseState, setParseState] = useState<ParseState>("idle");
  const [parseLabel, setParseLabel] = useState("");
  const [gutenbergQuery, setGutenbergQuery] = useState("");
  const [gutenbergResults, setGutenbergResults] = useState<GutenbergBook[]>([]);
  const [gutenbergSearching, setGutenbergSearching] = useState(false);

  // Iframe (PDF/EPUB parser)
  const [iframeSrc] = useState(() => {
    const blob = new Blob([PARSER_HTML], { type: "text/html" });
    return URL.createObjectURL(blob);
  });
  useEffect(() => () => URL.revokeObjectURL(iframeSrc), [iframeSrc]);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeReady = useRef(false);
  const pendingMsg = useRef<object | null>(null);
  // Holds context needed to save the item once the iframe returns DONE
  const pendingItemMeta = useRef<{ title: string; fileKey: string; url?: string; domain?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sendToIframe = useCallback((msg: object) => {
    iframeRef.current?.contentWindow?.postMessage(JSON.stringify(msg), "*");
  }, []);

  const dispatch = useCallback((msg: object) => {
    if (iframeReady.current) sendToIframe(msg);
    else pendingMsg.current = msg;
  }, [sendToIframe]);

  // ── Library load ────────────────────────────────────────────────────────────

  const refreshLibrary = useCallback(async () => {
    setLibrary(await loadLibrary());
  }, []);

  useEffect(() => { refreshLibrary(); }, [refreshLibrary]);

  useEffect(() => {
    const unsub = navigation.addListener("focus", refreshLibrary);
    return unsub;
  }, [navigation, refreshLibrary]);

  // ── Iframe lifecycle ────────────────────────────────────────────────────────

  useEffect(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.epub,.txt,.md,.markdown,.html,.htm";
    input.style.display = "none";
    document.body.appendChild(input);
    fileInputRef.current = input;

    const iframe = document.createElement("iframe");
    iframe.src = iframeSrc;
    iframe.style.cssText = "display:none;width:0;height:0;border:none;";
    document.body.appendChild(iframe);
    iframeRef.current = iframe;

    return () => {
      document.body.removeChild(input);
      document.body.removeChild(iframe);
    };
  }, [iframeSrc]);

  useEffect(() => {
    const handler = async (event: MessageEvent) => {
      if (!event.data) return;
      try {
        const msg = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        switch (msg.type) {
          case "READY":
            iframeReady.current = true;
            if (pendingMsg.current) { sendToIframe(pendingMsg.current); pendingMsg.current = null; }
            break;
          case "PROGRESS":
            setParseLabel(`page ${msg.current}${msg.total ? ` / ${msg.total}` : ""}…`);
            break;
          case "DONE": {
            const meta = pendingItemMeta.current;
            if (!meta) break;
            pendingItemMeta.current = null;
            const words = buildWordList(msg.pages as string[]);
            const numPages = msg.numPages as number;
            const item: LibraryItem = {
              id: generateId(),
              title: meta.title,
              url: meta.url,
              domain: meta.domain,
              addedAt: Date.now(),
              status: "unread",
              wordCount: words.length,
              numPages,
              fileKey: meta.fileKey,
            };
            await upsertLibraryItem(item, words);
            await refreshLibrary();
            setParseState("idle");
            setShowAdd(false);
            break;
          }
          case "ERROR":
            alert("Parse error: " + (msg.error ?? "unknown"));
            setParseState("error");
            break;
        }
      } catch (_) {}
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [sendToIframe, refreshLibrary]);

  // ── Read ────────────────────────────────────────────────────────────────────

  const handleRead = useCallback(async (item: LibraryItem) => {
    const words = await loadLibraryWords(item.fileKey);
    if (!words || words.length === 0) {
      alert("Content not found. Please re-add this article.");
      return;
    }
    const saved = await loadProgress(item.fileKey);
    navigation.navigate("Reader", {
      words,
      wpm,
      numPages: item.numPages,
      startIndex: saved?.wordIndex ?? 0,
      fileKey: item.fileKey,
      libraryItemId: item.id,
    });
  }, [navigation, wpm]);

  // ── Archive / Unarchive / Delete ─────────────────────────────────────────────

  const handleArchive = useCallback(async (id: string) => {
    await archiveLibraryItem(id);
    await refreshLibrary();
  }, [refreshLibrary]);

  const handleUnarchive = useCallback(async (id: string) => {
    await unarchiveLibraryItem(id);
    await refreshLibrary();
  }, [refreshLibrary]);

  const handleDelete = useCallback(async (item: LibraryItem) => {
    if (!window.confirm(`Delete "${item.title}"?`)) return;
    await deleteLibraryItem(item.id);
    await refreshLibrary();
  }, [refreshLibrary]);

  // ── Add via URL ──────────────────────────────────────────────────────────────

  const handleSaveUrl = useCallback(async () => {
    const url = urlInput.trim();
    if (!url) return;
    setParseState("loading");
    setParseLabel("Fetching…");
    try {
      const res = await fetch(url);
      const html = await res.text();
      const title = extractTitle(html, url);
      const domain = extractDomain(url);
      const fileKey = makeFileKey(url);
      const { words, numPages } = parseTextContent(html, "html");
      const item: LibraryItem = {
        id: generateId(),
        title,
        url,
        domain,
        addedAt: Date.now(),
        status: "unread",
        wordCount: words.length,
        numPages,
        fileKey,
      };
      await upsertLibraryItem(item, words);
      await refreshLibrary();
      setUrlInput("");
      setParseState("idle");
      setShowAdd(false);
    } catch (_) {
      setParseState("error");
    }
  }, [urlInput, refreshLibrary]);

  // ── Add via file upload ──────────────────────────────────────────────────────

  const pickFile = useCallback(() => {
    const input = fileInputRef.current;
    if (!input) return;

    const handleChange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      input.removeEventListener("change", handleChange);
      input.value = "";

      const name = file.name;
      const type = detectFileType(name);
      const fileKey = makeFileKey(name);
      const title = name.replace(/\.[^.]+$/, "");

      setParseState("loading");
      setParseLabel(t(lang, "readingFile"));

      try {
        if (type === "txt" || type === "md" || type === "html") {
          const raw = await readFileAsText(file);
          const { words, numPages } = parseTextContent(raw, type);
          const item: LibraryItem = {
            id: generateId(),
            title,
            addedAt: Date.now(),
            status: "unread",
            wordCount: words.length,
            numPages,
            fileKey,
          };
          await upsertLibraryItem(item, words);
          await refreshLibrary();
          setParseState("idle");
          setShowAdd(false);
        } else {
          const base64 = await readFileAsBase64(file);
          const msgType = type === "epub" ? "PARSE_EPUB" : "PARSE_PDF";
          setParseState("parsing");
          setParseLabel(t(lang, "parsing"));
          pendingItemMeta.current = { title, fileKey };
          dispatch({ type: msgType, base64 });
        }
      } catch (err) {
        alert("Failed to read file: " + (err instanceof Error ? err.message : String(err)));
        setParseState("error");
      }
    };

    input.addEventListener("change", handleChange);
    input.click();
  }, [lang, dispatch, refreshLibrary]);

  // ── Add via Gutenberg ────────────────────────────────────────────────────────

  const searchGutenberg = useCallback(async () => {
    const q = gutenbergQuery.trim();
    if (!q) return;
    setGutenbergSearching(true);
    setGutenbergResults([]);
    try {
      setGutenbergResults(await fetchGutenbergSearch(q));
    } catch {
      alert("Search failed: Could not reach Project Gutenberg catalog. Check your connection.");
    } finally {
      setGutenbergSearching(false);
    }
  }, [gutenbergQuery]);

  const loadGutenbergBook = useCallback(async (book: GutenbergBook, fmt: GutenbergFormat) => {
    if (fmt.type === "txt") {
      const open = window.confirm(
        `"${book.title}" is only available as plain text. Open in a new tab?`
      );
      if (open) window.open(fmt.url, "_blank");
      return;
    }

    const title = book.title;
    const fileKey = makeFileKey(String(book.id));

    setParseState("loading");
    setParseLabel(t(lang, "fetching"));

    try {
      const res = await fetch(fmt.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arrayBuf = await res.arrayBuffer();
      // Convert to base64
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);

      const msgType = fmt.type === "epub" ? "PARSE_EPUB" : "PARSE_PDF";
      setParseState("parsing");
      setParseLabel(t(lang, "parsing"));
      pendingItemMeta.current = { title, fileKey };
      dispatch({ type: msgType, base64 });
    } catch (err) {
      // CORS or network failure — open in new tab as fallback
      window.open(fmt.url, "_blank");
      setParseState("idle");
    }
  }, [lang, dispatch]);

  // ── WPM ─────────────────────────────────────────────────────────────────────

  const adjustWpm = (delta: number) => setWpm((p) => Math.min(MAX_WPM, Math.max(50, p + delta)));
  const fillPct = ((wpm - 50) / (MAX_WPM - 50)) * 100;

  // ── Render ───────────────────────────────────────────────────────────────────

  const unread = library.filter((i) => i.status === "unread");
  const archived = library.filter((i) => i.status === "archived");
  const activeList = activeTab === "unread" ? unread : archived;
  const isBusy = parseState === "loading" || parseState === "parsing";

  return (
    <View style={styles.container}>
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0" />

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">

        {/* ── Header ── */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Logo size={28} color={c.textPrimary} />
            <Text style={styles.headerTitle}>{t(lang, "myLibrary")}</Text>
          </View>
          <View style={styles.headerRight}>
            <TouchableOpacity onPress={toggleLang} style={styles.headerBtn}>
              <Text style={styles.headerBtnText}>{lang === "en" ? "ES" : "EN"}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={toggleTheme} style={styles.headerBtn}>
              <Text style={styles.headerBtnText}>{scheme === "dark" ? "☀" : "☾"}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.addBtn} onPress={() => { setShowAdd(true); setParseState("idle"); }}>
              <Text style={styles.addBtnText}>{t(lang, "addArticle")}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* ── WPM bar ── */}
        <View style={styles.wpmBar}>
          <Text style={styles.wpmLabel}>{t(lang, "readingSpeed")}</Text>
          <View style={styles.wpmRow}>
            <TouchableOpacity style={styles.wpmBtn} onPress={() => adjustWpm(-25)}>
              <Text style={styles.wpmBtnText}>−</Text>
            </TouchableOpacity>
            <Text style={styles.wpmValue}>{wpm} {t(lang, "wpm")}</Text>
            <TouchableOpacity style={styles.wpmBtn} onPress={() => adjustWpm(25)}>
              <Text style={styles.wpmBtnText}>+</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${fillPct}%` as any }]} />
          </View>
        </View>

        <View style={styles.divider} />

        {/* ── Tabs ── */}
        <View style={styles.tabs}>
          <TouchableOpacity
            style={[styles.tab, activeTab === "unread" && styles.tabActive]}
            onPress={() => setActiveTab("unread")}
          >
            <Text style={[styles.tabText, activeTab === "unread" && styles.tabTextActive]}>
              {t(lang, "readingList")}
              {unread.length > 0 ? ` (${unread.length})` : ""}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tab, activeTab === "archived" && styles.tabActive]}
            onPress={() => setActiveTab("archived")}
          >
            <Text style={[styles.tabText, activeTab === "archived" && styles.tabTextActive]}>
              {t(lang, "archiveTab")}
              {archived.length > 0 ? ` (${archived.length})` : ""}
            </Text>
          </TouchableOpacity>
        </View>

        {/* ── Article list ── */}
        {activeList.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {activeTab === "unread" ? t(lang, "emptyReadingList") : t(lang, "emptyArchive")}
            </Text>
            {activeTab === "unread" && (
              <Text style={styles.emptyHint}>{t(lang, "addFirst")}</Text>
            )}
          </View>
        ) : (
          activeList.map((item) => (
            <ArticleCard
              key={item.id}
              item={item}
              wpm={wpm}
              lang={lang}
              c={c}
              styles={styles}
              onRead={() => handleRead(item)}
              onArchive={() => handleArchive(item.id)}
              onUnarchive={() => handleUnarchive(item.id)}
              onDelete={() => handleDelete(item)}
            />
          ))
        )}
      </ScrollView>

      {/* ── Add Modal ── */}
      <Modal visible={showAdd} transparent animationType="slide" onRequestClose={() => setShowAdd(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            {/* Modal header */}
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t(lang, "addModalTitle")}</Text>
              <TouchableOpacity onPress={() => { setShowAdd(false); setParseState("idle"); setUrlInput(""); setGutenbergResults([]); }}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>

            {/* Modal tabs */}
            <View style={styles.modalTabs}>
              {(["url", "file", "gutenberg"] as AddTab[]).map((tab) => (
                <TouchableOpacity
                  key={tab}
                  style={[styles.modalTab, addTab === tab && styles.modalTabActive]}
                  onPress={() => { setAddTab(tab); setParseState("idle"); }}
                >
                  <Text style={[styles.modalTabText, addTab === tab && styles.modalTabTextActive]}>
                    {tab === "url" ? t(lang, "urlTab") : tab === "file" ? t(lang, "fileTab") : t(lang, "gutenbergTab")}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">

              {/* URL tab */}
              {addTab === "url" && (
                <View>
                  <View style={styles.urlRow}>
                    <TextInput
                      style={styles.urlInput}
                      value={urlInput}
                      onChangeText={setUrlInput}
                      placeholder={t(lang, "pasteUrl")}
                      placeholderTextColor={c.placeholder}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      returnKeyType="go"
                      onSubmitEditing={handleSaveUrl}
                      editable={!isBusy}
                    />
                  </View>
                  {parseState === "error" && (
                    <Text style={styles.errorText}>{t(lang, "fetchError")}</Text>
                  )}
                  <TouchableOpacity
                    style={[styles.saveBtn, (!urlInput.trim() || isBusy) && styles.dimmed]}
                    onPress={handleSaveUrl}
                    disabled={!urlInput.trim() || isBusy}
                  >
                    {isBusy ? (
                      <View style={styles.saveBtnRow}>
                        <ActivityIndicator color={c.primaryBtnText} size="small" />
                        <Text style={styles.saveBtnText}>{parseLabel || t(lang, "saving")}</Text>
                      </View>
                    ) : (
                      <Text style={styles.saveBtnText}>{t(lang, "saveToLibrary")}</Text>
                    )}
                  </TouchableOpacity>
                  <Text style={styles.urlNote}>
                    Note: Some sites restrict access from browsers. If saving fails, try the File tab.
                  </Text>
                </View>
              )}

              {/* File tab */}
              {addTab === "file" && (
                <View>
                  <TouchableOpacity
                    style={[styles.uploadBtn, isBusy && styles.dimmed]}
                    onPress={pickFile}
                    disabled={isBusy}
                  >
                    {isBusy ? (
                      <View style={styles.saveBtnRow}>
                        <ActivityIndicator color={c.textPrimary} size="small" />
                        <Text style={styles.uploadBtnText}>{parseLabel}</Text>
                      </View>
                    ) : (
                      <Text style={styles.uploadBtnText}>{t(lang, "chooseFile")}</Text>
                    )}
                  </TouchableOpacity>
                  <Text style={styles.formatsNote}>{t(lang, "formatsNote")}</Text>
                </View>
              )}

              {/* Gutenberg tab */}
              {addTab === "gutenberg" && (
                <View>
                  <View style={styles.urlRow}>
                    <TextInput
                      style={styles.urlInput}
                      value={gutenbergQuery}
                      onChangeText={setGutenbergQuery}
                      placeholder={t(lang, "searchPlaceholder")}
                      placeholderTextColor={c.placeholder}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="search"
                      onSubmitEditing={searchGutenberg}
                      editable={!isBusy && !gutenbergSearching}
                    />
                    <TouchableOpacity
                      style={[styles.searchBtn, (isBusy || gutenbergSearching || !gutenbergQuery.trim()) && styles.dimmed]}
                      onPress={searchGutenberg}
                      disabled={isBusy || gutenbergSearching || !gutenbergQuery.trim()}
                    >
                      <Text style={styles.searchBtnText}>{gutenbergSearching ? "…" : t(lang, "search")}</Text>
                    </TouchableOpacity>
                  </View>

                  {gutenbergSearching && (
                    <View style={styles.progressRow}>
                      <ActivityIndicator color={c.accent} size="small" />
                      <Text style={styles.progressText}>{t(lang, "searchingGutenberg")}</Text>
                    </View>
                  )}

                  {isBusy && (
                    <View style={styles.progressRow}>
                      <ActivityIndicator color={c.accent} size="small" />
                      <Text style={styles.progressText}>{parseLabel}</Text>
                    </View>
                  )}

                  {gutenbergResults.map((book) => {
                    const fmt = bestGutenbergFormat(book.formats);
                    const authors = book.authors.map((a) => a.name).join(", ");
                    return (
                      <TouchableOpacity
                        key={book.id}
                        style={[styles.bookResult, (!fmt || isBusy) && styles.dimmed]}
                        onPress={() => fmt && loadGutenbergBook(book, fmt)}
                        disabled={!fmt || isBusy}
                      >
                        <Text style={styles.bookTitle} numberOfLines={2}>{book.title}</Text>
                        <Text style={styles.bookAuthor} numberOfLines={1}>{authors}</Text>
                        <Text style={styles.bookMeta}>
                          {book.download_count.toLocaleString()} {t(lang, "downloads")} ·{" "}
                          {fmt ? fmt.type.toUpperCase() : t(lang, "unavailable")}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

function makeStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.bg },
    scroll: {
      paddingHorizontal: 24,
      paddingVertical: 32,
      maxWidth: 640,
      alignSelf: "center" as any,
      width: "100%",
    },

    // Header
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 24,
    },
    headerLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
    headerTitle: {
      fontFamily: SERIF,
      fontSize: 22,
      fontWeight: "700",
      color: c.textPrimary,
      letterSpacing: 0.2,
    },
    headerRight: { flexDirection: "row", alignItems: "center", gap: 8 },
    headerBtn: {
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: c.border,
    },
    headerBtnText: { fontFamily: SERIF, fontSize: 11, color: c.textSecondary, letterSpacing: 1 },
    addBtn: {
      backgroundColor: c.primaryBtn,
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 20,
    },
    addBtnText: { fontFamily: SERIF, fontSize: 13, fontWeight: "700", color: c.primaryBtnText },

    // WPM bar
    wpmBar: { marginBottom: 20 },
    wpmLabel: {
      fontFamily: SERIF,
      fontSize: 10,
      color: c.textTertiary,
      textTransform: "uppercase",
      letterSpacing: 1.2,
      marginBottom: 8,
    },
    wpmRow: { flexDirection: "row", alignItems: "center", gap: 16, marginBottom: 8 },
    wpmBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: "center",
      justifyContent: "center",
    },
    wpmBtnText: { fontSize: 18, color: c.textPrimary, lineHeight: 20 },
    wpmValue: { fontFamily: SERIF, fontSize: 18, fontWeight: "700", color: c.textPrimary },
    track: { height: 3, backgroundColor: c.divider, borderRadius: 2, overflow: "hidden" },
    fill: { height: 3, backgroundColor: c.accent, borderRadius: 2 },

    divider: { height: 1, backgroundColor: c.divider, marginVertical: 20 },

    // Tabs
    tabs: {
      flexDirection: "row",
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      overflow: "hidden",
      marginBottom: 20,
    },
    tab: { flex: 1, paddingVertical: 10, alignItems: "center" },
    tabActive: { backgroundColor: c.activeTabBg },
    tabText: { fontFamily: SERIF, fontSize: 14, color: c.textSecondary },
    tabTextActive: { color: c.activeTabText, fontWeight: "600" },

    // Empty state
    empty: { alignItems: "center", paddingVertical: 60 },
    emptyText: { fontFamily: SERIF, fontSize: 16, color: c.textMuted, marginBottom: 8 },
    emptyHint: { fontFamily: SERIF, fontSize: 13, color: c.textTertiary, textAlign: "center" },

    // Article card
    card: {
      backgroundColor: c.card,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      marginBottom: 12,
      overflow: "hidden",
    },
    cardBody: { padding: 16, paddingBottom: 10 },
    cardTitle: {
      fontFamily: SERIF,
      fontSize: 16,
      fontWeight: "600",
      color: c.textPrimary,
      lineHeight: 22,
      marginBottom: 5,
    },
    cardMeta: { fontFamily: SERIF, fontSize: 12, color: c.textSecondary, marginBottom: 3 },
    cardDate: { fontFamily: SERIF, fontSize: 11, color: c.textTertiary },
    cardActions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: c.divider,
    },
    readBtn: {
      backgroundColor: c.primaryBtn,
      paddingHorizontal: 20,
      paddingVertical: 7,
      borderRadius: 6,
    },
    readBtnText: { fontFamily: SERIF, fontSize: 13, fontWeight: "700", color: c.primaryBtnText },
    cardSecondaryActions: { flexDirection: "row", alignItems: "center", gap: 8 },
    actionBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: c.border,
    },
    actionBtnText: { fontFamily: SERIF, fontSize: 12, color: c.textMuted },
    deleteBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
    },
    deleteBtnText: { fontSize: 14, color: c.textTertiary },

    // Add modal
    modalOverlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.6)",
      justifyContent: "flex-end",
    },
    modalCard: {
      backgroundColor: c.bg,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      maxHeight: "85%",
      borderTopWidth: 1,
      borderColor: c.border,
    },
    modalHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 20,
      paddingVertical: 16,
      borderBottomWidth: 1,
      borderBottomColor: c.divider,
    },
    modalTitle: { fontFamily: SERIF, fontSize: 18, fontWeight: "700", color: c.textPrimary },
    modalClose: { fontSize: 16, color: c.textTertiary, padding: 4 },

    modalTabs: {
      flexDirection: "row",
      paddingHorizontal: 20,
      paddingTop: 12,
      gap: 4,
    },
    modalTab: {
      paddingHorizontal: 16,
      paddingVertical: 7,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: c.border,
    },
    modalTabActive: { backgroundColor: c.activeTabBg, borderColor: c.activeTabBg },
    modalTabText: { fontFamily: SERIF, fontSize: 13, color: c.textSecondary },
    modalTabTextActive: { color: c.activeTabText, fontWeight: "600" },

    modalBody: { padding: 20 },

    // URL / search input row
    urlRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
    urlInput: {
      flex: 1,
      backgroundColor: c.card,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      fontFamily: SERIF,
      fontSize: 14,
      color: c.textPrimary,
      paddingHorizontal: 12,
      paddingVertical: 11,
    },
    searchBtn: {
      backgroundColor: c.primaryBtn,
      borderRadius: 8,
      paddingHorizontal: 16,
      justifyContent: "center",
    },
    searchBtnText: { color: c.primaryBtnText, fontFamily: SERIF, fontSize: 14, fontWeight: "600" },

    errorText: {
      fontFamily: SERIF,
      fontSize: 13,
      color: "#C0392B",
      marginBottom: 10,
      lineHeight: 18,
    },

    saveBtn: {
      backgroundColor: c.primaryBtn,
      borderRadius: 8,
      paddingVertical: 14,
      alignItems: "center",
      marginBottom: 12,
    },
    saveBtnRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    saveBtnText: { fontFamily: SERIF, fontSize: 15, fontWeight: "700", color: c.primaryBtnText },
    dimmed: { opacity: 0.45 },

    urlNote: {
      fontFamily: SERIF,
      fontSize: 11,
      color: c.textTertiary,
      lineHeight: 16,
      textAlign: "center",
      marginBottom: 16,
    },

    uploadBtn: {
      borderWidth: 1,
      borderColor: c.border,
      borderStyle: "dashed",
      borderRadius: 8,
      paddingVertical: 24,
      alignItems: "center",
      marginBottom: 10,
    },
    uploadBtnText: { fontFamily: SERIF, fontSize: 16, color: c.textPrimary },
    formatsNote: {
      fontFamily: SERIF,
      fontSize: 11,
      color: c.textTertiary,
      textAlign: "center",
      marginBottom: 16,
    },

    progressRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14 },
    progressText: { fontFamily: SERIF, fontSize: 14, color: c.textSecondary },

    bookResult: {
      backgroundColor: c.card,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      padding: 14,
      marginBottom: 10,
    },
    bookTitle: { fontFamily: SERIF, fontSize: 15, color: c.textPrimary, fontWeight: "600", marginBottom: 3 },
    bookAuthor: { fontFamily: SERIF, fontSize: 13, color: c.textMuted, marginBottom: 4 },
    bookMeta: { fontFamily: SERIF, fontSize: 11, color: c.textTertiary },
  });
}
