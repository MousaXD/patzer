import { describe, it, expect } from 'vitest';
import { fetchRecentGames, parseNdjson, toImportRow, streamAllGames, type FetchLike, type LichessGame } from '../src/chess/lichess.js';
import {boundedPublicBody} from '../src/chess/importPermit.js';

// Shape as returned by GET /api/games/user/{username}?pgnInJson=true (NDJSON).
function game(over: Partial<LichessGame> = {}): LichessGame {
  return {
    id: 'kAdOQKeh',
    rated: true,
    variant: 'standard',
    speed: 'blitz',
    createdAt: 1775677143033,
    lastMoveAt: 1775677513708,
    status: 'resign',
    players: {
      white: { user: { name: 'respects_55', id: 'respects_55' }, rating: 2644 },
      black: { user: { name: 'DrNykterstein', id: 'drnykterstein' }, rating: 3145 },
    },
    winner: 'black',
    clock: { initial: 180, increment: 0 },
    pgn: '[Event "Rated blitz game"]\n[Site "https://lichess.org/kAdOQKeh"]\n\n1. e4 Nf6 2. e5 Nd5 0-1\n\n\n',
    ...over,
  };
}

describe('bounded provider streams',()=>{
  it('releases a durable claimant rather than queuing behind an active legacy export',async()=>{
    const payload=JSON.stringify(game())+'\n';
    const legacy=streamAllGames('fixture',async()=>new Response(payload));
    expect((await legacy.next()).done).toBe(false);
    const permit={signal:new AbortController().signal,assert(){}};
    let calls=0;
    const fetcher=async()=>{calls++;return new Response(payload);};
    try {
      await expect(streamAllGames('fixture',fetcher,undefined,permit,{maxMs:500}).next()).rejects.toThrow('lichess_local_busy');
      expect(calls).toBe(0);
    } finally {await legacy.return(undefined);}
    const resumed=streamAllGames('fixture',fetcher,undefined,permit,{maxMs:500});
    expect((await resumed.next()).done).toBe(false);
    expect((await resumed.next()).done).toBe(true);
    expect(calls).toBe(1);
  });
  it('does not yield another record from a buffered chunk after cancellation',async()=>{
    const controller=new AbortController();
    const payload=(JSON.stringify(game())+'\n').repeat(3);
    const stream=streamAllGames('fixture',async()=>new Response(payload),undefined,{signal:controller.signal,assert(){}});
    expect((await stream.next()).done).toBe(false);
    controller.abort();
    await expect(stream.next()).rejects.toThrow();
  });
  it('rejects an oversized bounded slice before parsing a giant response',async()=>{
    let cancelled=false;
    const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(32*1024*1024+1));},cancel(){cancelled=true;}}));
    const stream=streamAllGames('fixture',async()=>response,undefined,undefined,{maxMs:1000});
    await expect(stream.next()).rejects.toThrow('lichess_slice_too_large');
    expect(cancelled).toBe(true);
  });
  it('cancels a stalled response at the request deadline rather than accepting partial EOF',async()=>{
    let cancelled=false;
    const response=new Response(new ReadableStream({cancel(){cancelled=true;}}));
    const controller=new AbortController();
    const permit={signal:new AbortController().signal,assert(){}};
    const pending=boundedPublicBody(response,permit,1024,controller.signal);
    controller.abort(Error('fixture deadline'));
    await expect(pending).rejects.toThrow('fixture deadline');
    expect(cancelled).toBe(true);
  });
  it('cancels a stalled history slice and reports a timeout instead of completion',async()=>{
    let cancelled=false;
    const fixture=async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}));
    const read=async()=>{for await(const _ of streamAllGames('fixture',fixture as typeof fetch,undefined,undefined,{maxMs:20})){}};
    await expect(read()).rejects.toThrow('lichess_slice_timeout');
    expect(cancelled).toBe(true);
  });
});

