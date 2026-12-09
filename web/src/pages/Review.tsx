import { useState, useEffect, useRef, useMemo, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useMutationState, useQuery, useQueryClient, skipToken, type InfiniteData } from '@tanstack/react-query';
import { Download, Upload, Trophy, Frown, Equal, BookOpen, Inbox, Settings as SettingsIcon, Star, Search, X, RefreshCw, SlidersHorizontal, CalendarDays } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { fmtAccuracy, fmtTimeControl } from '../lib/utils';
import { cn } from '../lib/utils';
import type { GameRow } from '../types';
import {LIBRARY_RETAINED_PAGES, coherentLibraryWindow, emptyLibraryTrail, nextLibraryRequest, previousLibraryRequest, recordLibraryPage, sameLibraryRequest, type LibraryTrail} from '../lib/libraryPagination';

type ImportSource = 'chesscom' | 'lichess';
type HistoryStatus = {
  source: ImportSource;
  username: string;
  state: 'idle' | 'running' | 'complete' | 'error';
  fetched: number;
  imported: number;
  duplicates: number;
  skipped: number;
  enriched: number;
  completed: number;
  total: number | null;
  unit: 'months' | 'games';
  error?: string;
};

// The platform branch supports stable offset pagination; keep the legacy
// cumulative-limit fallback until its API is integrated into main.
const PAGE_SIZE = 40;
const MOUNTED_GAME_LIMIT = 200;
const LEGACY_MAX_VISIBLE = 200;
const MAX_SEARCH_LENGTH = 120;
const MAX_PGN_FILE_BYTES = 4 * 1024 * 1024;
const IMPORT_BATCH_SIZES = [20, 100, 200] as const;
const FILTER_OPTIONS = {
  source: [['', 'All sources'], ['chesscom', 'Chess.com'], ['lichess', 'Lichess'], ['played', 'Played'], ['pvp', 'Friends'], ['imported', 'PGN import']],
  time_class: [['', 'All speeds'], ['bullet', 'Bullet'], ['blitz', 'Blitz'], ['rapid', 'Rapid'], ['daily', 'Daily']],
  result: [['', 'All results'], ['win', 'Wins'], ['draw', 'Draws'], ['loss', 'Losses']],
  analyzed: [['', 'Any status'], ['1', 'Current analysis record'], ['0', 'No current record']],
  sort: [['newest', 'Newest first'], ['oldest', 'Oldest first']],
} as const;
type FilterName = keyof typeof FILTER_OPTIONS;
function validFilter<K extends FilterName>(key: K, value: string | null): string {
  return FILTER_OPTIONS[key].some(([candidate]) => candidate === value)
    ? value! : FILTER_OPTIONS[key][0][0];
}
function validCalendarDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const year = Number(value.slice(0, 4));
  if (year < 1000 || year > 9998) return '';
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
}
type GamePage = { games: GameRow[]; total: number; offset?: number; has_more?: boolean; next_cursor?: string | null };
type OpeningSummary = {
  total: number;
  classified: number;
  unclassified: number;
  openings: { name: string; games: number }[];
};
type OpponentSummary = {
  total: number;
  identified: number;
  unidentified: number;
  opponents: { source: 'chesscom' | 'lichess'; name: string; games: number }[];
};
type ExploreMode = 'openings' | 'opponents';
type PageRequest = { offset: number; limit: number; cursor?: string };

function isOwnGameQuery(queryKey: readonly unknown[], accountId: number | undefined): boolean {
  return accountId != null && queryKey[0] === 'games' &&
    (queryKey[1] === 'home' || queryKey[1] === 'library') && queryKey[2] === accountId;
}

// Importing games also changes the player's history-derived statistics and
// achievements. Refresh them without touching another account's cached data.
function isOwnHistoryQuery(queryKey: readonly unknown[], accountId: number | undefined): boolean {
  if (accountId == null) return false;
  return isOwnGameQuery(queryKey, accountId) ||
    (queryKey[0] === 'games' && queryKey[1] === 'openings' && queryKey[2] === accountId) ||
    (queryKey[0] === 'games' && queryKey[1] === 'opponents' && queryKey[2] === accountId) ||
    (queryKey[0] === 'stats' && queryKey[1] === 'me' && queryKey[2] === accountId) ||
    ((queryKey[0] === 'insights-v2' || queryKey[0] === 'insights-cohort') && queryKey[1] === accountId) ||
    ((queryKey[0] === 'achievements' || queryKey[0] === 'achievements-home' ||
      queryKey[0] === 'plan-home') && queryKey[1] === accountId);
}

function updateBookmarkInCache(value: unknown, id: number, bookmarked: number): unknown {
  if (!value || typeof value !== 'object') return value;
  if ('pages' in value && Array.isArray(value.pages)) {
    return { ...value, pages: value.pages.map((page) => updateBookmarkInCache(page, id, bookmarked)) };
  }
  if ('games' in value && Array.isArray(value.games)) {
    return {
      ...value,
      games: (value.games as GameRow[]).map((game) => game.id === id ? { ...game, bookmarked } : game),
    };
  }
  return value;
}

