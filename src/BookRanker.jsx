import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus, Swords, ListOrdered, Upload, Trash2, BookOpen, ChevronUp, ChevronDown,
  X, Edit3, Check, ChevronRight, Search, Download, ArrowLeft, History, Star,
  RefreshCw, AlertTriangle,
} from 'lucide-react';

// --- Elo ---------------------------------------------------------------------
const DEFAULT_RATING = 1200;
const K = 32;
const expected = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));
const newRating = (rating, expected, score) => Math.round(rating + K * (score - expected));
const starsToRating = (stars) => (!stars || stars <= 0 ? DEFAULT_RATING : Math.round(900 + stars * 120));

// --- Persistence -------------------------------------------------------------
const STORAGE_KEY = 'the-stacks:v2';

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.series)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    // Quota or unavailable — degrade silently
    console.warn('Could not save to localStorage:', e);
  }
}

// --- Cover lookup (Open Library) --------------------------------------------
// Two strategies:
//   1. If we have an ISBN, build a direct URL — no fetch needed.
//      Open Library returns a real 404 for missing covers when default=false.
//      Browsers fire <img>'s onError for those.
//   2. Otherwise, hit the search API to resolve a cover_edition_key, then
//      build the URL from that.
function coverUrlFromIsbn(isbn) {
  if (!isbn) return null;
  const clean = String(isbn).replace(/[^0-9X]/gi, '');
  if (!clean) return null;
  return `https://covers.openlibrary.org/b/isbn/${clean}-M.jpg?default=false`;
}

async function searchCoverByTitle(title, author) {
  try {
    const params = new URLSearchParams({ title, limit: '1' });
    if (author) params.set('author', author);
    const res = await fetch(`https://openlibrary.org/search.json?${params.toString()}`);
    if (!res.ok) return null;
    const data = await res.json();
    const doc = data.docs?.[0];
    if (!doc) return null;
    // Prefer cover_i (a cover ID), then cover_edition_key, then isbn
    if (doc.cover_i) {
      return `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false`;
    }
    if (doc.cover_edition_key) {
      return `https://covers.openlibrary.org/b/olid/${doc.cover_edition_key}-M.jpg?default=false`;
    }
    if (doc.isbn && doc.isbn.length) {
      return coverUrlFromIsbn(doc.isbn[0]);
    }
    return null;
  } catch {
    return null;
  }
}

// Resolve a cover URL for a series: try ISBN first (no network), fall back to search.
async function resolveCover(series) {
  const firstBook = series.books[0];
  if (firstBook?.isbn) {
    const url = coverUrlFromIsbn(firstBook.isbn);
    if (url) return url; // <img onError handles 404
  }
  const title = firstBook?.title || series.name;
  return await searchCoverByTitle(title, series.author);
}