describe('toImportRow', () => {
  it('maps a game onto Patzer columns from the importing user’s side', () => {
    const row = toImportRow(game(), 'DrNykterstein')!;
    expect(row).toMatchObject({
      external_id: 'kAdOQKeh',
      white: 'respects_55',
      black: 'DrNykterstein',
      user_color: 'black',
      result: 'win',
      time_control: '180+0',
      time_class: 'blitz',
      end_time: new Date(1775677513708).toISOString(),
    });
    expect(row.pgn.endsWith('0-1')).toBe(true);
  });

  it('matches the username case-insensitively and scores losses and draws', () => {
    expect(toImportRow(game(), 'RESPECTS_55')!).toMatchObject({ user_color: 'white', result: 'loss' });
    expect(toImportRow(game({ winner: undefined, status: 'draw' }), 'drnykterstein')!.result).toBe('draw');
    expect(toImportRow(game({ winner: undefined, status: 'stalemate' }), 'drnykterstein')!.result).toBe('draw');
  });

  it('refuses to attribute a foreign game to the requesting account', () => {
    expect(toImportRow(game(), 'someone_else')).toBeNull();
  });

  it('classifies time controls with Patzer’s own rules', () => {
    expect(toImportRow(game({ clock: { initial: 60, increment: 0 } }), 'drnykterstein')!.time_class).toBe('bullet');
    expect(toImportRow(game({ clock: { initial: 600, increment: 5 } }), 'drnykterstein')!.time_class).toBe('rapid');
    const corr = toImportRow(game({ clock: undefined, daysPerTurn: 3, speed: 'correspondence' }), 'drnykterstein')!;
    expect(corr).toMatchObject({ time_control: '1/259200', time_class: 'daily' });
    const unlimited = toImportRow(game({ clock: undefined, speed: 'correspondence' }), 'drnykterstein')!;
    expect(unlimited).toMatchObject({ time_control: 'untimed', time_class: null });
  });

  it('names computer and anonymous opponents', () => {
    const vsAi = toImportRow(game({ players: { white: { user: { name: 'me', id: 'me' } }, black: { aiLevel: 4 } } }), 'me')!;
    expect(vsAi.black).toBe('Stockfish level 4');
    const vsAnon = toImportRow(game({ players: { white: { user: { name: 'me', id: 'me' } }, black: {} } }), 'me')!;
    expect(vsAnon.black).toBe('Anonymous');
  });

  it('skips variants and games that never really happened', () => {
    expect(toImportRow(game({ variant: 'chess960' }), 'x')).toBeNull();
    expect(toImportRow(game({ variant: 'fromPosition' }), 'x')).toBeNull();
    expect(toImportRow(game({ status: 'aborted' }), 'x')).toBeNull();
    expect(toImportRow(game({ status: 'noStart' }), 'x')).toBeNull();
    expect(toImportRow(game({ pgn: undefined }), 'x')).toBeNull();
  });

  it('skips a game that is missing parts instead of throwing', () => {
    const broken = [
      { ...game(), players: undefined },
      { ...game(), players: { white: game().players.white } },
      { ...game(), pgn: 42 },
      { ...game(), pgn: '   ' },
      { ...game(), id: undefined },
      { ...game(), lastMoveAt: undefined, createdAt: undefined },
      { ...game(), lastMoveAt: 9e15 },
    ] as unknown as LichessGame[];
    for (const g of broken) expect(toImportRow(g, 'x')).toBeNull();
  });

  it('never stores a player name that is not text', () => {
    const g = game();
    const odd = { ...g, players: { ...g.players, white: { ...g.players.white, user: { id: 'odd', name: {} } } } } as unknown as LichessGame;
    expect(typeof toImportRow(odd, 'drnykterstein')?.white).toBe('string');
  });

  it('excludes illegal PGNs, missing winners for decisive statuses, and ambiguous results', () => {
    expect(toImportRow(game({ pgn: 'not legal chess' }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ pgn: '1. e4 e5 2. Nonsense *' }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ pgn: 'a'.repeat(1_000_001) }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ winner: undefined, status: 'resign' }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ winner: undefined, status: 'futureStatus' }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ winner: 'white', status: 'draw' }), 'drnykterstein')).toBeNull();
    expect(toImportRow(game({ winner: undefined, status: 'outoftime' }), 'drnykterstein')?.result).toBe('draw');
  });
});

describe('parseNdjson', () => {
  it('reads one game per line and tolerates blank lines', () => {
    const body = `${JSON.stringify(game())}\n\n${JSON.stringify(game({ id: 'second' }))}\n`;
    expect(parseNdjson(body).map((g) => g.id)).toEqual(['kAdOQKeh', 'second']);
  });

  it('rejects a truncated or malformed upstream batch rather than silently dropping games', () => {
    expect(() => parseNdjson(`${JSON.stringify(game())}\n{"id":"torn`)).toThrow('invalid_export');
    for (const bad of ['null','42','"text"','[1,2]']) {
      expect(() => parseNdjson(`${JSON.stringify(game())}\n${bad}`)).toThrow('invalid_export');
    }
  });
});

describe('fetchRecentGames', () => {
  function fakeFetch(status: number, body = ''): { fetch: FetchLike; calls: { url: string; headers: Record<string, string> }[] } {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers });
      return { ok: status >= 200 && status < 300, status, text: async () => body };
    };
    return { fetch, calls };
  }

  it('asks for NDJSON with a User-Agent and passes max / since through', async () => {
    const { fetch, calls } = fakeFetch(200, JSON.stringify(game()));
    const games = await fetchRecentGames('DrNykterstein', { max: 20, since: 1700000000000 }, fetch);
    expect(games).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe('https://lichess.org/api/games/user/DrNykterstein');
    expect(url.searchParams.get('max')).toBe('20');
    expect(url.searchParams.get('since')).toBe('1700000000000');
    expect(url.searchParams.get('pgnInJson')).toBe('true');
    expect(calls[0]!.headers.Accept).toBe('application/x-ndjson');
    expect(calls[0]!.headers['User-Agent']).toMatch(/patzer/);
  });

  it('turns 404 and 429 into codes the route can map', async () => {
    await expect(fetchRecentGames('nobody_here', { max: 1 }, fakeFetch(404).fetch)).rejects.toThrow('not_found');
    await expect(fetchRecentGames('someone', { max: 1 }, fakeFetch(429).fetch)).rejects.toThrow('rate_limited');
    await expect(fetchRecentGames('someone', { max: 1 }, fakeFetch(503).fetch)).rejects.toThrow('lichess_503');
  });

  it('rejects an otherwise successful response with a truncated NDJSON game', async () => {
    await expect(fetchRecentGames('drnykterstein', { max: 20 },
      fakeFetch(200, `${JSON.stringify(game())}\n{"id":"torn`).fetch)).rejects.toThrow('invalid_export');
  });

  it('rejects an invalid username without calling Lichess', async () => {
    const { fetch, calls } = fakeFetch(200);
    await expect(fetchRecentGames('../admin', { max: 1 }, fetch)).rejects.toThrow('invalid_username');
    expect(calls).toHaveLength(0);
  });

  it('sends one request at a time, even after a failure', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const slow: FetchLike = async () => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { ok: false, status: 500, text: async () => '' };
    };
    await Promise.allSettled([1, 2, 3].map(() => fetchRecentGames('someone', { max: 1 }, slow)));
    expect(maxInFlight).toBe(1);
  });
});