export default function Review() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const accountIdRef = useRef(user?.id);
  accountIdRef.current = user?.id;
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const starredFilterRef = useRef<HTMLButtonElement | null>(null);
  const loadMoreRef = useRef<HTMLButtonElement | null>(null);
  const retryMoreRef = useRef<HTMLButtonElement | null>(null);
  const firstAppendedGameRef = useRef<HTMLAnchorElement | null>(null);
  const firstVisibleGameRef = useRef<HTMLAnchorElement | null>(null);
  const nextWindowRef = useRef<HTMLButtonElement | null>(null);
  const restartWindowRef = useRef<HTMLButtonElement | null>(null);
  const pageRequestRef = useRef<{start: number; scope: string; windowStart: number; keyboard: boolean; trigger: HTMLButtonElement} | null>(null);
  const windowFocusRef = useRef<{start: number; scope: string; trigger: Element | null} | null>(null);
  const [exploreMode, setExploreMode] = useState<ExploreMode>(searchParams.has('opponent') ? 'opponents' : 'openings');
  const [importMsg, setImportMsg] = useState<{ text: string; error?: boolean; scope: 'provider' | 'pgn' } | null>(null);
  const [bookmarkFailures, setBookmarkFailures] = useState<{id:number; players:string}[]>([]);
  const [importLimit, setImportLimit] = useState<(typeof IMPORT_BATCH_SIZES)[number]>(200);
  const [importPanelOpen, setImportPanelOpen] = useState(false);
  const [refreshingRecent, setRefreshingRecent] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const datePickerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!datePickerOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!datePickerRef.current?.contains(event.target as Node)) setDatePickerOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setDatePickerOpen(false); datePickerRef.current?.querySelector<HTMLButtonElement>('button')?.focus(); }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); };
  }, [datePickerOpen]);
  const [dateAdjustment, setDateAdjustment] = useState<'start' | 'end' | null>(null);
  useEffect(() => {
    // Browser Back/Forward restores URL-owned filters rather than performing
    // another date edit. Never announce an adjustment from a later entry.
    if (navigationType === 'POP') setDateAdjustment(null);
  }, [navigationType, location.key]);
  const [pgnFile, setPgnFile] = useState<File | null>(null);
  const pgnInputRef = useRef<HTMLInputElement | null>(null);
  const importMessageTimer = useRef<number | null>(null);
  useEffect(() => {
    // A previously signed-in account's import result must not remain visible
    // when another account begins using this browser.
    setImportMsg(null);
    setBookmarkFailures([]);
    setPgnFile(null);
    if (pgnInputRef.current) pgnInputRef.current.value = '';
    return () => {
      if (importMessageTimer.current != null) window.clearTimeout(importMessageTimer.current);
      importMessageTimer.current = null;
    };
  }, [user?.id]);

  function showImportResult(result: { text: string; error?: boolean; scope: 'provider' | 'pgn' }, durationMs: number) {
    if (importMessageTimer.current != null) window.clearTimeout(importMessageTimer.current);
    setImportMsg(result);
    importMessageTimer.current = window.setTimeout(() => {
      importMessageTimer.current = null;
      setImportMsg(null);
    }, durationMs);
  }
  function renderImportFeedback(scope: 'provider' | 'pgn') {
    if (!importMsg || importMsg.scope !== scope) return null;
    return (
      <div role={importMsg.error ? 'alert' : 'status'} className={cn('rounded-md border px-4 py-2 text-sm', importMsg.error
        ? 'border-bad/30 bg-bad/10 text-bad'
        : 'border-board-dark/30 bg-board-dark/10 text-ui-success')}>
        {importMsg.text}
      </div>
    );
  }
  // Platform Backend validates the server-side query at 120 characters.
  // Bound both typed searches and hand-edited/deep-linked URLs consistently.
  const q = (searchParams.get('q') ?? '').slice(0, MAX_SEARCH_LENGTH);
  const [searchDraft, setSearchDraft] = useState(q);
  const bookmarkedOnly = searchParams.get('bookmarked') === '1';
  const filters = {
    source: validFilter('source', searchParams.get('source')),
    time_class: validFilter('time_class', searchParams.get('time_class')),
    result: validFilter('result', searchParams.get('result')),
    analyzed: validFilter('analyzed', searchParams.get('analyzed')),
    sort: validFilter('sort', searchParams.get('sort')),
  };
  const fromDate = validCalendarDate(searchParams.get('from_date'));
  const rawOpening = searchParams.get('opening') ?? '';
  const selectedOpening = rawOpening.trim() && rawOpening.length <= 200 ? rawOpening : '';
  const rawOpponent = searchParams.get('opponent') ?? '';
  const selectedOpponent = rawOpponent.trim().length >= 2 && rawOpponent.length <= 40 &&
    !/[\u0000-\u001f\u007f]/.test(rawOpponent) &&
    (filters.source === 'chesscom' || filters.source === 'lichess') ? rawOpponent : '';
  const requestedToDate = validCalendarDate(searchParams.get('to_date'));
  const toDate = fromDate && requestedToDate && fromDate > requestedToDate ? '' : requestedToDate;
  useEffect(() => {
    if (!fromDate || !requestedToDate || fromDate <= requestedToDate) return;
    // Deep-linked ranges can be inverted even though date-picker edits already
    // clear the opposite boundary. Remove the hidden stale end date from the
    // URL too; otherwise it unexpectedly reappears after clearing the start.
    const next = new URLSearchParams(searchParams);
    next.delete('to_date');
    setSearchParams(next, {replace:true});
  }, [fromDate, requestedToDate, searchParams, setSearchParams]);
  const filterSignature = JSON.stringify([...Object.values(filters), fromDate, toDate, selectedOpening, selectedOpponent]);
  const paginationScope = JSON.stringify([user?.id, user?.created_at, bookmarkedOnly, q, filterSignature]);
  const currentPaginationScope = useRef(paginationScope);
  const paginationGeneration = useRef(0);
  if (currentPaginationScope.current !== paginationScope) paginationGeneration.current += 1;
  currentPaginationScope.current = paginationScope;
  const activeFilters = !!fromDate || !!toDate || !!selectedOpening || !!selectedOpponent ||
    Object.entries(filters).some(([key, value]) => value && !(key === 'sort' && value === 'newest'));
  // Only count fields in the advanced panel. Opening/opponent and Starred
  // selection already have their own visible controls or labels.
  const advancedFilterCount = Object.entries(filters)
    .filter(([key,value]) => value && !(key === 'sort' && value === 'newest')).length;
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(advancedFilterCount > 0);
  useEffect(() => {
    // A bookmarked/deep-linked URL can restore advanced filters while the
    // player has the compact panel closed. Reveal them on history restore.
    if (navigationType === 'POP' && advancedFilterCount > 0) setMobileFiltersOpen(true);
  }, [navigationType, location.key, advancedFilterCount]);

  function updateFilter(key: FilterName, value: string) {
    setDateAdjustment(null);
    const next = new URLSearchParams(searchParams);
    if (!value || (key === 'sort' && value === 'newest')) next.delete(key);
    else next.set(key, value);
    // The opponent username belongs to a particular provider. Changing that
    // provider must never silently reapply the old username to a new source.
    if (key === 'source' && value !== filters.source) next.delete('opponent');
    setSearchParams(next);
  }
  function updateDateFilter(key: 'from_date' | 'to_date', input: string) {
    const value = validCalendarDate(input);
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value); else next.delete(key);
    // Editing one boundary beyond the other clears the incompatible older
    // boundary rather than sending an invalid range to the server.
    const other = key === 'from_date' ? 'to_date' : 'from_date';
    const otherValue = validCalendarDate(next.get(other));
    let removed: 'start' | 'end' | null = null;
    if (value && otherValue &&
        (key === 'from_date' ? value > otherValue : value < otherValue)) {
      next.delete(other);
      removed = other === 'to_date' ? 'end' : 'start';
    }
    setDateAdjustment(removed);
    setSearchParams(next);
  }
  function clearLibraryFilters() {
    setDateAdjustment(null);
    const next = new URLSearchParams(searchParams);
    for (const key of [...Object.keys(FILTER_OPTIONS), 'bookmarked', 'q', 'from_date', 'to_date', 'opening', 'opponent']) next.delete(key);
    setSearchDraft('');
    setSearchParams(next);
  }
  function clearLibrarySearch() {
    // The in-field X is a committed clear, unlike keystrokes that are debounced.
    // Preserve every other filter while removing the current server query now.
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    setSearchDraft('');
    setSearchParams(next, { replace: true });
    searchInputRef.current?.focus();
  }
  function browseOpening(name: string) {
    // The opening pill promises *all* games of that opening, not just games
    // matching stale date/search/source filters from a previous exploration.
    const next = new URLSearchParams();
    next.set('opening', name);
    if (filters.sort !== 'newest') next.set('sort', filters.sort);
    setSearchDraft('');
    setExploreMode('openings');
    setSearchParams(next);
  }
  function browseOpponent(source: 'chesscom' | 'lichess', name: string) {
    // Provider + username is the stable encounter key. Do not conflate a
    // Chess.com username with a Lichess account using the same spelling.
    const next = new URLSearchParams({source, opponent: name});
    if (filters.sort !== 'newest') next.set('sort', filters.sort);
    setSearchDraft('');
    setExploreMode('opponents');
    setSearchParams(next);
  }

  useEffect(() => {
    if (selectedOpponent) setExploreMode('opponents');
    else if (selectedOpening) setExploreMode('openings');
  }, [selectedOpponent, selectedOpening]);

  // URL state survives navigating into a game and back; network search is
  // debounced while typing and covers the full library on the server.
  useEffect(() => { setSearchDraft(q); }, [q]);
  useEffect(() => {
    if (searchDraft.trim() === q) return;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      if (searchDraft.trim()) next.set('q', searchDraft.trim()); else next.delete('q');
      setSearchParams(next, { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, q, searchParams, setSearchParams]);

  const libraryKey = ['games', 'library', user?.id, { incarnation:user?.created_at, bookmarkedOnly, q, filterSignature }] as const;
  const trailKey = ['library-window-checkpoints', paginationScope] as const;
  const {data:trail} = useQuery({queryKey:trailKey, queryFn:skipToken, initialData:emptyLibraryTrail, gcTime:60_000});
  const {
    data, isLoading, isFetching, isError, isFetchingNextPage,
    isFetchNextPageError, hasNextPage, fetchNextPage, fetchPreviousPage, refetch,
  } = useInfiniteQuery<GamePage,Error,InfiniteData<GamePage,PageRequest>,typeof libraryKey,PageRequest>({
    // Never reuse another account's cached library after a logout/login.
    queryKey: libraryKey,
    enabled: user?.id != null,
    // Keep recent filter history available for Back, but release inactive pages
    // sooner than the global cache default. Bound active rows to 15 pages;
    // compact cursor checkpoints permit explicit recovery of evicted groups.
    gcTime: 60_000,
    maxPages: LIBRARY_RETAINED_PAGES,
    initialPageParam: { offset: 0, limit: PAGE_SIZE } as PageRequest,
    queryFn: async ({ pageParam, signal, direction }) => {
      const params = new URLSearchParams({ limit: String(pageParam.limit) });
      if (pageParam.cursor) params.set('cursor', pageParam.cursor);
      else if (pageParam.offset) params.set('offset', String(pageParam.offset));
      if (bookmarkedOnly) params.set('bookmarked', '1');
      if (q.trim()) params.set('q', q.trim());
      for (const [key, value] of Object.entries(filters)) {
        if (value && !(key === 'sort' && value === 'newest')) params.set(key, value);
      }
      if (fromDate) params.set('from_date', fromDate);
      if (toDate) params.set('to_date', toDate);
      if (selectedOpening) params.set('opening', selectedOpening);
      if (selectedOpponent) params.set('opponent', selectedOpponent);
      const result=await api.get<GamePage>(`/api/games?${params.toString()}`, { signal });
      signal.throwIfAborted();
      if(!coherentLibraryWindow([result],[pageParam]))throw Error('library_window_changed');
      const next=nextLibraryRequest(result,pageParam);
      if(direction==='backward'){
        const first=qc.getQueryData<InfiniteData<GamePage,PageRequest>>(libraryKey)?.pageParams[0];
        // The previous cursor must still connect to the current first page.
        // A live deletion or changed cursor must never splice incompatible
        // snapshots together. Keep the existing rows and offer a restart.
        if(!sameLibraryRequest(next,first))throw Error('library_window_changed');
      }
      if(typeof result.has_more==='boolean')qc.setQueryData<LibraryTrail>(trailKey,old=>recordLibraryPage(old??emptyLibraryTrail(),pageParam,next,result.games.length,direction==='backward'));
      return result;
    },
    getNextPageParam: (lastPage, _pages, lastRequest) => nextLibraryRequest(lastPage,lastRequest),
    getPreviousPageParam: (_first,_pages,firstRequest) => previousLibraryRequest(qc.getQueryData<LibraryTrail>(trailKey)??emptyLibraryTrail(),firstRequest),
  });

  const {
    data: openingSummary,
    isError: openingSummaryError,
    isFetching: openingSummaryFetching,
    refetch: retryOpeningSummary,
  } = useQuery({
    queryKey: ['games', 'openings', user?.id],
    queryFn: async () => {
      const summary = await api.get<OpeningSummary>('/api/games/openings');
      // A partial/malformed API reply must not crash the working game list.
      // Treat it as a retryable discovery-only error instead.
      if (!summary || !Number.isFinite(summary.total) ||
          !Number.isFinite(summary.classified) || !Number.isFinite(summary.unclassified) ||
          !Array.isArray(summary.openings)) throw new Error('invalid_opening_summary');
      return summary;
    },
    enabled: user?.id != null,
    staleTime: 60_000,
    retry: false,
  });

  const {
    data: opponentSummary,
    isError: opponentSummaryError,
    isFetching: opponentSummaryFetching,
    refetch: retryOpponentSummary,
  } = useQuery({
    queryKey: ['games', 'opponents', user?.id],
    queryFn: async () => {
      const summary = await api.get<OpponentSummary>('/api/games/opponents');
      if (!summary || !Number.isFinite(summary.total) ||
          !Number.isFinite(summary.identified) || !Number.isFinite(summary.unidentified) ||
          !Array.isArray(summary.opponents)) throw new Error('invalid_opponent_summary');
      return summary;
    },
    enabled: user?.id != null && exploreMode === 'opponents',
    staleTime: 60_000,
    retry: false,
  });

  const importMut = useMutation({
    mutationFn: async ({ source, limit }: { source: ImportSource; accountId: number; limit: number }) => {
      const result = await api.post<{ imported: number; total: number; skipped?: number; duplicates?: number; enriched?: number }>(`/api/games/import/${source}`, { limit });
      // HTTP 200 is not evidence of a successful import if the response is
      // malformed. Server counts classify each retrieved game as imported,
      // duplicate or skipped; enrichment applies only to duplicates.
      const validCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
      const optionalCount = (value: unknown) => value === undefined || validCount(value);
      if (!result || !validCount(result.imported) || !validCount(result.total) ||
          !optionalCount(result.duplicates) || !optionalCount(result.skipped) ||
          !optionalCount(result.enriched) || result.total > limit ||
          result.imported > result.total ||
          (result.duplicates !== undefined && result.duplicates > result.total) ||
          (result.skipped !== undefined && result.skipped > result.total) ||
          (result.enriched !== undefined && result.enriched > result.total) ||
          (result.enriched !== undefined && result.duplicates !== undefined &&
            result.enriched > result.duplicates) ||
          (result.duplicates !== undefined && result.skipped !== undefined &&
            result.imported + result.duplicates + result.skipped !== result.total)) {
        throw new Error('import_invalid_summary');
      }
      return result;
    },
    onSuccess: (r, { accountId }) => {
      void qc.invalidateQueries({ predicate: ({ queryKey }) => isOwnHistoryQuery(queryKey, accountId) });
      if (accountIdRef.current !== accountId) return;
      // Keep each optional server count explicit while letting every locale
      // own its full sentence rather than concatenating English grammar.
      const sentences = [t('review.providerImportSaved', {
        imported:r.imported,total:r.total,
        defaultValue:`${r.imported} new games saved from ${r.total} retrieved.`,
      })];
      if (r.duplicates) sentences.push(t('review.providerImportDuplicates', {
        count:r.duplicates,defaultValue:`${r.duplicates} already saved.`,
      }));
      if (r.skipped) sentences.push(t('review.providerImportSkipped', {
        count:r.skipped,defaultValue:`${r.skipped} unsupported or invalid.`,
      }));
      if (r.enriched) sentences.push(t('review.providerImportEnriched', {
        count:r.enriched,defaultValue:`${r.enriched} existing games gained opening details.`,
      }));
      sentences.push(t('review.providerImportRecentOnly', {
        defaultValue:'This imports recent games only, not your entire history.',
      }));
      showImportResult({ text: sentences.join(' '), scope:'provider' }, 9000);
    },
    onError: (e, { accountId }) => {
      if ((e as Error).message === 'import_invalid_summary') {
        // A provider import may have written games before its response failed
        // validation; refresh only that account's cache without claiming success.
        void qc.invalidateQueries({ predicate: ({ queryKey }) => isOwnHistoryQuery(queryKey, accountId) });
      }
      if (accountIdRef.current !== accountId) return;
      const code = (e as Error).message;
      const guidance = code === 'linked_account_changed' || code === 'linked_account_mismatch'
        ? t('review.importError.linked_account_changed', { defaultValue: 'Your linked account changed during import. Check Settings and retry.' })
        : t(`review.importError.${code}`, { defaultValue: t('review.importError.generic') });
      showImportResult({ text: guidance, error: true, scope:'provider' }, 6000);
    },
  });
  const pgnMut = useMutation({
    mutationFn: async ({file, accountId}: {file: File; accountId: number}) => {
      if (accountIdRef.current !== accountId) throw new Error('account_changed');
      if (file.size > MAX_PGN_FILE_BYTES) throw new Error('pgn_too_large');
      if (!/\.(pgn|txt)$/i.test(file.name)) throw new Error('pgn_bad_file_type');
      // File.text() silently replaces malformed UTF-8 with U+FFFD. That can
      // change original player names and comments yet report a successful
      // archive import. Refuse undecodable bytes instead of corrupting PGNs.
      const bytes = await file.arrayBuffer();
      let pgn: string;
      try { pgn = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
      catch { throw new Error('pgn_bad_encoding'); }
      if (new TextEncoder().encode(pgn).byteLength > MAX_PGN_FILE_BYTES) throw new Error('pgn_too_large');
      // Reading a large local PGN is asynchronous. If the signed-in account
      // changed meanwhile, never submit the old account's selected file using
      // the new account's authentication cookie/session.
      if (accountIdRef.current !== accountId) throw new Error('account_changed');
      const summary = await api.post<{total:number;imported:number;duplicates:number}>(
        '/api/games/import/pgn', {pgn});
      // A malformed/partial HTTP success must never be announced as a
      // confirmed complete upload. The server import is idempotent, so the
      // user can safely retry even if some games were already committed.
      if (!summary || !Number.isSafeInteger(summary.total) ||
          !Number.isSafeInteger(summary.imported) ||
          !Number.isSafeInteger(summary.duplicates) ||
          summary.total < 1 || summary.total > 1000 ||
          summary.imported < 0 || summary.duplicates < 0 ||
          summary.imported + summary.duplicates !== summary.total) {
        throw new Error('pgn_invalid_summary');
      }
      return summary;
    },
    onSuccess: (result, {accountId}) => {
      void qc.invalidateQueries({predicate:({queryKey})=>isOwnHistoryQuery(queryKey, accountId)});
      if (accountIdRef.current !== accountId) return;
      showImportResult({scope:'pgn',text: t('review.pgnImportSuccess', {
        total:result.total, imported:result.imported, duplicates:result.duplicates,
        defaultValue:`${result.imported} new games saved from ${result.total} PGNs (${result.duplicates} already saved). No player identity or result was assumed.`,
      })}, 12_000);
      setPgnFile(null);
      if (pgnInputRef.current) pgnInputRef.current.value = '';
      // Undated PGNs sort after dated provider games. Show the imported
      // collection immediately instead of making users hunt at page 200+.
      setSearchDraft('');
      setSearchParams(new URLSearchParams({source:'imported'}));
    },
    onError: (error, {accountId}) => {
      const code = error instanceof Error ? error.message : 'generic';
      // The HTTP request may have committed games before an inconsistent
      // summary reached the client. Refresh only this owner's views without
      // claiming success or discarding the retryable source file.
      if (code === 'pgn_invalid_summary') {
        void qc.invalidateQueries({predicate:({queryKey})=>isOwnHistoryQuery(queryKey,accountId)});
      }
      if (accountIdRef.current !== accountId) return;
      const index = (error as {data?:{game_index?:unknown}})?.data?.game_index;
      const gameLabel = Number.isSafeInteger(index) && Number(index) > 0
        ? `${t('review.pgnGameIndex', {index, defaultValue:`Game ${index}`})}: ` : '';
      showImportResult({scope:'pgn',error:true,text:`${gameLabel}${t(`review.pgnError.${code}`, {
        defaultValue:t('review.pgnError.generic', {defaultValue:'Could not import the PGN file. Check the file and retry.'}),
      })}`}, 12_000);
    },
  });
  const sources: { source: ImportSource; username: string | null | undefined; label: string }[] = [
    { source: 'chesscom', username: user?.profile.chesscom_username, label: t('review.import') },
    { source: 'lichess', username: user?.profile.lichess_username, label: t('review.importLichess') },
  ];
  const linked = sources.filter((s) => s.username);

  // A single always-visible action fetches only the newest ten public games
  // per connected account; existing duplicates and analysis are preserved.
  async function refreshRecentGames() {
    if (!user || linked.length === 0 || refreshingRecent || importMut.isPending || historyRunning) return;
    setRefreshingRecent(true);
    try {
      for (const source of linked) {
        if (accountIdRef.current !== user.id) return;
        try {
          await importMut.mutateAsync({source:source.source, accountId:user.id, limit:10});
        } catch {
          // The mutation reports a provider-specific error. Stop rather than
          // racing another source after an unexpected failure.
          return;
        }
      }
    } finally {
      setRefreshingRecent(false);
    }
  }

  // A full import runs independently of the page. Poll its account-scoped
  // status so navigation/reloads do not interrupt a multi-year catch-up.
  const historyQueryKey = ['games', 'history-status', user?.id,
    linked.map((source) => `${source.source}:${source.username?.toLowerCase()}`).join('|')] as const;
  const historyStatusQuery = useQuery({
    queryKey: historyQueryKey,
    enabled: user?.id != null && linked.length > 0,
    queryFn: async () => Object.fromEntries(await Promise.all(linked.map(async (source) => [
      source.source,
      await api.get<HistoryStatus>(`/api/games/import/history/${source.source}`),
    ]))) as Partial<Record<ImportSource, HistoryStatus>>,
    refetchInterval: (query) => Object.values(query.state.data ?? {}).some((status) => status?.state === 'running') ? 2_000 : 15_000,
    retry: false,
  });
  const historyRunning = Object.values(historyStatusQuery.data ?? {}).some((status) => status?.state === 'running');
  useEffect(() => {
    // Once the first imported games appear, firstUseEmpty becomes false. Keep
    // progress visible instead of collapsing the import panel mid-download.
    // Also restores that panel on reload while a server-side job is running.
    if (historyRunning) setImportPanelOpen(true);
  }, [historyRunning]);
  const historyStartMut = useMutation({
    mutationFn: async ({source}: {source: ImportSource; accountId: number}) =>
      api.post<HistoryStatus>(`/api/games/import/history/${source}`, {}),
    onSuccess: (status, {accountId, source}) => {
      if (accountIdRef.current !== accountId) return;
      qc.setQueryData(historyQueryKey, (old: Partial<Record<ImportSource, HistoryStatus>> | undefined) =>
        ({...old, [source]:status}));
      void historyStatusQuery.refetch();
    },
    onError: (error, {accountId}) => {
      if (accountIdRef.current !== accountId) return;
      const code = (error as Error).message;
      showImportResult({scope:'provider',error:true,text:t(`review.importError.${code}`, {
        defaultValue:t('review.importError.generic'),
      })}, 10_000);
    },
  });
  const previousHistoryCount = useRef(new Map<string, number>());
  useEffect(() => {
    if (!user?.id) return;
    for (const [source, status] of Object.entries(historyStatusQuery.data ?? {})) {
      if (!status || !Number.isSafeInteger(status.fetched) || status.fetched <= 0) continue;
      const id = `${user.id}:${source}:${status.username.toLowerCase()}`;
      const before = previousHistoryCount.current.get(id) ?? 0;
      if (before !== status.fetched) {
        previousHistoryCount.current.set(id, status.fetched);
        void qc.invalidateQueries({predicate:({queryKey})=>isOwnHistoryQuery(queryKey,user.id)});
      }
    }
  }, [historyStatusQuery.data, user?.id, qc]);

  const pages = data?.pages ?? [];
  const paginated = typeof pages[0]?.has_more === 'boolean';
  const lastPage = pages[pages.length - 1];
  const games = useMemo(() => {
    const loaded = data?.pages ?? [];
    if (typeof loaded[0]?.has_more !== 'boolean') return loaded.at(-1)?.games ?? [];
    const unique = new Map<number, GameRow>();
    for (const page of loaded) for (const game of page.games) unique.set(game.id, game);
    return [...unique.values()];
  }, [data?.pages]);
  // History state belongs to the exact account/filter scope. Only one group
  // is mounted; the bounded active pages may be restored by exact cursor.
  const retainedStart=paginated?(data?.pageParams[0]?.offset??0):0;
  const retainedEnd=retainedStart+games.length;
  const visitedCount=paginated?Math.max(retainedEnd,trail?.highWater??0):games.length;
  const savedWindow = location.state?.libraryWindow;
  const validSavedWindow = savedWindow?.scope === paginationScope && Number.isSafeInteger(savedWindow.start) &&
    savedWindow.start >= 0 && savedWindow.start % MOUNTED_GAME_LIMIT === 0 ? savedWindow.start as number : null;
  const lastWindowStart = Math.floor(Math.max(0, retainedEnd - 1) / MOUNTED_GAME_LIMIT) * MOUNTED_GAME_LIMIT;
  const firstCompleteWindow=Math.ceil(retainedStart/MOUNTED_GAME_LIMIT)*MOUNTED_GAME_LIMIT;
  const lastVisitedWindow=Math.floor(Math.max(0,visitedCount-1)/MOUNTED_GAME_LIMIT)*MOUNTED_GAME_LIMIT;
  const windowStart = validSavedWindow === null ? firstCompleteWindow
    : Math.max(firstCompleteWindow,Math.min(validSavedWindow,lastWindowStart));
  // The route may survive after inactive query/checkpoint eviction or a live
  // import/delete can shift the retained window. Never silently clamp the
  // requested 401–600 group into a different 1–40 or 201–400 group.
  const coherentPages=!paginated||coherentLibraryWindow(pages,data?.pageParams??[]);
  const savedWindowUnavailable=validSavedWindow!==null && (
    windowStart!==validSavedWindow || validSavedWindow<retainedStart ||
    Math.min(validSavedWindow+MOUNTED_GAME_LIMIT,visitedCount)>retainedEnd);
  const invalidPageWindow=paginated&&(!coherentPages || (lastPage?.total??0)<retainedEnd);
  const windowUnavailable=!isLoading && (savedWindowUnavailable||invalidPageWindow);
  const mountedGames = windowUnavailable ? [] : games.slice(windowStart-retainedStart,windowStart-retainedStart+MOUNTED_GAME_LIMIT);
  const atLastWindow = windowStart === lastWindowStart && windowStart>=lastVisitedWindow;
  const [restoringWindow,setRestoringWindow]=useState(false);
  const [windowFailure,setWindowFailure]=useState<{scope:string;start:number}|null>(null);
  const restoreLock=useRef<string|null>(null);
  const pendingBookmarks = useMutationState({
    filters: {mutationKey:['library-bookmark', user?.id], status:'pending'},
    select: mutation => mutation.options.mutationKey?.[2],
  });
  const pendingBookmarkIds = new Set(pendingBookmarks);
  const total = lastPage?.total ?? 0;
  const initialError = isError && games.length === 0;
  const firstUseEmpty = !isLoading && !initialError && games.length === 0 &&
    !q && !activeFilters && !bookmarkedOnly;
  const emptyFilteredResults = !isLoading && !initialError && games.length === 0 && !firstUseEmpty;
  const importControlsVisible = firstUseEmpty || importPanelOpen || historyRunning;
  const hiddenBookmarkFailures = bookmarkFailures.filter(failure => !mountedGames.some(game => game.id === failure.id));
  function selectWindow(start: number, trigger: Element | null = document.activeElement) {
    windowFocusRef.current = {start, scope:paginationScope, trigger};
    setSearchParams(searchParams, {replace:true, state:{...location.state, libraryWindow:{start, scope:paginationScope}}});
  }
  async function restoreWindow(start:number){
    if(restoreLock.current===paginationScope||start<0)return;
    if(!coherentPages||invalidPageWindow){setWindowFailure({scope:paginationScope,start});return;}
    // An evicted group can require several network round trips. Capture the
    // initiating control before them, not whichever control is focused when
    // the final page arrives: the player may have moved to Search meanwhile.
    const trigger=document.activeElement;
    if(start>=retainedStart&&Math.min(start+MOUNTED_GAME_LIMIT,visitedCount)<=retainedEnd){selectWindow(start,trigger);return;}
    const scope=paginationScope;
    const generation=paginationGeneration.current;
    restoreLock.current=scope;setRestoringWindow(true);setWindowFailure(null);
    try{
      let cached=data;
      const targetEnd=Math.min(start+MOUNTED_GAME_LIMIT,visitedCount);
      // A navigation spans one 200-row group; allow six 40-row requests,
      // including the boundary page. Keep the visible group during recovery.
      for(let n=0;n<6;n++){
        if(currentPaginationScope.current!==scope||paginationGeneration.current!==generation)return;
        if(qc.getQueryData(libraryKey)!==cached||!cached||!coherentLibraryWindow(cached.pages,cached.pageParams))
          throw Error('library_window_changed');
        const first=cached?.pageParams[0]?.offset??0;
        const last=cached?.pageParams.at(-1);
        const end=(last?.offset??0)+(cached?.pages.at(-1)?.games.length??0);
        if(first<=start&&end>=targetEnd){selectWindow(start,trigger);return;}
        const result=first>start?await fetchPreviousPage({cancelRefetch:false}):await fetchNextPage({cancelRefetch:false});
        if(currentPaginationScope.current!==scope||paginationGeneration.current!==generation)return;
        if(result.isError||result.data===cached||result.data!==qc.getQueryData(libraryKey)||
          !result.data||!coherentLibraryWindow(result.data.pages,result.data.pageParams))
          throw Error('library_window_changed');
        cached=result.data;
      }
      if(currentPaginationScope.current!==scope||paginationGeneration.current!==generation)return;
      const first=cached?.pageParams[0]?.offset??0,last=cached?.pageParams.at(-1);
      if(first<=start&&(last?.offset??0)+(cached?.pages.at(-1)?.games.length??0)>=targetEnd){selectWindow(start,trigger);return;}
      throw Error('library_window_changed');
    }catch{if(currentPaginationScope.current===scope&&paginationGeneration.current===generation)setWindowFailure({scope,start});}
    finally{if(restoreLock.current===scope){restoreLock.current=null;setRestoringWindow(false);}}
  }
  async function restartPaging(){
    setWindowFailure(null);pageRequestRef.current=null;
    // The reset empties the active query before its first page commits. Keep
    // the focus request until React has rendered that new page and its link.
    windowFocusRef.current={start:0,scope:paginationScope,trigger:document.activeElement};
    setSearchParams(searchParams,{replace:true,state:{...location.state,libraryWindow:{start:0,scope:paginationScope}}});
    qc.setQueryData(trailKey,emptyLibraryTrail());
    await qc.resetQueries({queryKey:libraryKey,exact:true});
  }
  useEffect(() => {
    const requested = windowFocusRef.current;
    if (!requested) return;
    if (requested.scope !== paginationScope) { windowFocusRef.current = null; return; }
    if (requested.start !== windowStart || !data || isLoading || windowUnavailable || !mountedGames.length) return;
    windowFocusRef.current = null;
    // A late cursor restore/restart must not steal keyboard focus after the
    // player intentionally selected another control while the list was busy.
    if(document.activeElement===document.body||document.activeElement===requested.trigger)
      firstVisibleGameRef.current?.focus();
  }, [paginationScope, windowStart, data, isLoading, windowUnavailable, mountedGames.length]);
  useEffect(()=>{
    if(windowUnavailable&&document.activeElement===document.body)restartWindowRef.current?.focus({preventScroll:true});
  },[windowUnavailable]);
  useEffect(() => {
    const requested = pageRequestRef.current;
    if (requested == null) return;
    // Once the player changes accounts or any URL-owned filter, an old page's
    // focus request must never affect the newly selected Library query.
    if (requested.scope !== paginationScope || requested.windowStart !== windowStart) {
      pageRequestRef.current = null;
      return;
    }
    if (isFetchingNextPage) return;
    if (isFetchNextPageError) {
      pageRequestRef.current = null;
      if (requested.keyboard && (document.activeElement === document.body || document.activeElement === requested.trigger)) {
        retryMoreRef.current?.focus();
      }
      return;
    }
    const start = requested.start;
    if (retainedEnd < start || (retainedEnd === start && !hasNextPage)) {
      pageRequestRef.current = null;
      // A live cursor may reach an empty final page after games are removed.
      // The continuation button then disappears without mounting a new card.
      // Return keyboard users to the current group, unless they moved away.
      if (requested.keyboard && (document.activeElement === document.body || document.activeElement === requested.trigger)) {
        (firstVisibleGameRef.current ?? searchInputRef.current)?.focus();
      }
      return;
    }
    if (retainedEnd === start) return;
    pageRequestRef.current = null;
    // A keyboard-activated continuation disables its own button. Restore it
    // for another page, or focus the first new game if the final page removes
    // Load more entirely. Never redirect someone who has focused elsewhere.
    if (document.activeElement !== document.body && document.activeElement !== requested.trigger && document.activeElement !== loadMoreRef.current) return;
    if (start >= windowStart + MOUNTED_GAME_LIMIT) {
      selectWindow(windowStart + MOUNTED_GAME_LIMIT);
    } else if (requested.keyboard) {
      if (!atLastWindow) nextWindowRef.current?.focus();
      else if (hasNextPage) loadMoreRef.current?.focus();
      else firstAppendedGameRef.current?.focus();
    }
  }, [paginationScope, windowStart, retainedEnd, hasNextPage, isFetchingNextPage, isFetchNextPageError]);

  function toggleBookmarkedOnly() {
    const next = new URLSearchParams(searchParams);
    if (bookmarkedOnly) next.delete('bookmarked'); else next.set('bookmarked', '1');
    setSearchParams(next);
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[calc(100vw-24px)] space-y-5 lg:max-w-5xl">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="page-h1">{t('review.title')}</h1>
          <p className="page-sub">{t('review.subtitle', { defaultValue: 'Browse, analyze and learn from your games.' })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary min-h-10 gap-2 text-sm"
            disabled={linked.length === 0 || refreshingRecent || importMut.isPending || historyRunning || historyStartMut.isPending}
            onClick={() => void refreshRecentGames()}
            title={t('review.refreshLastTen', {defaultValue:'Refresh last 10 games'})}>
            <RefreshCw className={cn('h-4 w-4', refreshingRecent && 'animate-spin')} aria-hidden="true" />
            {t('review.refreshLastTen', {defaultValue:'Refresh last 10 games'})}
          </button>
          {linked.length === 0 && (total > 0 || !!q || activeFilters || bookmarkedOnly || initialError) && (
            <Link to="/settings" className="btn-secondary min-h-10 text-sm">
              <SettingsIcon className="h-4 w-4" /> {t('review.setUsername', { defaultValue: 'Set Chess.com username' })}
            </Link>
          )}
          {!firstUseEmpty && (
            <button type="button" className="btn-secondary min-h-10 text-sm"
              aria-controls="library-import-controls" aria-expanded={importControlsVisible}
              onClick={() => setImportPanelOpen((open) => !open)}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              {importPanelOpen ? t('review.hideImportOptions', {defaultValue:'Hide import options'})
                : t('review.importMoreGames', {defaultValue:'Import more games'})}
            </button>
          )}
        </div>
      </header>

      <div id="library-import-controls" hidden={!importControlsVisible} className="space-y-5">
      {linked.length > 0 && (<>
        <section className="card flex flex-col gap-3 p-3 sm:p-4" aria-label={t('review.historyTitle', {defaultValue:'Import your full game history'})}>
          <div>
            <h2 className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              {t('review.historyTitle', {defaultValue:'Import your full game history'})}
            </h2>
            <p className="text-xs leading-relaxed text-chesscom-500 dark:text-chesscom-300">
              {t('review.historyHelp', {defaultValue:'Recommended for your first import. Fetches all public standard games, saves them in batches and keeps existing games and analysis. You can leave this page and return to see progress.'})}
            </p>
          </div>
          {linked.map((source) => {
            const status = historyStatusQuery.data?.[source.source];
            const running = status?.state === 'running';
            const matching = status?.username?.toLowerCase() === source.username?.toLowerCase();
            return (
              <div key={source.source} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-chesscom-200 p-3 dark:border-chesscom-700">
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">{source.source === 'chesscom' ? 'Chess.com' : 'Lichess'} (@{source.username})</div>
                  {matching && running && (
                    <p role="status" aria-live="polite" className="text-xs text-chesscom-500 dark:text-chesscom-300">
                      {t('review.historyProgress', {count:status.fetched, defaultValue:`${status.fetched.toLocaleString()} games checked`})}
                      {status.unit === 'months' && status.total != null ? ` · ${status.completed}/${status.total} ${t('review.historyMonths', {defaultValue:'months'})}` : ''}
                      {` · ${status.imported.toLocaleString()} ${t('review.historySaved', {defaultValue:'new games saved'})}`}
                    </p>
                  )}
                  {matching && status?.state === 'complete' && (
                    <p role="status" className="text-xs text-ui-success">
                      {t('review.historyComplete', {saved:status.imported, checked:status.fetched, defaultValue:`Complete: ${status.fetched.toLocaleString()} games checked, ${status.imported.toLocaleString()} new games saved.`})}
                    </p>
                  )}
                  {matching && status?.state === 'error' && (
                    <p role="alert" className="text-xs text-bad">
                      {t('review.historyInterrupted', {count:status.imported, defaultValue:`Import paused after saving ${status.imported.toLocaleString()} games. Retry to continue safely; saved games won't be duplicated.`})}
                      {status.error ? ` (${t(`review.importError.${status.error}`, {defaultValue:status.error})})` : ''}
                    </p>
                  )}
                </div>
                <button type="button" className="btn-primary min-h-11 shrink-0 text-sm"
                  disabled={!user || running || historyStartMut.isPending || importMut.isPending}
                  onClick={() => user && historyStartMut.mutate({source:source.source, accountId:user.id})}>
                  <Download aria-hidden="true" className="h-4 w-4" />
                  {running ? t('review.historyImporting', {defaultValue:'Importing full history…'})
                    : matching && status?.state === 'error' ? t('review.historyRetry', {defaultValue:'Retry full import'})
                      : t('review.historyAction', {defaultValue:'Import all games'})}
                </button>
              </div>
            );
          })}
        </section>
        <section className="card flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
          aria-labelledby="library-recent-import-title" aria-describedby="library-recent-import-help">
          <div className="min-w-0 sm:max-w-48">
            <h2 id="library-recent-import-title" className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              {t('review.libraryRecentImportTitle', {defaultValue:'Import recent games'})}
            </h2>
            <p id="library-recent-import-help" className="text-xs leading-relaxed text-chesscom-500 dark:text-chesscom-300">
              {t('review.libraryRecentImportHelp', {defaultValue:'Choose a batch size; existing games are not overwritten.'})}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor="library-import-limit" className="text-xs text-chesscom-500 dark:text-chesscom-300">
              {t('review.libraryRecentImportLimit', {defaultValue:'Recent games to fetch'})}
            </label>
            <select id="library-import-limit" aria-describedby="library-recent-import-help"
              className="input !min-h-11 w-auto text-sm" value={importLimit} disabled={importMut.isPending}
              onChange={(e) => setImportLimit(Number(e.target.value) as typeof importLimit)}>
              {IMPORT_BATCH_SIZES.map((limit) => <option key={limit} value={limit}>{limit}</option>)}
            </select>
            {linked.map((s) => (
              <button key={s.source} onClick={() => user && importMut.mutate({ source: s.source, accountId: user.id, limit: importLimit })} disabled={importMut.isPending || !user || historyStatusQuery.data?.[s.source]?.state === 'running'} className="btn-secondary min-h-11">
                <Download aria-hidden="true" className="h-4 w-4" />
                {importMut.isPending && importMut.variables?.source === s.source ? t('review.importing') : `${s.label} (@${s.username})`}
              </button>
            ))}
          </div>
        </section>
        {renderImportFeedback('provider')}
      </>)}

      <section className="card flex min-w-0 flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
        aria-label={t('review.pgnImportHeading', {defaultValue:'Import a PGN file'})}>
        <div className="min-w-0 sm:max-w-64">
          <h2 className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
            {t('review.pgnImportHeading', {defaultValue:'Import a PGN file'})}
          </h2>
          <p id="library-pgn-help" className="text-xs leading-relaxed text-chesscom-500 dark:text-chesscom-300">
            {t('review.pgnImportHelp', {
              defaultValue:'Import up to 1,000 standard games from a .pgn or .txt file (4 MB max). Existing identical PGNs are not overwritten.',
            })}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex min-h-11 w-full min-w-0 max-w-full items-center gap-2 rounded-md border border-chesscom-200 bg-ui-surface px-2 focus-within:ring-2 focus-within:ring-ui-focus dark:border-chesscom-700 max-[350px]:flex-col max-[350px]:items-start max-[350px]:gap-1.5 max-[350px]:py-2 sm:w-56">
            <span aria-hidden="true" className="shrink-0 rounded border border-chesscom-200 bg-chesscom-100 px-2 py-1.5 text-xs font-medium text-chesscom-900 dark:border-chesscom-600 dark:bg-chesscom-700 dark:text-chesscom-100">
              {t('review.pgnChooseFile', {defaultValue:'Choose a PGN file'})}
            </span>
            <span id="library-pgn-filename" aria-live="polite" className="min-w-0 flex-1 truncate text-xs text-chesscom-500 dark:text-chesscom-300 max-[350px]:w-full max-[350px]:flex-none" title={pgnFile?.name || undefined}>
              {pgnFile?.name || t('review.pgnNoFileSelected', {defaultValue:'No file selected'})}
            </span>
            {/* Keep a full-size native file input for mouse, touch, keyboard and file choosers.
                Its browser-owned English filename UI cannot be localized via lang. */}
            <input id="library-pgn-file" ref={pgnInputRef} type="file" accept=".pgn,.txt,text/plain"
              aria-label={t('review.pgnChooseFile', {defaultValue:'Choose a PGN file'})}
              aria-describedby="library-pgn-help library-pgn-filename"
              className="absolute inset-0 z-10 h-full min-h-11 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
              disabled={pgnMut.isPending}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0] ?? null;
                setPgnFile(file);
              }} />
          </div>
          <button type="button" className="btn-primary min-h-11 shrink-0 text-sm"
            disabled={!pgnFile || pgnMut.isPending || !user}
            onClick={() => {if (pgnFile && user) pgnMut.mutate({file:pgnFile,accountId:user.id});}}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            {pgnMut.isPending ? t('review.pgnImporting', {defaultValue:'Importing PGNs…'})
              : t('review.pgnImportButton', {defaultValue:'Import PGN file'})}
          </button>
        </div>
      </section>
      {renderImportFeedback('pgn')}
      </div>

      {/* Keep late results visible if the controls were collapsed while an import ran. */}
      {!importControlsVisible && (renderImportFeedback('provider') || renderImportFeedback('pgn'))}

      {firstUseEmpty && (
        <section aria-labelledby="library-first-use-title" className="card flex flex-col items-center justify-center gap-3 p-5 text-center sm:p-8">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-800">
            <Inbox className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 id="library-first-use-title" className="text-base font-semibold">
            {t('review.firstUseTitle', {defaultValue:'Your game history starts here'})}
          </h2>
          <p className="max-w-lg text-sm leading-relaxed text-chesscom-500 dark:text-chesscom-300">
            {linked.length === 0
              ? t('review.firstUseUnlinked', {defaultValue:'Import a PGN from your computer or link Chess.com/Lichess to bring in recent games.'})
              : t('review.firstUseLinked', {defaultValue:'Import your complete history above, or choose a PGN file from your computer.'})}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="btn-primary min-h-11 text-sm"
              onClick={() => pgnInputRef.current?.click()} disabled={pgnMut.isPending}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              {t('review.firstUsePickPgn', {defaultValue:'Choose a PGN file to get started'})}
            </button>
            {linked.length === 0 && (
              <Link to="/settings" className="btn-secondary min-h-11 text-sm">
                <SettingsIcon className="h-4 w-4" aria-hidden="true" />
                {t('review.firstUseConnect', {defaultValue:'Connect a chess account'})}
              </Link>
            )}
          </div>
        </section>
      )}

      {openingSummaryError && exploreMode === 'openings' && (
        <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 border-bad/30 p-3 sm:p-4">
          <p className="text-sm text-bad">
            {t('review.libraryOpeningsLoadError', {
              defaultValue: 'Opening highlights could not be loaded. Your saved games are still available.',
            })}
          </p>
          <button type="button" className="btn-secondary min-h-11 text-sm"
            disabled={openingSummaryFetching} onClick={() => void retryOpeningSummary()}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('review.libraryRetryOpenings', {defaultValue: 'Retry opening highlights'})}
          </button>
        </div>
      )}

      {(total > 0 || (openingSummary?.total ?? 0) > 0 || (opponentSummary?.total ?? 0) > 0) && (
        <section className="card space-y-3 p-3 sm:p-4" aria-labelledby="library-explore-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="library-explore-title" className="flex items-center gap-2 text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              <BookOpen className="h-4 w-4 text-chesscom-500" aria-hidden="true" />
              {t('review.libraryExplore', {defaultValue: 'Explore your game history'})}
            </h2>
            <div role="group" aria-label={t('review.libraryExploreBy', {defaultValue: 'Explore saved games by'})}
              className="flex w-full gap-1 rounded-lg border border-chesscom-200 p-0.5 dark:border-chesscom-700 sm:inline-flex sm:w-auto sm:p-1">
              {(['openings', 'opponents'] as ExploreMode[]).map((mode) => (
                <button type="button" key={mode} aria-pressed={exploreMode === mode}
                  className={cn('min-h-11 min-w-0 flex-1 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500 sm:flex-none',
                    exploreMode === mode ? 'bg-chesscom-100 text-chesscom-900 dark:bg-chesscom-700 dark:text-chesscom-100'
                      : 'text-chesscom-500 hover:bg-chesscom-50 dark:text-chesscom-300 dark:hover:bg-chesscom-800')}
                  onClick={() => setExploreMode(mode)}>
                  {mode === 'openings' ? t('review.libraryExploreOpenings', {defaultValue: 'Openings'})
                    : t('review.libraryExploreOpponents', {defaultValue: 'Opponents'})}
                </button>
              ))}
            </div>
          </div>

          {exploreMode === 'openings' ? (
            <>
              {openingSummary && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-chesscom-500 dark:text-chesscom-300">
                  <p>{t('review.libraryOpeningCoverage', {
                    classified: openingSummary.classified, total: openingSummary.total,
                    defaultValue: `${openingSummary.classified.toLocaleString()} of ${openingSummary.total.toLocaleString()} saved games have a recognized opening`,
                  })}</p>
                  {openingSummary.unclassified > 0 && <span>{t('review.libraryUnclassified', {
                    count: openingSummary.unclassified,
                    defaultValue: `${openingSummary.unclassified.toLocaleString()} not classified yet`,
                  })}</span>}
                </div>
              )}
              {openingSummary && Array.isArray(openingSummary.openings) && openingSummary.openings.length > 0 ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                  {openingSummary.openings.map(({name, games: count}) => (
                    <button key={name} type="button" onClick={() => browseOpening(name)}
                      aria-pressed={selectedOpening === name}
                      aria-label={t('review.libraryOpenOpening', {name, count, defaultValue: `Show ${count} saved games in ${name}`})}
                      className={cn('min-w-0 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500',
                        selectedOpening === name
                          ? 'border-gold-500 bg-gold-500/10 text-chesscom-900 dark:text-chesscom-100'
                          : 'border-chesscom-200 bg-white hover:border-chesscom-400 dark:border-chesscom-700 dark:bg-chesscom-800 dark:hover:border-chesscom-500')}>
                      <span className="block truncate text-xs font-semibold" title={name}>{name}</span>
                      <span className="mt-1 block text-xs text-chesscom-500 dark:text-chesscom-300">
                        {t('review.libraryOpeningGames', {count, defaultValue: `${count.toLocaleString()} games`})}
                      </span>
                    </button>
                  ))}
                </div>
              ) : openingSummary ? (
                <p className="text-xs text-chesscom-500 dark:text-chesscom-300">
                  {t('review.libraryOpeningEmpty', {defaultValue: 'Opening details will appear here as games are recognized during import or review.'})}
                </p>
              ) : !openingSummaryError && (
                <p role="status" className="text-xs text-chesscom-500 dark:text-chesscom-300">
                  {t('review.libraryLoadingOpenings', {defaultValue: 'Loading opening highlights…'})}
                </p>
              )}
            </>
          ) : opponentSummaryError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-bad">
              <span>{t('review.libraryOpponentsLoadError', {
                defaultValue: 'Your frequent opponents could not be loaded. Your saved games are still available.',
              })}</span>
              <button type="button" className="btn-secondary min-h-11 text-xs"
                disabled={opponentSummaryFetching} onClick={() => void retryOpponentSummary()}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t('review.libraryRetryOpponents', {defaultValue: 'Retry opponents'})}
              </button>
            </div>
          ) : opponentSummary ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-chesscom-500 dark:text-chesscom-300">
                <p>{t('review.libraryOpponentCoverage', {
                  identified: opponentSummary.identified, total: opponentSummary.total,
                  defaultValue: `${opponentSummary.identified.toLocaleString()} of ${opponentSummary.total.toLocaleString()} imported online games have an identifiable opponent`,
                })}</p>
                {opponentSummary.unidentified > 0 && <span>{t('review.libraryOpponentUnknown', {
                  count: opponentSummary.unidentified,
                  defaultValue: `${opponentSummary.unidentified.toLocaleString()} without confirmed identity`,
                })}</span>}
              </div>
              {Array.isArray(opponentSummary.opponents) && opponentSummary.opponents.length > 0 ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                  {opponentSummary.opponents.map(({source, name, games: count}) => {
                    const provider = source === 'chesscom' ? 'Chess.com' : 'Lichess';
                    const active = selectedOpponent.trim().toLowerCase() === name.trim().toLowerCase() && filters.source === source;
                    return (
                      <button key={`${source}:${name.toLowerCase()}`} type="button" onClick={() => browseOpponent(source, name)}
                        aria-pressed={active}
                        aria-label={t('review.libraryOpenOpponent', {name, count, provider,
                          defaultValue: `Show ${count} ${provider} games against ${name}`})}
                        className={cn('min-w-0 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500',
                          active ? 'border-gold-500 bg-gold-500/10 text-chesscom-900 dark:text-chesscom-100'
                            : 'border-chesscom-200 bg-white hover:border-chesscom-400 dark:border-chesscom-700 dark:bg-chesscom-800 dark:hover:border-chesscom-500')}>
                        <span className="block truncate text-xs font-semibold" title={name}>{name}</span>
                        <span className="mt-1 block text-xs leading-snug text-chesscom-500 dark:text-chesscom-300">
                          {t('review.libraryOpponentGames', {provider, count,
                            defaultValue: `${provider} · ${count.toLocaleString()} games`})}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-chesscom-500 dark:text-chesscom-300">
                  {t('review.libraryOpponentEmpty', {defaultValue: 'Import Chess.com or Lichess games to explore confirmed online opponents.'})}
                </p>
              )}
            </>
          ) : (
            <p role="status" className="text-xs text-chesscom-500 dark:text-chesscom-300">
              {t('review.libraryLoadingOpponents', {defaultValue: 'Loading frequent opponents…'})}
            </p>
          )}
        </section>
      )}

      {/* Filter bar — search + starred-only toggle. */}
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label={t('review.searchPlaceholder', { defaultValue: 'Search saved games' })}>
        <div className="relative min-w-[12rem] flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-chesscom-400" />
          <input
            ref={searchInputRef}
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            type="search"
            maxLength={MAX_SEARCH_LENGTH}
            aria-label={t('review.searchPlaceholder', { defaultValue: 'Search players, opening, notes…' })}
            placeholder={t('review.searchPlaceholder', { defaultValue: 'Search players, opening, notes…' })}
            className="input !min-h-11 pl-8 pr-12 text-sm"
          />
          {searchDraft && (
            <button
              type="button"
              onClick={clearLibrarySearch}
              className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-chesscom-500 hover:bg-chesscom-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500 dark:hover:bg-chesscom-700"
              aria-label={t('review.libraryClearSearch', {defaultValue: 'Clear search'})}
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          ref={starredFilterRef}
          onClick={toggleBookmarkedOnly}
          aria-pressed={bookmarkedOnly}
          className={cn(
            'inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors',
            bookmarkedOnly
              ? 'border-gold-500 bg-gold-500/10 text-gold-700 dark:text-gold-400'
              : 'border-chesscom-200 bg-white text-chesscom-600 hover:bg-chesscom-50 dark:border-chesscom-700 dark:bg-chesscom-800 dark:text-chesscom-300',
          )}
          title={t('review.starredOnly', { defaultValue: 'Starred only' })}
        >
          <Star className={cn('h-3.5 w-3.5', bookmarkedOnly && 'fill-gold-500')} />
          {bookmarkedOnly ? t('review.starredFilterOn', { defaultValue: 'Starred only' }) : t('review.starredFilterOff', { defaultValue: 'All games' })}
        </button>
        <div ref={datePickerRef} className="relative">
          <button type="button" aria-controls="library-date-range" aria-expanded={datePickerOpen}
            aria-haspopup="true" onClick={() => setDatePickerOpen(open => !open)}
            className={cn('btn-secondary min-h-11 gap-2 text-xs', (fromDate || toDate) && 'border-gold-500 text-gold-700 dark:text-gold-400')}>
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
            {t('review.dateRangeButton', {defaultValue:'Dates'})}
            {(fromDate || toDate) && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-gold-500" />}
          </button>
          {datePickerOpen && (
            <div id="library-date-range" role="group" aria-label={t('review.dateRange', {defaultValue:'Game date range'})}
              className="absolute right-0 top-full z-30 mt-2 w-[min(19rem,calc(100vw-2.5rem))] space-y-3 rounded-lg border border-chesscom-200 bg-white p-3 shadow-xl dark:border-chesscom-700 dark:bg-chesscom-800">
              <label className="block text-xs text-chesscom-500 dark:text-chesscom-300">
                <span className="mb-1 block">{t('review.fromDate', {defaultValue:'From date'})}</span>
                <input aria-label={t('review.gamesFromDate', {defaultValue:'Games from date'})} type="date" value={fromDate}
                  onChange={(e) => updateDateFilter('from_date', e.target.value)}
                  className="input !min-h-11 w-full min-w-0 text-sm" />
              </label>
              <label className="block text-xs text-chesscom-500 dark:text-chesscom-300">
                <span className="mb-1 block">{t('review.throughDate', {defaultValue:'Through date'})}</span>
                <input aria-label={t('review.gamesThroughDate', {defaultValue:'Games through date'})} type="date" value={toDate}
                  onChange={(e) => updateDateFilter('to_date', e.target.value)}
                  className="input !min-h-11 w-full min-w-0 text-sm" />
              </label>
              {dateAdjustment && navigationType !== 'POP' && <p role="status" className="text-xs leading-relaxed text-chesscom-600 dark:text-chesscom-300">
                {dateAdjustment === 'end'
                  ? t('review.libraryEndDateCleared', {defaultValue:'End date cleared because it is before the new start date.'})
                  : t('review.libraryStartDateCleared', {defaultValue:'Start date cleared because it is after the new end date.'})}
              </p>}
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary min-h-11 text-xs" onClick={() => {
                  const next = new URLSearchParams(searchParams);
                  next.delete('from_date'); next.delete('to_date');
                  setDateAdjustment(null); setSearchParams(next);
                }}>{t('review.clearDates', {defaultValue:'Clear'})}</button>
                <button type="button" className="btn-primary min-h-11 text-xs" onClick={() => setDatePickerOpen(false)}>
                  {t('review.doneDates', {defaultValue:'Done'})}
                </button>
              </div>
            </div>
          )}
        </div>
        <button type="button" aria-controls="library-filters" aria-expanded={mobileFiltersOpen}
          onClick={() => setMobileFiltersOpen(open => !open)}
          className="btn-secondary min-h-11 gap-2 text-sm sm:hidden">
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {advancedFilterCount > 0
            ? t('review.libraryMobileFilterCount', {
              count:advancedFilterCount, defaultValue:`Filters (${advancedFilterCount})`,
            })
            : t('review.libraryMobileFilters', {defaultValue:'Filters'})}
        </button>
        <span className="text-xs text-chesscom-500" aria-live="polite" aria-atomic="true">
          {isLoading ? t('common.loading', { defaultValue: 'Loading games…' }) : initialError
            ? t('review.loadError', { defaultValue: 'Could not load games' })
            : t('review.libraryVisibleCount', {
              visible: visitedCount.toLocaleString(i18n?.language || 'en'),
              total: total.toLocaleString(i18n?.language || 'en'),
              defaultValue: `${visitedCount.toLocaleString()} of ${total.toLocaleString()} ${t('review.games', { defaultValue: 'games' })}`,
            })}
          {isFetching && !isLoading && <span className="sr-only"> · {t('review.libraryUpdating', {defaultValue:'Updating'})}</span>}
        </span>
      </div>

      {emptyFilteredResults && (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4">
          <div className="flex min-w-0 items-center gap-2">
            <Inbox aria-hidden="true" className="h-5 w-5 shrink-0 text-chesscom-400" />
            <div role="status" className="min-w-0 text-sm font-semibold">
              {q || activeFilters
                ? t('review.noMatches', { defaultValue: 'No games match your search' })
                : t('review.noStarred', { defaultValue: 'No starred games yet' })}
            </div>
          </div>
          {q || activeFilters ? (
            <button type="button" onClick={clearLibraryFilters} className="btn-secondary min-h-11 text-sm">
              {t('review.clearLibraryFilters', { defaultValue: 'Clear filters' })}
            </button>
          ) : (
            <button type="button" onClick={toggleBookmarkedOnly} className="btn-secondary min-h-11 text-sm">
              {t('review.showAll', { defaultValue: 'Show all games' })}
            </button>
          )}
        </div>
      )}

      <div id="library-filters" role="group" className={cn('grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center',
        mobileFiltersOpen ? 'grid' : 'hidden')}
        aria-label={t('review.libraryFilterGroup', { defaultValue: 'Filter and sort games' })}>
        {(Object.keys(FILTER_OPTIONS) as FilterName[]).map((key) => {
          const filterLabel = t(`review.libraryFilterLabel.${key}`, { defaultValue: {
            source: 'Game source', time_class: 'Game speed', result: 'Game result',
            analyzed: 'Review status', sort: 'Sort games',
          }[key] });
          return <label key={key} className="block min-w-0 text-xs text-chesscom-500 sm:w-auto">
            <span className="sr-only">{filterLabel}</span>
            <select aria-label={filterLabel}
              className="input !min-h-11 w-full min-w-0 text-xs sm:w-auto" value={filters[key]}
              onChange={(e) => updateFilter(key, e.target.value)}>
              {FILTER_OPTIONS[key].map(([value, label]) => <option key={value} value={value}>
                {t(`review.libraryFilterOptions.${key}.${value || 'all'}`, { defaultValue: label })}
              </option>)}
            </select>
          </label>;
        })}
        {(activeFilters || bookmarkedOnly || q) && !emptyFilteredResults && <button type="button" className="btn-secondary col-span-2 text-xs sm:w-auto"
          onClick={clearLibraryFilters}>{t('review.clearLibraryFilters', { defaultValue: 'Clear filters' })}</button>}
      </div>

      {filters.analyzed && <p role="status" className="text-xs text-chesscom-500">
        {t('review.libraryAnalysisFilterHelp', {defaultValue:'This filter checks stored analysis records, not verified scores. Some records may need reanalysis.'})}
      </p>}

      {hiddenBookmarkFailures.length > 0 && (
        <div role="alert" className="card flex flex-wrap items-center justify-between gap-2 border-bad/30 p-3">
          <p className="text-sm text-bad">{t('review.bookmarkFailed', {defaultValue:'Bookmark could not be saved. Try again.'})}</p>
          <div className="flex max-w-full min-w-0 flex-wrap gap-2">
            {hiddenBookmarkFailures.map(failure => (
              <Link key={failure.id} to={`/review/${failure.id}`}
                className="btn-secondary min-h-11 min-w-0 max-w-full whitespace-normal break-words px-3 text-left text-xs">
                {t('review.bookmarkFailureOpenGame', {defaultValue:'Open game to retry'})}
                {hiddenBookmarkFailures.length > 1 ? ` · ${failure.players}` : ''}
              </Link>
            ))}
          </div>
        </div>
      )}

      {selectedOpening && (
        <p className="text-xs text-chesscom-500 dark:text-chesscom-300" role="status">
          {t('review.libraryFilteredOpening', {name: selectedOpening, defaultValue: `Showing games in ${selectedOpening}`})}
        </p>
      )}
      {selectedOpponent && (
        <p className="text-xs text-chesscom-500 dark:text-chesscom-300" role="status">
          {t('review.libraryFilteredOpponent', {
            name: selectedOpponent, provider: filters.source === 'chesscom' ? 'Chess.com' : 'Lichess',
            defaultValue: `Showing ${filters.source === 'chesscom' ? 'Chess.com' : 'Lichess'} games against ${selectedOpponent}`,
          })}
        </p>
      )}

      {initialError && (
        <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 border-bad/30 p-4">
          <p className="text-sm text-bad">{t('review.loadError', { defaultValue: 'Your game library could not be loaded. Please try again.' })}</p>
          <button type="button" onClick={() => void refetch()} className="btn-secondary text-sm">
            <RefreshCw className="h-4 w-4" />{t('common.retry', { defaultValue: 'Retry' })}
          </button>
        </div>
      )}
      {isLoading && !initialError && (
        <div role="status" aria-label={t('common.loading', { defaultValue: 'Loading games' })} className="grid gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card flex h-16 animate-pulse items-center gap-3 p-3">
              <div className="h-10 w-10 rounded-lg bg-chesscom-200 dark:bg-chesscom-700" />
              <div className="flex-1 space-y-1">
                <div className="h-3 w-1/3 rounded bg-chesscom-200 dark:bg-chesscom-700" />
                <div className="h-2 w-1/4 rounded bg-chesscom-100 dark:bg-chesscom-800" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && !initialError && games.length > 0 && !windowUnavailable && (
        <>
        {visitedCount > MOUNTED_GAME_LIMIT && (
          <div className="flex flex-wrap items-center justify-between gap-2" role="group"
            aria-label={t('review.libraryLoadedNavigation', {defaultValue:'Loaded game groups'})}>
            <p className="text-xs text-chesscom-500" role="status" aria-atomic="true">
              {t('review.libraryLoadedRange', {from:(windowStart+1).toLocaleString(i18n?.language || 'en'),
                to:(windowStart+mountedGames.length).toLocaleString(i18n?.language || 'en'),
                defaultValue:`Showing loaded games ${windowStart+1}–${windowStart+mountedGames.length}`})}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary min-h-11 text-xs" disabled={windowStart === 0 || isFetching || restoringWindow}
                onClick={() => void restoreWindow(windowStart-MOUNTED_GAME_LIMIT)}>{t('review.libraryPreviousLoaded', {defaultValue:'Previous loaded games'})}</button>
              <button ref={nextWindowRef} type="button" className="btn-secondary min-h-11 text-xs" disabled={windowStart>=lastVisitedWindow || isFetching || restoringWindow}
                onClick={() => void restoreWindow(windowStart+MOUNTED_GAME_LIMIT)}>{t('review.libraryNextLoaded', {defaultValue:'Next loaded games'})}</button>
            </div>
          </div>
        )}
        <div className="grid min-w-0 grid-cols-1 gap-2" aria-busy={isFetching}>
          {mountedGames.map((g, index) => <GameCard key={`${user?.id}:${g.id}`} g={g} accountId={user?.id} starredOnly={bookmarkedOnly}
            bookmarkError={bookmarkFailures.some(failure => failure.id === g.id)} bookmarkPending={pendingBookmarkIds.has(g.id)}
            focusLinkRef={index === 0 ? firstVisibleGameRef : index+windowStart === pageRequestRef.current?.start ? firstAppendedGameRef : undefined}
            restoreKeyboardFocus={() => starredFilterRef.current?.focus()}
            onBookmarkAttempt={(gameId) => setBookmarkFailures(current => current.filter(failure => failure.id !== gameId))}
            onBookmarkFailure={(gameId, players) => {
              if (accountIdRef.current === user?.id) setBookmarkFailures(current =>
                current.some(failure => failure.id === gameId) ? current : [...current, {id:gameId, players}]);
            }} />)}
        </div>
        {visitedCount > MOUNTED_GAME_LIMIT && (
          <div className="flex flex-wrap justify-center gap-2" role="group"
            aria-label={t('review.libraryLoadedNavigationEnd', {defaultValue:'Loaded game groups at end of list'})}>
            <button type="button" className="btn-secondary min-h-11 text-xs" disabled={windowStart === 0 || isFetching || restoringWindow}
              onClick={() => void restoreWindow(windowStart-MOUNTED_GAME_LIMIT)}>{t('review.libraryPreviousLoaded', {defaultValue:'Previous loaded games'})}</button>
            <button type="button" className="btn-secondary min-h-11 text-xs" disabled={windowStart>=lastVisitedWindow || isFetching || restoringWindow}
              onClick={() => void restoreWindow(windowStart+MOUNTED_GAME_LIMIT)}>{t('review.libraryNextLoaded', {defaultValue:'Next loaded games'})}</button>
          </div>
        )}
        </>
      )}
      {restoringWindow&&<p role="status" className="text-center text-sm text-chesscom-500">{t('common.loading',{defaultValue:'Loading games…'})}</p>}
      {(windowUnavailable||windowFailure?.scope===paginationScope)&&<div role="alert" className="card flex flex-wrap items-center justify-center gap-3 border-bad/30 p-3">
        <span className="text-sm text-bad">{t('review.libraryRestoreFailed',{defaultValue:'Could not restore this group. Retry or restart paging to refresh the library.'})}</span>
        {!windowUnavailable&&windowFailure?.scope===paginationScope&&
          <button className="btn-secondary min-h-11 text-sm" onClick={()=>void restoreWindow(windowFailure.start)}>{t('common.retry',{defaultValue:'Retry'})}</button>}
        <button ref={restartWindowRef} className="btn-secondary min-h-11 text-sm" onClick={()=>void restartPaging()}>{t('review.libraryRestartPaging',{defaultValue:'Restart library paging'})}</button>
      </div>}
      {!windowUnavailable && !restoringWindow && !isLoading && !initialError && atLastWindow && isFetchNextPageError && (
        <div role="alert" className="card flex flex-wrap items-center justify-center gap-3 border-bad/30 p-3">
          <span className="text-sm text-bad">{t('review.moreFailed', { defaultValue: 'Could not load more games. Your loaded games are still available.' })}</span>
          <button ref={retryMoreRef} type="button" className="btn-secondary min-h-11 shrink-0 text-sm"
            onClick={(event) => {
              pageRequestRef.current = {start:retainedEnd,scope:paginationScope,windowStart,keyboard:event.detail===0,trigger:event.currentTarget};
              void fetchNextPage();
            }}>
            {t('review.retryMore', { defaultValue: 'Retry' })}
          </button>
        </div>
      )}
      {!windowUnavailable && !restoringWindow && !isLoading && !initialError && atLastWindow && hasNextPage && !isFetchNextPageError && (
        <div className="flex justify-center">
          <button ref={loadMoreRef} type="button" className="btn-secondary min-h-11 px-5 text-sm" disabled={isFetchingNextPage}
            onClick={(event) => {
              pageRequestRef.current = {start:retainedEnd,scope:paginationScope,windowStart,keyboard:event.detail===0,trigger:event.currentTarget};
              void fetchNextPage();
            }}>
            {isFetchingNextPage ? t('common.loading', { defaultValue: 'Loading games…' }) : t('review.loadMore', { defaultValue: 'Load more games' })}
          </button>
        </div>
      )}
      {!isLoading && !initialError && !paginated && total > games.length && games.length >= LEGACY_MAX_VISIBLE && (
        <p className="text-center text-xs leading-relaxed text-chesscom-500 dark:text-chesscom-400">
          {t('review.searchOlderGames', { defaultValue: 'Showing the 200 most recent matches. Search by player, opening, or notes to find older games across your entire library.' })}
        </p>
      )}
    </div>
  );
}