// --- App ---------------------------------------------------------------------
export default function BookRanker() {
  const persisted = useMemo(() => loadState(), []);
  const [series, setSeries] = useState(() => persisted?.series ?? seedSeries());
  const [matchups, setMatchups] = useState(() => persisted?.matchups ?? []);

  const [view, setView] = useState('rankings');
  const [detailId, setDetailId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState(null);

  // Persist on every change, debounced lightly via microtask coalescing.
  const saveTimerRef = useRef(null);
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveState({ series, matchups, savedAt: new Date().toISOString() });
    }, 300);
    return () => clearTimeout(saveTimerRef.current);
  }, [series, matchups]);

  // Background-resolve covers for series that haven't tried yet.
  useEffect(() => {
    const needsCover = series.filter((s) => !s.coverTried);
    if (needsCover.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const s of needsCover) {
        const url = await resolveCover(s);
        if (cancelled) return;
        setSeries((cur) => cur.map((x) => (x.id === s.id ? { ...x, coverUrl: url, coverTried: true } : x)));
      }
    })();
    return () => { cancelled = true; };
  }, [series]);

  const [pair, setPair] = useState(null);
  useEffect(() => {
    if (view === 'matchup' && series.length >= 2 && !pair) setPair(pickPair(series));
  }, [view, series, pair]);

  const sorted = useMemo(() => [...series].sort((a, b) => b.rating - a.rating), [series]);
  const filteredSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((s) =>
      s.name.toLowerCase().includes(q) ||
      s.author.toLowerCase().includes(q) ||
      s.books.some((b) => b.title.toLowerCase().includes(q))
    );
  }, [sorted, search]);

  const rankIndex = useMemo(() => {
    const map = new Map();
    sorted.forEach((s, i) => map.set(s.id, i + 1));
    return map;
  }, [sorted]);

  const flash = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2500);
  };

  const addSeries = (s) => {
    const rated = s.books.filter((b) => b.stars > 0);
    const avgStars = rated.length ? rated.reduce((sum, b) => sum + b.stars, 0) / rated.length : 0;
    setSeries((cur) => [
      ...cur,
      {
        id: crypto.randomUUID(),
        name: s.name, author: s.author, books: s.books,
        rating: starsToRating(avgStars),
        matchups: 0, wins: 0,
        coverUrl: null, coverTried: false,
      },
    ]);
  };

  const removeSeries = (id) => {
    setSeries((cur) => cur.filter((s) => s.id !== id));
    setMatchups((cur) => cur.filter((m) => m.winnerId !== id && m.loserId !== id));
  };

  const recordMatch = (winnerId, loserId) => {
    setSeries((cur) => {
      const winner = cur.find((s) => s.id === winnerId);
      const loser = cur.find((s) => s.id === loserId);
      if (!winner || !loser) return cur;
      const ew = expected(winner.rating, loser.rating);
      const el = expected(loser.rating, winner.rating);
      const winnerNew = newRating(winner.rating, ew, 1);
      const loserNew = newRating(loser.rating, el, 0);
      const winnerDelta = winnerNew - winner.rating;
      const loserDelta = loserNew - loser.rating;
      setMatchups((m) => [...m, {
        id: crypto.randomUUID(),
        date: new Date().toISOString(),
        winnerId, loserId,
        winnerName: winner.name, loserName: loser.name,
        winnerRatingBefore: winner.rating, loserRatingBefore: loser.rating,
        winnerDelta, loserDelta,
      }]);
      return cur.map((s) => {
        if (s.id === winnerId) return { ...s, rating: winnerNew, matchups: s.matchups + 1, wins: s.wins + 1 };
        if (s.id === loserId) return { ...s, rating: loserNew, matchups: s.matchups + 1 };
        return s;
      });
    });
    setPair(null);
  };

  const skipPair = () => setPair(null);
  const nudge = (id, delta) => setSeries((cur) => cur.map((s) => (s.id === id ? { ...s, rating: s.rating + delta } : s)));
  const updateSeries = (id, fields) => setSeries((cur) => cur.map((s) => (s.id === id ? { ...s, ...fields } : s)));

  const refreshCover = (id) => {
    setSeries((cur) => cur.map((s) => (s.id === id ? { ...s, coverUrl: null, coverTried: false } : s)));
  };

  const moveBookToSeries = (fromSeriesId, bookIndex, targetSeriesName, order) => {
    setSeries((cur) => {
      const fromSeries = cur.find((s) => s.id === fromSeriesId);
      if (!fromSeries) return cur;
      const book = fromSeries.books[bookIndex];
      if (!book) return cur;
      const movedBook = { ...book, order: order ?? book.order };

      const existing = cur.find(
        (s) => s.id !== fromSeriesId &&
          s.name.toLowerCase() === targetSeriesName.toLowerCase() &&
          s.author.toLowerCase() === fromSeries.author.toLowerCase()
      );

      const remainingBooks = fromSeries.books.filter((_, i) => i !== bookIndex);

      let next = cur.map((s) => {
        if (s.id === fromSeriesId) return { ...s, books: remainingBooks };
        if (existing && s.id === existing.id) {
          return { ...s, books: [...s.books, movedBook].sort((a, b) => (a.order || 0) - (b.order || 0)) };
        }
        return s;
      });

      next = next.filter((s) => s.books.length > 0);

      if (!existing) {
        next.push({
          id: crypto.randomUUID(),
          name: targetSeriesName,
          author: fromSeries.author,
          books: [movedBook],
          rating: movedBook.stars ? starsToRating(movedBook.stars) : fromSeries.rating,
          matchups: 0, wins: 0,
          coverUrl: null, coverTried: false,
        });
      }
      return next;
    });
  };

  const detailSeries = detailId ? series.find((s) => s.id === detailId) : null;
  const detailMatchups = useMemo(
    () => detailId ? matchups.filter((m) => m.winnerId === detailId || m.loserId === detailId).sort((a, b) => new Date(b.date) - new Date(a.date)) : [],
    [matchups, detailId]
  );

  // --- Export / Import -------------------------------------------------------
  const exportJSON = () => {
    const data = { version: 2, exportedAt: new Date().toISOString(), series, matchups };
    download(JSON.stringify(data, null, 2), 'the-stacks-export.json', 'application/json');
    flash('JSON exported');
  };
  const exportCSV = () => {
    const rows = [
      ['Rank', 'Series', 'Author', 'Rating', 'Wins', 'Losses', 'Books', 'Avg Stars'],
      ...sorted.map((s, i) => {
        const rated = s.books.filter((b) => b.stars > 0);
        const avg = rated.length ? (rated.reduce((sum, b) => sum + b.stars, 0) / rated.length).toFixed(2) : '';
        return [
          i + 1, csvEscape(s.name), csvEscape(s.author), s.rating,
          s.wins, s.matchups - s.wins, s.books.length, avg,
        ];
      }),
    ];
    download(rows.map((r) => r.join(',')).join('\n'), 'the-stacks-rankings.csv', 'text/csv');
    flash('CSV exported');
  };

  const importJSON = (parsed, mode) => {
    // Validate shape
    if (!parsed || !Array.isArray(parsed.series)) {
      flash('That JSON doesn\'t look like a Stacks export.');
      return;
    }
    const incomingSeries = parsed.series.map((s) => ({
      // Coerce to expected shape with defensible defaults
      id: s.id || crypto.randomUUID(),
      name: s.name || 'Untitled',
      author: s.author || 'Unknown',
      books: Array.isArray(s.books) ? s.books.map((b) => ({
        title: b.title || '',
        order: b.order ?? 1,
        stars: b.stars ?? 0,
        isbn: b.isbn || null,
      })) : [],
      rating: typeof s.rating === 'number' ? s.rating : DEFAULT_RATING,
      matchups: s.matchups ?? 0,
      wins: s.wins ?? 0,
      coverUrl: s.coverUrl || null,
      coverTried: s.coverTried ?? !!s.coverUrl,
    }));
    const incomingMatchups = Array.isArray(parsed.matchups) ? parsed.matchups : [];

    if (mode === 'replace') {
      setSeries(incomingSeries);
      setMatchups(incomingMatchups);
      flash(`Replaced with ${incomingSeries.length} series, ${incomingMatchups.length} matchups`);
    } else {
      // merge: skip series with duplicate (name + author), pass through matchups whose IDs are new
      const existingKeys = new Set(series.map((s) => `${s.name.toLowerCase()}::${s.author.toLowerCase()}`));
      const newSeries = incomingSeries.filter(
        (s) => !existingKeys.has(`${s.name.toLowerCase()}::${s.author.toLowerCase()}`)
      );
      const existingMatchupIds = new Set(matchups.map((m) => m.id));
      const newMatchups = incomingMatchups.filter((m) => !existingMatchupIds.has(m.id));
      setSeries((cur) => [...cur, ...newSeries]);
      setMatchups((cur) => [...cur, ...newMatchups]);
      flash(`Merged in ${newSeries.length} new series, ${newMatchups.length} new matchups (skipped duplicates)`);
    }
  };

  // Render --------------------------------------------------------------------
  return (
    <div className="min-h-screen w-full" style={styles.app}>
      <style>{globalCSS}</style>

      {!detailSeries && (
        <header style={styles.header}>
          <div style={styles.headerTop}>
            <div style={styles.brandMark}><BookOpen size={18} strokeWidth={1.5} /></div>
            <div>
              <div style={styles.eyebrow}>a personal canon</div>
              <h1 style={styles.title}>The Stacks</h1>
            </div>
          </div>
          <p style={styles.subtitle}>
            A living ranking of your fantasy &amp; sci-fi series. Pit them against
            each other. Nudge what feels off. Let the order earn itself.
          </p>
        </header>
      )}

      {!detailSeries && (
        <nav style={styles.nav}>
          <NavTab active={view === 'rankings'} onClick={() => setView('rankings')} icon={<ListOrdered size={15} />}>Rankings</NavTab>
          <NavTab active={view === 'matchup'} onClick={() => { setView('matchup'); setPair(null); }} icon={<Swords size={15} />}>Matchup</NavTab>
          <NavTab active={view === 'add'} onClick={() => setView('add')} icon={<Plus size={15} />}>Add</NavTab>
          <NavTab active={view === 'import'} onClick={() => setView('import')} icon={<Upload size={15} />}>Import</NavTab>
        </nav>
      )}

      <main style={styles.main}>
        {detailSeries ? (
          <DetailView
            series={detailSeries}
            rank={rankIndex.get(detailSeries.id)}
            matchups={detailMatchups}
            onBack={() => setDetailId(null)}
            onRemove={() => { removeSeries(detailSeries.id); setDetailId(null); }}
            onRefreshCover={() => refreshCover(detailSeries.id)}
          />
        ) : view === 'rankings' ? (
          <RankingsView
            series={filteredSorted}
            allSeries={series}
            search={search}
            setSearch={setSearch}
            onRemove={removeSeries}
            onNudge={nudge}
            onUpdate={updateSeries}
            onMoveToSeries={moveBookToSeries}
            onOpenDetail={(id) => setDetailId(id)}
            onExportJSON={exportJSON}
            onExportCSV={exportCSV}
            editingId={editingId}
            setEditingId={setEditingId}
            expandedId={expandedId}
            setExpandedId={setExpandedId}
          />
        ) : view === 'matchup' ? (
          <MatchupView pair={pair} onPick={recordMatch} onSkip={skipPair} series={series} />
        ) : view === 'add' ? (
          <AddView onAdd={addSeries} onDone={() => setView('rankings')} />
        ) : (
          <ImportView
            onImportGoodreads={(list) => list.forEach(addSeries)}
            onImportJSON={importJSON}
            existingCount={series.length}
            onDone={() => setView('rankings')}
          />
        )}
      </main>

      {!detailSeries && (
        <footer style={styles.footer}>
          {series.length} series · {matchups.length} matchups · saved locally
        </footer>
      )}

      {toast && <div style={styles.toast}>{toast}</div>}
    </div>
  );
}

// --- Cover ------------------------------------------------------------------
function Cover({ series, size }) {
  const dims = size === 'large' ? { w: 92, h: 138 } : size === 'xl' ? { w: 110, h: 165 } : { w: 44, h: 66 };
  // We render the <img> if we have a URL; on error we swap to fallback.
  const [failed, setFailed] = useState(false);
  // Reset failed state when URL changes (e.g., after refresh)
  useEffect(() => { setFailed(false); }, [series.coverUrl]);

  if (series.coverUrl && !failed) {
    return (
      <div style={{ ...styles.coverWrap, width: dims.w, height: dims.h }}>
        <img
          src={series.coverUrl}
          alt={series.name}
          style={styles.coverImg}
          onError={() => setFailed(true)}
          loading="lazy"
        />
      </div>
    );
  }
  return (
    <div style={{ ...styles.coverFallback, width: dims.w, height: dims.h }}>
      <div style={{ ...styles.coverFallbackText, fontSize: size === 'xl' ? 13 : size === 'large' ? 11 : 8 }}>
        {series.name}
      </div>
    </div>
  );
}