function GameCard({ g, accountId, starredOnly, bookmarkError, bookmarkPending, focusLinkRef, restoreKeyboardFocus, onBookmarkAttempt, onBookmarkFailure }: {
  g: GameRow; accountId: number | undefined; starredOnly: boolean;
  bookmarkError: boolean; bookmarkPending: boolean;
  focusLinkRef?: Ref<HTMLAnchorElement>;
  restoreKeyboardFocus: () => void;
  onBookmarkAttempt: (id: number) => void; onBookmarkFailure: (id: number, players: string) => void;
}) {
  const { t, i18n } = useTranslation();
  // The same display identities must be announced by the Practice action:
  // imported PGNs can have missing or whitespace-only White/Black headers.
  const unknownPlayer = t('review.unknownPlayer', {defaultValue:'Unknown player'});
  const whiteName = g.white?.trim() || unknownPlayer;
  const blackName = g.black?.trim() || unknownPlayer;
  const qc = useQueryClient();
  const bookmarkButtonRef = useRef<HTMLButtonElement | null>(null);
  const keyboardBookmarkRef = useRef(false);
  const retryKeyboardFocusRef = useRef(false);
  const star = useMutation({
    mutationKey:['library-bookmark', accountId, g.id],
    mutationFn: (next: boolean) => api.patch(`/api/games/${g.id}/bookmark`, { bookmarked: next }),
    onMutate: async (next: boolean) => {
      onBookmarkAttempt(g.id);
      await qc.cancelQueries({ predicate: ({ queryKey }) => isOwnGameQuery(queryKey, accountId) });
      // A pending removal in Starred only must not display an unstarred card
      // inside the filtered list. Keep it visible and starred until the
      // server confirms; that also preserves the card's retryable error UI.
      if (!(starredOnly && !next)) {
        qc.setQueriesData({ predicate: ({ queryKey }) => isOwnGameQuery(queryKey, accountId) },
          (old) => updateBookmarkInCache(old, g.id, next ? 1 : 0));
      }
    },
    onError: (_error, next) => {
      retryKeyboardFocusRef.current = keyboardBookmarkRef.current;
      keyboardBookmarkRef.current = false;
      if (!(starredOnly && !next)) {
        qc.setQueriesData({ predicate: ({ queryKey }) => isOwnGameQuery(queryKey, accountId) },
          (old) => updateBookmarkInCache(old, g.id, next ? 0 : 1));
      }
      onBookmarkFailure(g.id, `${whiteName} ${t('players.vs')} ${blackName}`);
    },
    onSuccess: (_result, next) => {
      // A keyboard-activated unstar removes its own focused button after the
      // Starred-only refetch. Land on a stable nearby control, unless the
      // player has already focused something else while the request ran.
      if (starredOnly && !next && keyboardBookmarkRef.current && bookmarkButtonRef.current?.isConnected &&
          (document.activeElement === bookmarkButtonRef.current || document.activeElement === document.body)) {
        restoreKeyboardFocus();
      }
      keyboardBookmarkRef.current = false;
    },
    onSettled: () => qc.invalidateQueries({ predicate: ({ queryKey }) => isOwnGameQuery(queryKey, accountId) }),
  });
  useEffect(() => {
    // A pending mutation disables its button, causing browsers to move focus
    // away. After rejection, return keyboard users to the enabled Retry
    // action, but never steal focus from a control they moved to meanwhile.
    if (bookmarkError && !star.isPending && retryKeyboardFocusRef.current) {
      retryKeyboardFocusRef.current = false;
      if (document.activeElement === document.body) bookmarkButtonRef.current?.focus();
    }
  }, [bookmarkError, star.isPending]);
  const isStarred = !!g.bookmarked;

  return (
    <div className="card-hover group relative flex flex-col items-stretch gap-2 p-3 sm:flex-row sm:items-center sm:gap-4 sm:p-4">
      <Link ref={focusLinkRef} to={`/review/${g.id}`} className="flex min-w-0 flex-1 items-start gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500 sm:items-center sm:gap-4">
        <ResultIcon r={g.result} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="inline-flex max-w-full min-w-0 items-baseline gap-x-2">
              <span title={g.white?.trim() || undefined} className={cn('min-w-0 font-semibold', g.white?.trim() ? 'truncate' : 'whitespace-normal break-words text-xs leading-snug', g.user_color === 'white' ? 'text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-700 dark:text-chesscom-200')}>{whiteName}</span>
              <span className="shrink-0 text-chesscom-400">{t('players.vs')}</span>
              <span title={g.black?.trim() || undefined} className={cn('min-w-0 font-semibold', g.black?.trim() ? 'truncate' : 'whitespace-normal break-words text-xs leading-snug', g.user_color === 'black' ? 'text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-700 dark:text-chesscom-200')}>{blackName}</span>
            </span>
            <span className="text-xs text-chesscom-400">· {fmtTimeControl(g.time_control, t)}</span>
            {g.opening_name && <span className="hidden truncate text-xs text-chesscom-400 sm:inline">· {g.opening_name}</span>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-chesscom-500">
            <span>{g.end_time ? new Date(g.end_time).toLocaleDateString(i18n?.language || undefined)
              : g.source === 'imported' ? t('review.pgnUnknownDate', {defaultValue:'Date unavailable'})
                : t('review.inProgress', { defaultValue: 'In progress' })}</span>
            <span>·</span>
            <span>{t(`review.source.${g.source}`, { defaultValue: g.source })}</span>
            {!!g.from_position && <span className="rounded-full bg-chesscom-100 px-2 py-0.5 text-[11px] dark:bg-chesscom-800">{t('review.fromPosition')}</span>}
            {g.notes && <span className="ml-1 italic text-chesscom-400">· {t('review.hasNote')}</span>}
          </div>
          {g.opening_name && (
            <div className="mt-1 max-w-full truncate text-xs text-chesscom-500 dark:text-chesscom-300 sm:hidden"
              title={g.opening_name}>
              {g.opening_name}
            </div>
          )}
        </div>
        {g.analyzed ? (
          <div className="hidden shrink-0 text-right text-xs sm:block">
            <div className="text-[11px] uppercase tracking-wider text-chesscom-400" title="Stockfish-based Patzer accuracy estimate; not Chess.com CAPS2.">{t('review.accuracy')} <span className="normal-case tracking-normal">· Patzer</span></div>
            <div className="font-mono text-sm font-semibold tabular-nums">
              <span className="text-chesscom-700 dark:text-chesscom-200">{fmtAccuracy(g.accuracy_white)}</span>
              <span className="mx-1 text-chesscom-400">/</span>
              <span className="text-chesscom-700 dark:text-chesscom-200">{fmtAccuracy(g.accuracy_black)}</span>
            </div>
          </div>
        ) : (
          <span className="badge hidden shrink-0 gap-1 bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-700 dark:text-chesscom-300 sm:inline-flex">
            <BookOpen aria-hidden="true" className="h-3 w-3" /> {g.analysis_candidate ? t('review.reanalyze', {defaultValue:'Re-analyze'}) : t('review.analyze', { defaultValue: 'Analyze' })}
          </span>
        )}
      </Link>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-chesscom-200 pt-2 dark:border-chesscom-700 sm:contents sm:border-0 sm:pt-0">
        <span className="min-w-0 truncate text-xs text-chesscom-500 dark:text-chesscom-300 sm:hidden">
          {g.analyzed && g.user_color
            ? `${t('review.accuracy')}: ${fmtAccuracy(g.user_color === 'black' ? g.accuracy_black : g.accuracy_white)}`
            : g.analyzed ? t('review.analysisReady', { defaultValue: 'Analysis available' })
              : g.analysis_candidate ? t('review.reanalyze', {defaultValue:'Re-analyze'}) : t('review.notAnalyzed', { defaultValue: 'Not reviewed yet' })}
        </span>
      {g.analyzed && g.end_time && g.result !== '*' && g.result !== 'ongoing' ? (
        <Link to={`/review/${g.id}?practice=1`}
          aria-label={t('practice.entryAria', { white: whiteName, black: blackName })}
          className="btn-secondary min-h-11 shrink-0 px-2 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold-500 sm:px-3">
          {t('practice.entry')}
        </Link>
      ) : null}
      <button
        ref={bookmarkButtonRef}
        onClick={(e) => {
          e.preventDefault(); e.stopPropagation();
          keyboardBookmarkRef.current = e.detail === 0;
          star.mutate(!isStarred);
        }}
        title={isStarred ? t('review.removeBookmark', { defaultValue: 'Remove bookmark' }) : t('review.bookmarkGame', { defaultValue: 'Bookmark game' })}
        aria-label={isStarred ? t('review.removeBookmark', { defaultValue: 'Remove bookmark' }) : t('review.bookmarkGame', { defaultValue: 'Bookmark game' })}
        aria-pressed={isStarred}
        disabled={star.isPending || bookmarkPending || accountId == null}
        className={cn(
          'min-h-11 min-w-11 shrink-0 rounded-md p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500',
          isStarred
            ? 'text-gold-500 hover:bg-gold-500/15'
            : 'text-chesscom-400 hover:bg-chesscom-100 hover:text-gold-500 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus:opacity-100 dark:hover:bg-chesscom-700',
        )}
      >
        <Star className={cn('h-4 w-4', isStarred && 'fill-gold-500')} />
      </button>
      {bookmarkError && (
        <span role="alert" className="basis-full rounded bg-cream px-2 py-1 text-xs leading-snug text-bad dark:bg-chesscom-900 sm:absolute sm:bottom-0 sm:right-12 sm:basis-auto sm:py-0">
          {t('review.bookmarkFailed', { defaultValue: 'Bookmark could not be saved. Try again.' })}
        </span>
      )}
      </div>
    </div>
  );
}

function ResultIcon({ r }: { r: string }) {
  if (r === 'win') return <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-board-dark/15 text-board-dark"><Trophy className="h-4 w-4" /></div>;
  if (r === 'loss') return <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-mistake/15 text-mistake"><Frown className="h-4 w-4" /></div>;
  return <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-700 dark:text-chesscom-300">
    {r === 'draw' ? <Equal className="h-4 w-4" /> : <BookOpen className="h-4 w-4" />}
  </div>;
}