// --- Rankings ----------------------------------------------------------------
function RankingsView({
  series, allSeries, search, setSearch, onRemove, onNudge, onUpdate, onMoveToSeries,
  onOpenDetail, onExportJSON, onExportCSV,
  editingId, setEditingId, expandedId, setExpandedId,
}) {
  if (allSeries.length === 0) {
    return <Empty title="The shelves are bare" body="Add a series or two, then head to Matchup to start ranking." />;
  }

  return (
    <>
      <div style={styles.toolbar}>
        <div style={styles.searchWrap}>
          <Search size={14} style={styles.searchIcon} />
          <input
            style={styles.searchInput}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search series, author, or book…"
          />
          {search && (
            <button style={styles.searchClear} onClick={() => setSearch('')}>
              <X size={12} />
            </button>
          )}
        </div>
        <div style={styles.exportRow}>
          <button style={styles.exportBtn} onClick={onExportCSV} title="Export rankings as CSV">
            <Download size={12} /> CSV
          </button>
          <button style={styles.exportBtn} onClick={onExportJSON} title="Export everything as JSON (full backup)">
            <Download size={12} /> JSON
          </button>
        </div>
      </div>

      {search && series.length === 0 && (
        <Empty title="No matches" body={`Nothing matches "${search}".`} />
      )}

      <ol style={styles.list}>
        {series.map((s, idx) => {
          // For ranks, find the position in the unfiltered sorted list
          const sortedFull = [...allSeries].sort((a, b) => b.rating - a.rating);
          const realRank = sortedFull.findIndex((x) => x.id === s.id) + 1;
          const isTop = realRank === 1 && allSeries.length > 1 && !search;
          const isEditing = editingId === s.id;
          const isExpanded = expandedId === s.id;
          return (
            <li key={s.id} style={{ ...styles.row, ...(isTop ? styles.rowTop : {}) }}>
              <div style={styles.rowMain}>
                <div style={styles.rank}>{realRank}</div>
                <button onClick={() => onOpenDetail(s.id)} style={styles.coverBtn}>
                  <Cover series={s} size="small" />
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {isEditing ? (
                    <EditRow
                      series={s}
                      allSeries={allSeries}
                      onSave={(fields) => { onUpdate(s.id, fields); setEditingId(null); }}
                      onMergeInto={(targetName, order) => {
                        onMoveToSeries(s.id, 0, targetName, order);
                        setEditingId(null);
                      }}
                      onCancel={() => setEditingId(null)}
                    />
                  ) : (
                    <button onClick={() => onOpenDetail(s.id)} style={styles.rowInfoBtn}>
                      <div style={styles.bookTitle}>{s.name}</div>
                      <div style={styles.bookMeta}>{s.author}</div>
                      <div style={styles.statsLine}>
                        <span style={styles.ratingPill}>{s.rating}</span>
                        <span style={styles.stat}>{s.wins}W · {s.matchups - s.wins}L</span>
                        <span style={styles.stat}>{s.books.length} {s.books.length === 1 ? 'book' : 'books'}</span>
                      </div>
                    </button>
                  )}
                </div>
                {!isEditing && (
                  <div style={styles.rowActions}>
                    <IconBtn label="Move up" onClick={() => onNudge(s.id, 25)}><ChevronUp size={16} /></IconBtn>
                    <IconBtn label="Move down" onClick={() => onNudge(s.id, -25)}><ChevronDown size={16} /></IconBtn>
                    <IconBtn label="Edit" onClick={() => setEditingId(s.id)}><Edit3 size={14} /></IconBtn>
                    <IconBtn label="Remove" onClick={() => onRemove(s.id)} danger><Trash2 size={14} /></IconBtn>
                  </div>
                )}
              </div>
              {s.books.length > 1 && !isEditing && (
                <button style={styles.expandBtn} onClick={() => setExpandedId(isExpanded ? null : s.id)}>
                  <ChevronRight size={12} style={{ transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 160ms' }} />
                  {isExpanded ? 'Hide books' : `Show ${s.books.length} books`}
                </button>
              )}
              {isExpanded && (
                <ul style={styles.bookList}>
                  {[...s.books].sort((a, b) => (a.order || 0) - (b.order || 0)).map((b, bi) => (
                    <li key={bi} style={styles.bookListItem}>
                      <span style={styles.bookListOrder}>{b.order ? `#${b.order}` : '—'}</span>
                      <span style={styles.bookListTitle}>{b.title}</span>
                      {b.stars > 0 && <span style={styles.bookListStars}>★ {b.stars}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

// --- Edit row (with series tagging + autocomplete) ---------------------------
function EditRow({ series, allSeries, onSave, onMergeInto, onCancel }) {
  const [name, setName] = useState(series.name);
  const [author, setAuthor] = useState(series.author);
  const isSingleBook = series.books.length === 1;
  const [moveToSeries, setMoveToSeries] = useState('');
  const [moveOrder, setMoveOrder] = useState(1);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const suggestions = useMemo(() => {
    const q = moveToSeries.trim().toLowerCase();
    if (!q) return [];
    return allSeries
      .filter((s) => s.id !== series.id && s.name.toLowerCase().includes(q))
      .sort((a, b) => {
        const aSame = a.author.toLowerCase() === author.toLowerCase() ? 0 : 1;
        const bSame = b.author.toLowerCase() === author.toLowerCase() ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 5);
  }, [moveToSeries, allSeries, series.id, author]);

  const handleMove = () => {
    const targetName = moveToSeries.trim();
    if (!targetName) return;
    onMergeInto(targetName, moveOrder);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input style={styles.inlineInput} value={name} onChange={(e) => setName(e.target.value)} placeholder="Series name" />
      <input style={styles.inlineInput} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author" />

      {isSingleBook && (
        <div style={styles.mergeBox}>
          <div style={styles.mergeLabel}>Move this book to another series</div>
          <div style={{ display: 'flex', gap: 6, position: 'relative' }}>
            <input
              style={{ ...styles.inlineInput, flex: 1 }}
              value={moveToSeries}
              onChange={(e) => { setMoveToSeries(e.target.value); setShowSuggestions(true); }}
              onFocus={() => setShowSuggestions(true)}
              placeholder="e.g. Mistborn"
            />
            <input
              style={{ ...styles.inlineInput, width: 50, textAlign: 'center' }}
              type="number"
              min="0"
              step="0.5"
              value={moveOrder}
              onChange={(e) => setMoveOrder(parseFloat(e.target.value) || 1)}
              title="Book # in series"
            />
            {showSuggestions && suggestions.length > 0 && (
              <div style={styles.suggestions}>
                {suggestions.map((s) => (
                  <button
                    key={s.id}
                    style={styles.suggestionItem}
                    onClick={() => { setMoveToSeries(s.name); setShowSuggestions(false); }}
                  >
                    <div style={{ fontWeight: 500 }}>{s.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{s.author} · {s.books.length} {s.books.length === 1 ? 'book' : 'books'}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div style={styles.mergeHint}>
            Type to merge into an existing series, or enter a new name to start one.
          </div>
          <button style={{ ...styles.btnPrimary, marginTop: 6 }} onClick={handleMove} disabled={!moveToSeries.trim()}>
            Move book →
          </button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
        <button style={styles.btnPrimary} onClick={() => onSave({ name, author })}>
          <Check size={14} /> Save
        </button>
        <button style={styles.btnGhost} onClick={onCancel}>
          <X size={14} /> Cancel
        </button>
      </div>
    </div>
  );
}

// --- Detail view -------------------------------------------------------------
function DetailView({ series, rank, matchups, onBack, onRemove, onRefreshCover }) {
  const losses = series.matchups - series.wins;
  const winPct = series.matchups ? Math.round((series.wins / series.matchups) * 100) : 0;

  const notableWin = useMemo(() => {
    const wins = matchups.filter((m) => m.winnerId === series.id);
    if (wins.length === 0) return null;
    return wins.reduce((best, m) => (!best || m.loserRatingBefore > best.loserRatingBefore ? m : best), null);
  }, [matchups, series.id]);

  const rated = series.books.filter((b) => b.stars > 0);
  const avgStars = rated.length ? (rated.reduce((sum, b) => sum + b.stars, 0) / rated.length).toFixed(1) : null;

  return (
    <div>
      <button onClick={onBack} style={styles.backBtn}>
        <ArrowLeft size={14} /> Back to rankings
      </button>

      <div style={styles.detailHeader}>
        <div style={{ position: 'relative' }}>
          <Cover series={series} size="xl" />
          <button
            onClick={onRefreshCover}
            style={styles.refreshCoverBtn}
            title="Try fetching the cover again"
          >
            <RefreshCw size={11} />
          </button>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={styles.detailRank}>#{rank}</div>
          <div style={styles.detailTitle}>{series.name}</div>
          <div style={styles.detailAuthor}>{series.author}</div>
          <div style={styles.detailStats}>
            <span style={styles.detailRatingPill}>{series.rating}</span>
            <span style={styles.stat}>{series.wins}W · {losses}L</span>
            {series.matchups > 0 && <span style={styles.stat}>{winPct}% win rate</span>}
            {avgStars && <span style={styles.stat}>★ {avgStars} avg</span>}
          </div>
        </div>
      </div>

      {series.books.length > 0 && (
        <section style={styles.detailSection}>
          <h3 style={styles.detailSectionTitle}>Books in this series</h3>
          <ul style={styles.detailBookList}>
            {[...series.books].sort((a, b) => (a.order || 0) - (b.order || 0)).map((b, i) => (
              <li key={i} style={styles.detailBookItem}>
                <span style={styles.detailBookOrder}>{b.order ? `#${b.order}` : '—'}</span>
                <span style={styles.detailBookTitle}>{b.title}</span>
                {b.stars > 0 && (
                  <span style={styles.detailBookStars}>
                    {Array.from({ length: b.stars }).map((_, i) => (
                      <Star key={i} size={11} fill="var(--gold)" stroke="var(--gold)" />
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section style={styles.detailSection}>
        <h3 style={styles.detailSectionTitle}>
          <History size={14} style={{ marginRight: 6, verticalAlign: '-2px' }} />
          Matchup history
        </h3>
        {matchups.length === 0 ? (
          <div style={styles.detailEmpty}>
            No matchups yet. Head to the Matchup tab to start pitting this against others.
          </div>
        ) : (
          <>
            {notableWin && notableWin.loserRatingBefore > series.rating - notableWin.winnerDelta && (
              <div style={styles.notableCallout}>
                <strong>Biggest upset:</strong> beat <em>{notableWin.loserName}</em> (rated {notableWin.loserRatingBefore} at the time).
              </div>
            )}
            <ul style={styles.matchupList}>
              {matchups.map((m) => {
                const won = m.winnerId === series.id;
                const opponent = won ? m.loserName : m.winnerName;
                const delta = won ? m.winnerDelta : m.loserDelta;
                return (
                  <li key={m.id} style={{ ...styles.matchupItem, ...(won ? styles.matchupWin : styles.matchupLoss) }}>
                    <div style={styles.matchupOutcome}>{won ? 'WON' : 'LOST'}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={styles.matchupOpponent}>vs {opponent}</div>
                      <div style={styles.matchupDate}>{new Date(m.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</div>
                    </div>
                    <div style={{ ...styles.matchupDelta, color: delta >= 0 ? 'var(--gold)' : 'var(--accent)' }}>
                      {delta >= 0 ? '+' : ''}{delta}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <div style={{ marginTop: 24, display: 'flex', gap: 8 }}>
        <button style={styles.btnGhost} onClick={onBack}>Back</button>
        <button style={{ ...styles.btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' }} onClick={() => {
          if (confirm(`Remove "${series.name}" from your rankings? This will also delete its matchup history.`)) onRemove();
        }}>
          <Trash2 size={14} /> Remove series
        </button>
      </div>
    </div>
  );
}

// --- Matchup -----------------------------------------------------------------
function MatchupView({ pair, onPick, onSkip, series }) {
  if (series.length < 2) return <Empty title="Need at least two series" body="Add a couple more, then come back here." />;
  if (!pair) return <Empty title="Loading the next matchup…" />;
  const [a, b] = pair;
  return (
    <div>
      <div style={styles.vsHeader}>Which do you love more?</div>
      <div style={styles.matchupGrid}>
        <SeriesCard series={a} onClick={() => onPick(a.id, b.id)} />
        <div style={styles.vsBadge}>vs</div>
        <SeriesCard series={b} onClick={() => onPick(b.id, a.id)} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
        <button style={styles.btnGhost} onClick={onSkip}>Skip — try a different pair</button>
      </div>
      <div style={styles.matchupHint}>Pick on instinct. Ratings update behind the scenes.</div>
    </div>
  );
}

function SeriesCard({ series, onClick }) {
  return (
    <button onClick={onClick} style={styles.seriesCard}>
      <Cover series={series} size="large" />
      <div style={styles.seriesCardBody}>
        <div style={styles.seriesCardTitle}>{series.name}</div>
        <div style={styles.seriesCardAuthor}>{series.author}</div>
        <div style={styles.seriesCardCount}>
          {series.books.length} {series.books.length === 1 ? 'book' : 'books'}
        </div>
      </div>
    </button>
  );
}

// --- Add ---------------------------------------------------------------------
function AddView({ onAdd, onDone }) {
  const [name, setName] = useState('');
  const [author, setAuthor] = useState('');
  const [books, setBooks] = useState([{ title: '', order: 1, stars: 0 }]);

  const addBookRow = () => setBooks([...books, { title: '', order: books.length + 1, stars: 0 }]);
  const updateBook = (i, fields) => setBooks(books.map((b, idx) => (idx === i ? { ...b, ...fields } : b)));
  const removeBook = (i) => setBooks(books.filter((_, idx) => idx !== i));

  const submit = () => {
    if (!name.trim() || !author.trim()) return;
    const cleanBooks = books.filter((b) => b.title.trim()).map((b) => ({ ...b, title: b.title.trim() }));
    if (cleanBooks.length === 0) cleanBooks.push({ title: name.trim(), order: 1, stars: 0 });
    onAdd({ name: name.trim(), author: author.trim(), books: cleanBooks });
    setName(''); setAuthor(''); setBooks([{ title: '', order: 1, stars: 0 }]);
  };

  return (
    <div style={styles.form}>
      <label style={styles.label}>Series name<input style={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="The Broken Earth" /></label>
      <label style={styles.label}>Author<input style={styles.input} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="N. K. Jemisin" /></label>
      <div style={{ marginTop: 4 }}>
        <div style={{ ...styles.label, marginBottom: 8 }}>Books in series</div>
        {books.map((b, i) => (
          <div key={i} style={styles.bookInputRow}>
            <input style={{ ...styles.input, width: 50, padding: '8px 6px', textAlign: 'center' }} type="number" min="0" step="0.5"
              value={b.order} onChange={(e) => updateBook(i, { order: parseFloat(e.target.value) || 1 })} />
            <input style={{ ...styles.input, flex: 1 }} value={b.title}
              onChange={(e) => updateBook(i, { title: e.target.value })}
              placeholder={i === 0 ? 'The Fifth Season' : 'Book title'} />
            <MiniStars value={b.stars} onChange={(v) => updateBook(i, { stars: v })} />
            {books.length > 1 && (
              <button style={styles.removeRowBtn} onClick={() => removeBook(i)}><X size={14} /></button>
            )}
          </div>
        ))}
        <button style={styles.btnGhost} onClick={addBookRow}><Plus size={14} /> Add another book</button>
        <div style={styles.hint}>Leave book rows blank for a standalone — the series will be just one book.</div>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button style={styles.btnPrimary} onClick={submit}><Plus size={15} /> Add to shelves</button>
        <button style={styles.btnGhost} onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

function MiniStars({ value, onChange }) {
  return (
    <div style={{ display: 'flex', gap: 1 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} onClick={() => onChange(n === value ? 0 : n)}
          style={{ ...styles.miniStarBtn, color: n <= value ? 'var(--gold)' : 'var(--rule)' }}
          aria-label={`${n} stars`}>★</button>
      ))}
    </div>
  );
}

// --- Import ------------------------------------------------------------------
function ImportView({ onImportGoodreads, onImportJSON, existingCount, onDone }) {
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [jsonPreview, setJsonPreview] = useState(null);
  const [jsonMode, setJsonMode] = useState('merge'); // 'merge' or 'replace'

  const handleGoodreads = async (file) => {
    setError(''); setJsonPreview(null);
    try {
      const text = await file.text();
      const grouped = parseAndGroupGoodreadsCSV(text);
      if (grouped.length === 0) {
        setError("Couldn't find any 'read' books in that file. Make sure it's the Goodreads library export.");
        return;
      }
      setPreview(grouped);
    } catch (e) {
      setError('Could not read that file: ' + e.message);
    }
  };

  const handleJSON = async (file) => {
    setError(''); setPreview(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.series)) {
        setError("That JSON doesn't look like a Stacks export (needs a 'series' array).");
        return;
      }
      setJsonPreview(parsed);
    } catch (e) {
      setError('Could not parse JSON: ' + e.message);
    }
  };

  const confirmGoodreads = () => { onImportGoodreads(preview); setPreview(null); onDone(); };
  const confirmJSON = () => {
    onImportJSON(jsonPreview, jsonMode);
    setJsonPreview(null);
    onDone();
  };

  return (
    <div style={styles.importBox}>
      <h3 style={styles.h3}>Import from Goodreads</h3>
      <p style={styles.p}>
        Goodreads shut down their API in 2020, so direct account linking isn't possible.
        Export your library as a CSV and drop it here instead.
      </p>
      <ol style={styles.howto}>
        <li>Go to <code style={styles.code}>goodreads.com/review/import</code> while signed in.</li>
        <li>Click <em>Export Library</em> and wait for the file.</li>
        <li>Drop the CSV below.</li>
      </ol>

      <label style={styles.dropzone}>
        <input type="file" accept=".csv" style={{ display: 'none' }}
          onChange={(e) => e.target.files[0] && handleGoodreads(e.target.files[0])} />
        <Upload size={20} />
        <span>Click to choose a Goodreads CSV file</span>
      </label>

      {error && <div style={styles.error}>{error}</div>}

      {preview && (
        <div style={{ marginTop: 16 }}>
          <div style={styles.previewHeader}>
            Found {preview.length} {preview.length === 1 ? 'series' : 'series'} from your <strong>read</strong> shelf.
            Books like <em>"Disquiet Gods (The Sun Eater, #6)"</em> get grouped automatically.
            Standalones like <em>"Mistborn: Secret History"</em> can be moved into existing series later via Edit.
          </div>
          <div style={styles.previewList}>
            {preview.slice(0, 15).map((s, i) => (
              <div key={i} style={styles.previewSeries}>
                <div style={styles.previewSeriesName}>
                  {s.name} <span style={{ color: 'var(--muted)', fontWeight: 400 }}>— {s.author}</span>
                </div>
                <div style={styles.previewBooks}>
                  {s.books.length} {s.books.length === 1 ? 'book' : 'books'}
                  {avgStars(s.books) > 0 && ` · avg ★ ${avgStars(s.books).toFixed(1)}`}
                </div>
              </div>
            ))}
            {preview.length > 15 && (
              <div style={{ color: 'var(--muted)', fontStyle: 'italic', fontSize: 12 }}>
                …and {preview.length - 15} more
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button style={styles.btnPrimary} onClick={confirmGoodreads}>
              <Check size={15} /> Import all {preview.length}
            </button>
            <button style={styles.btnGhost} onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div style={styles.noteBox}>
        <strong>How import works:</strong> only books on your <code style={styles.code}>read</code> shelf are imported.
        Titles ending with <code style={styles.code}>(Series Name, #N)</code> are grouped under that series.
        Anything else becomes a standalone — you can tag it into an existing series afterward via the Edit button.
      </div>

      <div style={styles.divider}>
        <span style={styles.dividerText}>or restore from backup</span>
      </div>

      <h3 style={styles.h3}>Import a Stacks JSON backup</h3>
      <p style={styles.p}>
        Restore from a previous JSON export. Choose whether to merge with what's already here, or replace everything.
      </p>

      <label style={styles.dropzone}>
        <input type="file" accept=".json" style={{ display: 'none' }}
          onChange={(e) => e.target.files[0] && handleJSON(e.target.files[0])} />
        <Upload size={20} />
        <span>Click to choose a Stacks JSON file</span>
      </label>

      {jsonPreview && (
        <div style={{ marginTop: 16 }}>
          <div style={styles.previewHeader}>
            Found <strong>{jsonPreview.series.length}</strong> series and{' '}
            <strong>{(jsonPreview.matchups || []).length}</strong> matchups in this backup
            {jsonPreview.exportedAt && (
              <span style={{ color: 'var(--muted)' }}> · exported {new Date(jsonPreview.exportedAt).toLocaleDateString()}</span>
            )}
            .
          </div>

          <div style={styles.modeRow}>
            <label style={styles.modeOption}>
              <input
                type="radio"
                checked={jsonMode === 'merge'}
                onChange={() => setJsonMode('merge')}
              />
              <div>
                <div style={styles.modeTitle}>Merge</div>
                <div style={styles.modeDesc}>
                  Add new series to your current {existingCount}. Skip any duplicates (same name + author).
                </div>
              </div>
            </label>
            <label style={styles.modeOption}>
              <input
                type="radio"
                checked={jsonMode === 'replace'}
                onChange={() => setJsonMode('replace')}
              />
              <div>
                <div style={styles.modeTitle}>Replace</div>
                <div style={styles.modeDesc}>
                  Wipe current {existingCount} series and all matchups. Use the backup as the new state.
                </div>
              </div>
            </label>
          </div>

          {jsonMode === 'replace' && existingCount > 0 && (
            <div style={styles.warningBox}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>This will erase your current {existingCount} series and all matchup history. Consider exporting first.</span>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button style={styles.btnPrimary} onClick={confirmJSON}>
              <Check size={15} /> {jsonMode === 'replace' ? 'Replace everything' : 'Merge in backup'}
            </button>
            <button style={styles.btnGhost} onClick={() => setJsonPreview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function avgStars(books) {
  const rated = books.filter((b) => b.stars > 0);
  if (rated.length === 0) return 0;
  return rated.reduce((sum, b) => sum + b.stars, 0) / rated.length;
}

// --- CSV parsing + grouping --------------------------------------------------
const SERIES_RE = /^(.+?)\s*\(([^()]+?),\s*#?(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)\)\s*$/;

function parseAndGroupGoodreadsCSV(text) {
  const lines = splitCSVLines(text);
  if (lines.length < 2) return [];
  const headers = parseCSVRow(lines[0]).map((h) => h.trim());
  const idx = (name) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());

  const iTitle = idx('Title');
  const iAuthor = idx('Author');
  const iMyRating = idx('My Rating');
  const iShelf = idx('Exclusive Shelf');
  const iIsbn13 = idx('ISBN13');
  const iIsbn = idx('ISBN');

  const groups = new Map();

  // Strip Goodreads' goofy ="0316217697" wrapping on ISBN cells
  const cleanIsbn = (s) => (s || '').replace(/^="?|"?$/g, '').replace(/[^0-9X]/gi, '').trim();

  for (let i = 1; i < lines.length; i++) {
    const row = parseCSVRow(lines[i]);
    if (row.length < 2) continue;
    const shelf = iShelf >= 0 ? (row[iShelf] || '').trim() : '';
    if (shelf !== 'read') continue;

    const rawTitle = (row[iTitle] || '').trim();
    const author = (row[iAuthor] || '').trim();
    if (!rawTitle || !author) continue;
    const stars = iMyRating >= 0 ? parseInt(row[iMyRating], 10) || 0 : 0;
    const isbn = iIsbn13 >= 0 ? cleanIsbn(row[iIsbn13]) : '';
    const isbn10 = iIsbn >= 0 ? cleanIsbn(row[iIsbn]) : '';
    const bestIsbn = isbn || isbn10 || null;

    const m = rawTitle.match(SERIES_RE);
    let seriesName, bookTitle, order;
    if (m) {
      bookTitle = m[1].trim();
      seriesName = m[2].trim();
      order = parseFloat(String(m[3]).split('-')[0]) || 1;
    } else {
      bookTitle = rawTitle;
      seriesName = rawTitle;
      order = 1;
    }

    const key = `${author.toLowerCase()}::${seriesName.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { name: seriesName, author, books: [] });

    const existingBooks = groups.get(key).books;
    const dupeIdx = existingBooks.findIndex((b) => b.order === order && b.title === bookTitle);
    if (dupeIdx >= 0) {
      if (stars > existingBooks[dupeIdx].stars) existingBooks[dupeIdx].stars = stars;
      if (bestIsbn && !existingBooks[dupeIdx].isbn) existingBooks[dupeIdx].isbn = bestIsbn;
    } else {
      existingBooks.push({ title: bookTitle, order, stars, isbn: bestIsbn });
    }
  }

  const result = Array.from(groups.values()).map((s) => ({
    ...s,
    books: s.books.sort((a, b) => a.order - b.order),
  }));
  result.sort((a, b) => avgStars(b.books) - avgStars(a.books));
  return result;
}

function splitCSVLines(text) {
  const lines = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQuotes = !inQuotes;
    if ((c === '\n' || c === '\r') && !inQuotes) {
      if (cur) lines.push(cur);
      cur = '';
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else cur += c;
  }
  if (cur) lines.push(cur);
  return lines;
}

function parseCSVRow(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (c === ',' && !inQuotes) {
      out.push(cur); cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.replace(/^="?|"?$/g, '').trim());
}

function csvEscape(s) {
  if (s == null) return '';
  const str = String(s);
  if (/[",\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
  return str;
}

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Tiny components ---------------------------------------------------------
function NavTab({ active, onClick, icon, children }) {
  return (
    <button onClick={onClick} style={{ ...styles.navTab, ...(active ? styles.navTabActive : {}) }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{icon}{children}</span>
    </button>
  );
}

function IconBtn({ children, onClick, label, danger }) {
  return (
    <button aria-label={label} title={label} onClick={onClick}
      style={{ ...styles.iconBtn, ...(danger ? styles.iconBtnDanger : {}) }}>{children}</button>
  );
}

function Empty({ title, body }) {
  return (
    <div style={styles.empty}>
      <div style={styles.emptyTitle}>{title}</div>
      {body && <div style={styles.emptyBody}>{body}</div>}
    </div>
  );
}

function pickPair(series) {
  if (series.length < 2) return null;
  if (Math.random() < 0.6) {
    const a = series[Math.floor(Math.random() * series.length)];
    const others = series.filter((s) => s.id !== a.id);
    others.sort((x, y) => Math.abs(x.rating - a.rating) - Math.abs(y.rating - a.rating));
    const candidates = others.slice(0, Math.min(5, others.length));
    const b = candidates[Math.floor(Math.random() * candidates.length)];
    return [a, b];
  }
  const idx1 = Math.floor(Math.random() * series.length);
  let idx2 = Math.floor(Math.random() * series.length);
  while (idx2 === idx1) idx2 = Math.floor(Math.random() * series.length);
  return [series[idx1], series[idx2]];
}

function seedSeries() {
  const seed = [
    {
      name: 'The Broken Earth', author: 'N. K. Jemisin', stars: 5,
      books: [
        { title: 'The Fifth Season', order: 1, stars: 5, isbn: '9780316229296' },
        { title: 'The Obelisk Gate', order: 2, stars: 5, isbn: '9780316229265' },
        { title: 'The Stone Sky', order: 3, stars: 5, isbn: '9780316229241' },
      ],
    },
    {
      name: 'Mistborn', author: 'Brandon Sanderson', stars: 5,
      books: [
        { title: 'Mistborn: The Final Empire', order: 1, stars: 5, isbn: '9780765350381' },
        { title: 'The Well of Ascension', order: 2, stars: 5, isbn: '9780765316882' },
        { title: 'The Hero of Ages', order: 3, stars: 5, isbn: '9780765356147' },
      ],
    },
    {
      name: 'Mistborn: Secret History', author: 'Brandon Sanderson', stars: 5,
      books: [{ title: 'Mistborn: Secret History', order: 1, stars: 5, isbn: '9781250191205' }],
    },
    {
      name: 'The Kingkiller Chronicle', author: 'Patrick Rothfuss', stars: 4,
      books: [
        { title: 'The Name of the Wind', order: 1, stars: 5, isbn: '9780756404741' },
        { title: "The Wise Man's Fear", order: 2, stars: 4, isbn: '9780756407919' },
      ],
    },
    { name: 'Project Hail Mary', author: 'Andy Weir', stars: 5,
      books: [{ title: 'Project Hail Mary', order: 1, stars: 5, isbn: '9780593135204' }] },
    {
      name: 'The Sun Eater', author: 'Christopher Ruocchio', stars: 5,
      books: [
        { title: 'Empire of Silence', order: 1, stars: 5, isbn: '9780756413002' },
        { title: 'Howling Dark', order: 2, stars: 5, isbn: '9780756413040' },
        { title: 'Demon in White', order: 3, stars: 5, isbn: '9780756413095' },
      ],
    },
    { name: 'Piranesi', author: 'Susanna Clarke', stars: 5,
      books: [{ title: 'Piranesi', order: 1, stars: 5, isbn: '9781635575637' }] },
  ];
  return seed.map((s) => ({
    id: crypto.randomUUID(),
    name: s.name, author: s.author, books: s.books,
    rating: starsToRating(s.stars),
    matchups: 0, wins: 0,
    coverUrl: null, coverTried: false,
  }));
}

// --- Styles ------------------------------------------------------------------
const globalCSS = `
  @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Inter:wght@400;500;600&display=swap');
  :root {
    --paper: #f4ede0;
    --paper-2: #ebe1cf;
    --ink: #2a2118;
    --ink-soft: #4a3d2c;
    --muted: #8a7a63;
    --accent: #8b2e1f;
    --accent-soft: #c9a26b;
    --gold: #b78c3a;
    --rule: #d4c4a6;
    --shadow: 0 1px 0 rgba(42,33,24,0.06), 0 8px 24px -12px rgba(42,33,24,0.18);
  }
  * { box-sizing: border-box; }
  button { font-family: inherit; cursor: pointer; }
  input { font-family: inherit; }
  button:disabled { opacity: 0.4; cursor: not-allowed; }
  @keyframes toastIn {
    from { transform: translate(-50%, 20px); opacity: 0; }
    to { transform: translate(-50%, 0); opacity: 1; }
  }
`;

const styles = {
  app: {
    fontFamily: "'Inter', system-ui, sans-serif",
    color: 'var(--ink)',
    background: 'var(--paper)',
    backgroundImage: 'radial-gradient(circle at 10% 0%, rgba(183,140,58,0.07), transparent 40%), radial-gradient(circle at 90% 100%, rgba(139,46,31,0.05), transparent 40%)',
    maxWidth: 480, margin: '0 auto', minHeight: '100vh', paddingBottom: 60,
    position: 'relative',
  },
  header: { padding: '32px 24px 20px', borderBottom: '1px solid var(--rule)' },
  headerTop: { display: 'flex', alignItems: 'center', gap: 14, marginBottom: 14 },
  brandMark: {
    width: 38, height: 38, borderRadius: '50%',
    background: 'var(--ink)', color: 'var(--paper)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    boxShadow: 'var(--shadow)',
  },
  eyebrow: { fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.18em', color: 'var(--muted)', fontWeight: 500 },
  title: { fontFamily: "'Fraunces', serif", fontSize: 34, fontWeight: 600, margin: 0, letterSpacing: '-0.02em', fontStyle: 'italic' },
  subtitle: { fontSize: 13, color: 'var(--ink-soft)', margin: 0, lineHeight: 1.55, maxWidth: 380 },
  nav: {
    display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 0,
    padding: '14px 16px 0', borderBottom: '1px solid var(--rule)',
  },
  navTab: {
    background: 'transparent', border: 0, padding: '12px 6px',
    fontSize: 12, fontWeight: 500, color: 'var(--muted)',
    borderBottom: '2px solid transparent', transition: 'all 160ms',
  },
  navTabActive: { color: 'var(--ink)', borderBottomColor: 'var(--accent)' },
  main: { padding: '20px 18px 40px' },

  toolbar: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 },
  searchWrap: { position: 'relative' },
  searchIcon: { position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' },
  searchInput: {
    width: '100%',
    background: 'var(--paper-2)', border: '1px solid var(--rule)',
    padding: '9px 32px 9px 32px', borderRadius: 999, fontSize: 13,
    color: 'var(--ink)', outline: 'none',
  },
  searchClear: {
    position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
    background: 'transparent', border: 'none', color: 'var(--muted)',
    width: 22, height: 22, borderRadius: '50%',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  exportRow: { display: 'flex', gap: 6, justifyContent: 'flex-end' },
  exportBtn: {
    background: 'transparent', color: 'var(--ink-soft)',
    border: '1px solid var(--rule)', padding: '4px 10px', borderRadius: 999,
    fontSize: 11, fontWeight: 500,
    display: 'inline-flex', alignItems: 'center', gap: 4,
    textTransform: 'uppercase', letterSpacing: '0.06em',
  },

  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 },
  row: {
    padding: '12px',
    background: 'var(--paper-2)', borderRadius: 10,
    border: '1px solid var(--rule)', boxShadow: 'var(--shadow)',
  },
  rowTop: {
    background: 'linear-gradient(180deg, #f8f0dc 0%, var(--paper-2) 100%)',
    borderColor: 'var(--gold)',
  },
  rowMain: { display: 'flex', gap: 12, alignItems: 'flex-start' },
  rank: {
    fontFamily: "'Fraunces', serif", fontSize: 24, fontWeight: 600,
    color: 'var(--accent)', fontStyle: 'italic',
    width: 28, textAlign: 'center', lineHeight: 1, paddingTop: 4, flexShrink: 0,
  },
  coverBtn: { background: 'none', border: 'none', padding: 0, cursor: 'pointer' },
  rowInfoBtn: {
    background: 'none', border: 'none', padding: 0, textAlign: 'left',
    width: '100%', cursor: 'pointer', color: 'inherit',
  },
  coverWrap: {
    flexShrink: 0, borderRadius: 3, overflow: 'hidden',
    boxShadow: '0 2px 6px rgba(42,33,24,0.25), inset -1px 0 2px rgba(0,0,0,0.15)',
    background: 'var(--ink)',
  },
  coverImg: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  coverFallback: {
    flexShrink: 0, borderRadius: 3,
    background: 'linear-gradient(135deg, #3a2e22 0%, #2a2118 100%)',
    boxShadow: '0 2px 6px rgba(42,33,24,0.25), inset -1px 0 2px rgba(0,0,0,0.2)',
    color: 'var(--accent-soft)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: 6, textAlign: 'center', overflow: 'hidden',
  },
  coverFallbackText: {
    fontFamily: "'Fraunces', serif", fontWeight: 600, fontStyle: 'italic',
    lineHeight: 1.15, letterSpacing: '0.02em',
  },
  bookTitle: { fontFamily: "'Fraunces', serif", fontSize: 17, fontWeight: 600, lineHeight: 1.25, color: 'var(--ink)' },
  bookMeta: { fontSize: 12.5, color: 'var(--ink-soft)', marginTop: 2 },
  statsLine: { display: 'flex', gap: 10, marginTop: 8, alignItems: 'center', fontSize: 11, flexWrap: 'wrap' },
  ratingPill: {
    fontFamily: "'Fraunces', serif", fontWeight: 600, fontSize: 13,
    background: 'var(--ink)', color: 'var(--paper)',
    padding: '2px 8px', borderRadius: 999,
  },
  stat: { color: 'var(--muted)' },
  rowActions: { display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 },
  iconBtn: {
    background: 'transparent', border: '1px solid transparent',
    color: 'var(--ink-soft)', width: 26, height: 26, borderRadius: 6,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: 0, transition: 'all 140ms',
  },
  iconBtnDanger: { color: 'var(--accent)' },
  expandBtn: {
    background: 'transparent', border: 'none', color: 'var(--muted)',
    fontSize: 11.5, padding: '8px 0 2px', marginLeft: 40,
    display: 'inline-flex', alignItems: 'center', gap: 4,
    textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 500,
  },
  bookList: {
    margin: '6px 0 0 40px', padding: '8px 0 4px',
    borderTop: '1px dashed var(--rule)', listStyle: 'none',
    display: 'flex', flexDirection: 'column', gap: 4,
  },
  bookListItem: { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5 },
  bookListOrder: { fontFamily: "'Fraunces', serif", fontStyle: 'italic', color: 'var(--muted)', width: 30, flexShrink: 0 },
  bookListTitle: { flex: 1, color: 'var(--ink-soft)' },
  bookListStars: { fontSize: 11, color: 'var(--gold)' },

  mergeBox: {
    padding: 10, background: 'var(--paper)',
    border: '1px dashed var(--rule)', borderRadius: 6, marginTop: 4,
  },
  mergeLabel: {
    fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.12em',
    color: 'var(--muted)', fontWeight: 500, marginBottom: 6,
  },
  mergeHint: { fontSize: 11, color: 'var(--muted)', marginTop: 6, fontStyle: 'italic' },
  suggestions: {
    position: 'absolute', top: '100%', left: 0, right: 56,
    background: 'var(--paper)', border: '1px solid var(--rule)',
    borderRadius: 6, boxShadow: 'var(--shadow)',
    zIndex: 10, marginTop: 2, overflow: 'hidden',
  },
  suggestionItem: {
    display: 'block', width: '100%', textAlign: 'left',
    padding: '8px 10px', background: 'transparent', border: 'none',
    borderBottom: '1px solid var(--rule)', fontSize: 12.5, color: 'var(--ink)',
  },

  backBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--ink-soft)', fontSize: 12, fontWeight: 500,
    padding: '12px 0', marginBottom: 12,
    display: 'inline-flex', alignItems: 'center', gap: 6,
    textTransform: 'uppercase', letterSpacing: '0.08em',
  },
  detailHeader: {
    display: 'flex', gap: 18, alignItems: 'flex-start',
    paddingBottom: 20, borderBottom: '1px solid var(--rule)', marginBottom: 20,
  },
  refreshCoverBtn: {
    position: 'absolute', bottom: -6, right: -6,
    width: 24, height: 24, borderRadius: '50%',
    background: 'var(--paper)', border: '1px solid var(--rule)',
    color: 'var(--ink-soft)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: 0, boxShadow: 'var(--shadow)',
  },
  detailRank: {
    fontFamily: "'Fraunces', serif", fontStyle: 'italic',
    fontSize: 14, color: 'var(--accent)', fontWeight: 600,
    letterSpacing: '0.04em',
  },
  detailTitle: {
    fontFamily: "'Fraunces', serif", fontSize: 24, fontWeight: 600,
    lineHeight: 1.15, marginTop: 2,
  },
  detailAuthor: { fontSize: 13.5, color: 'var(--ink-soft)', marginTop: 4 },
  detailStats: {
    marginTop: 12, display: 'flex', gap: 10, alignItems: 'center',
    flexWrap: 'wrap', fontSize: 11.5,
  },
  detailRatingPill: {
    fontFamily: "'Fraunces', serif", fontWeight: 600, fontSize: 14,
    background: 'var(--ink)', color: 'var(--paper)',
    padding: '3px 10px', borderRadius: 999,
  },
  detailSection: { marginBottom: 28 },
  detailSectionTitle: {
    fontFamily: "'Fraunces', serif", fontSize: 14, fontWeight: 600,
    margin: '0 0 10px', fontStyle: 'italic', color: 'var(--ink)',
    textTransform: 'none',
  },
  detailBookList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  detailBookItem: {
    display: 'flex', alignItems: 'center', gap: 10,
    padding: '8px 10px', background: 'var(--paper-2)',
    borderRadius: 6, fontSize: 13,
  },
  detailBookOrder: {
    fontFamily: "'Fraunces', serif", fontStyle: 'italic',
    color: 'var(--muted)', width: 32, flexShrink: 0,
  },
  detailBookTitle: { flex: 1, color: 'var(--ink)', minWidth: 0 },
  detailBookStars: { display: 'inline-flex', gap: 1 },
  detailEmpty: {
    fontSize: 13, fontStyle: 'italic', color: 'var(--muted)',
    padding: '14px', background: 'var(--paper-2)', borderRadius: 6, textAlign: 'center',
  },
  notableCallout: {
    fontSize: 12.5, padding: '10px 12px',
    background: 'linear-gradient(180deg, #f8f0dc 0%, var(--paper-2) 100%)',
    border: '1px solid var(--gold)',
    borderRadius: 6, marginBottom: 12,
    color: 'var(--ink-soft)', lineHeight: 1.5,
  },
  matchupList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 },
  matchupItem: {
    display: 'flex', alignItems: 'center', gap: 12,
    padding: '10px 12px', borderRadius: 6, fontSize: 13,
    background: 'var(--paper-2)',
    borderLeft: '3px solid transparent',
  },
  matchupWin: { borderLeftColor: 'var(--gold)' },
  matchupLoss: { borderLeftColor: 'var(--accent)' },
  matchupOutcome: {
    fontSize: 10, fontWeight: 600, letterSpacing: '0.1em',
    width: 40, flexShrink: 0, color: 'var(--muted)',
  },
  matchupOpponent: { fontWeight: 500, color: 'var(--ink)' },
  matchupDate: { fontSize: 11, color: 'var(--muted)', marginTop: 2 },
  matchupDelta: {
    fontFamily: "'Fraunces', serif", fontWeight: 600, fontSize: 14,
    fontVariantNumeric: 'tabular-nums', flexShrink: 0,
  },

  vsHeader: {
    fontFamily: "'Fraunces', serif", fontStyle: 'italic',
    fontSize: 20, textAlign: 'center', margin: '8px 0 24px', color: 'var(--ink)',
  },
  matchupGrid: { display: 'grid', gridTemplateColumns: '1fr', gap: 18, position: 'relative' },
  seriesCard: {
    background: 'var(--paper-2)', border: '1px solid var(--rule)',
    borderRadius: 8, padding: 16, textAlign: 'left',
    boxShadow: 'var(--shadow)', display: 'flex', gap: 16, alignItems: 'center',
    transition: 'transform 140ms, box-shadow 140ms', color: 'inherit',
  },
  seriesCardBody: { flex: 1, minWidth: 0 },
  seriesCardTitle: { fontFamily: "'Fraunces', serif", fontSize: 18, fontWeight: 600, lineHeight: 1.2, marginBottom: 4 },
  seriesCardAuthor: { fontSize: 13, color: 'var(--ink-soft)' },
  seriesCardCount: { marginTop: 8, fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.08em' },
  vsBadge: {
    position: 'absolute', top: '50%', left: '50%',
    transform: 'translate(-50%, -50%)',
    background: 'var(--paper)', border: '1px solid var(--rule)',
    width: 38, height: 38, borderRadius: '50%',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontFamily: "'Fraunces', serif", fontStyle: 'italic',
    fontWeight: 600, fontSize: 14, color: 'var(--accent)',
    zIndex: 2, boxShadow: 'var(--shadow)',
  },
  matchupHint: {
    marginTop: 24, fontSize: 11.5, color: 'var(--muted)',
    textAlign: 'center', lineHeight: 1.6, fontStyle: 'italic',
    maxWidth: 320, margin: '24px auto 0',
  },

  form: { display: 'flex', flexDirection: 'column', gap: 14 },
  label: {
    display: 'flex', flexDirection: 'column', gap: 4,
    fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.1em',
    color: 'var(--muted)', fontWeight: 500,
  },
  input: {
    background: 'var(--paper-2)', border: '1px solid var(--rule)',
    padding: '10px 12px', borderRadius: 6, fontSize: 14,
    color: 'var(--ink)', outline: 'none', fontFamily: 'inherit',
  },
  inlineInput: {
    background: 'var(--paper)', border: '1px solid var(--rule)',
    padding: '6px 8px', borderRadius: 4, fontSize: 13,
    color: 'var(--ink)', width: '100%',
  },
  bookInputRow: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 },
  miniStarBtn: { background: 'transparent', border: 'none', fontSize: 16, padding: 0, width: 18, height: 22 },
  removeRowBtn: {
    background: 'transparent', border: 'none', color: 'var(--muted)',
    width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
  },
  hint: { fontSize: 11.5, color: 'var(--muted)', marginTop: 6, fontStyle: 'italic', lineHeight: 1.5 },
  btnPrimary: {
    background: 'var(--ink)', color: 'var(--paper)', border: 0,
    padding: '10px 16px', borderRadius: 6, fontSize: 13, fontWeight: 500,
    display: 'inline-flex', alignItems: 'center', gap: 6,
  },
  btnGhost: {
    background: 'transparent', color: 'var(--ink-soft)',
    border: '1px solid var(--rule)', padding: '10px 16px', borderRadius: 6,
    fontSize: 13, fontWeight: 500,
    display: 'inline-flex', alignItems: 'center', gap: 6,
  },

  importBox: { display: 'flex', flexDirection: 'column' },
  h3: { fontFamily: "'Fraunces', serif", fontSize: 22, fontWeight: 600, margin: '0 0 10px', fontStyle: 'italic' },
  p: { fontSize: 13.5, lineHeight: 1.6, color: 'var(--ink-soft)', margin: '0 0 14px' },
  howto: { margin: '0 0 18px', paddingLeft: 18, fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.7 },
  code: { background: 'var(--paper-2)', padding: '1px 6px', borderRadius: 3, fontSize: 12, fontFamily: 'ui-monospace, monospace' },
  dropzone: {
    border: '1.5px dashed var(--rule)', borderRadius: 8, padding: '24px',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
    cursor: 'pointer', color: 'var(--muted)',
    background: 'var(--paper-2)', fontSize: 13,
  },
  error: { marginTop: 10, padding: 10, background: '#fbe9e6', borderRadius: 6, color: 'var(--accent)', fontSize: 12.5 },
  previewHeader: { fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 8, lineHeight: 1.5 },
  previewList: {
    background: 'var(--paper-2)', borderRadius: 6, padding: 10,
    display: 'flex', flexDirection: 'column', gap: 8,
    maxHeight: 280, overflowY: 'auto',
  },
  previewSeries: { fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 2 },
  previewSeriesName: { fontWeight: 500, fontFamily: "'Fraunces', serif", fontSize: 14 },
  previewBooks: { color: 'var(--muted)', fontSize: 11.5 },
  noteBox: {
    marginTop: 20, fontSize: 12, lineHeight: 1.6,
    color: 'var(--ink-soft)', background: 'var(--paper-2)',
    padding: 12, borderRadius: 6, border: '1px solid var(--rule)',
  },

  divider: {
    position: 'relative',
    margin: '32px 0 20px',
    textAlign: 'center',
    borderTop: '1px solid var(--rule)',
  },
  dividerText: {
    position: 'absolute', top: -8, left: '50%', transform: 'translateX(-50%)',
    background: 'var(--paper)', padding: '0 12px',
    fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.18em',
    color: 'var(--muted)', fontWeight: 500,
  },
  modeRow: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 },
  modeOption: {
    display: 'flex', gap: 10, alignItems: 'flex-start',
    padding: 12, background: 'var(--paper-2)',
    borderRadius: 6, cursor: 'pointer',
    border: '1px solid var(--rule)',
  },
  modeTitle: { fontSize: 13, fontWeight: 600, color: 'var(--ink)' },
  modeDesc: { fontSize: 11.5, color: 'var(--muted)', marginTop: 3, lineHeight: 1.5 },
  warningBox: {
    marginTop: 10, padding: '10px 12px',
    background: '#fbe9e6', borderRadius: 6,
    color: 'var(--accent)', fontSize: 12,
    display: 'flex', gap: 8, alignItems: 'flex-start', lineHeight: 1.5,
  },

  empty: { padding: '40px 20px', textAlign: 'center' },
  emptyTitle: { fontFamily: "'Fraunces', serif", fontSize: 20, fontStyle: 'italic', color: 'var(--ink-soft)', marginBottom: 6 },
  emptyBody: { fontSize: 13, color: 'var(--muted)' },

  footer: {
    textAlign: 'center', fontSize: 11, color: 'var(--muted)',
    padding: '24px 20px', fontStyle: 'italic',
    fontFamily: "'Fraunces', serif",
    borderTop: '1px solid var(--rule)', marginTop: 20,
  },

  toast: {
    position: 'fixed', bottom: 24, left: '50%',
    transform: 'translateX(-50%)',
    background: 'var(--ink)', color: 'var(--paper)',
    padding: '10px 18px', borderRadius: 999,
    fontSize: 12.5, fontWeight: 500,
    boxShadow: 'var(--shadow)',
    animation: 'toastIn 200ms ease-out',
    zIndex: 100,
  },
};
