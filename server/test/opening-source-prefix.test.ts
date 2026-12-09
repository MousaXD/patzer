import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';
let importPgnArchive: typeof import('../src/chess/pgnImport.js')['importPgnArchive'];
import { materializeOpeningPrefixBatch,openingPrefix,prepareOpeningReplay,persistOpeningPrefix,registerOpeningExposureDatabase,OpeningPopulationAccumulator,type OpeningAnalysisRow,type OpeningSource } from '../src/chess/openingExposure.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-opening-prefix-test-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,writer:Database.Database,reader:Database.Database,secret:string;
const pgn='1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *';
const otherPgn='1. d4 d5 2. c4 e6 *';
const source=(database:Database.Database,id:number)=>database.prepare(
  'SELECT id,user_id AS owner_id,source_revision,pgn,CAST(pgn AS BLOB) AS pgn_bytes,start_fen FROM games WHERE id=?').get(id) as OpeningSource;
const signed=(id:number)=>db.prepare('SELECT * FROM opening_source_prefixes WHERE game_id=?').get(id) as {game_id:number;source_digest:string;prefix_json:string;signature:string};
function fresh(key=secret){registerOpeningExposureDatabase(reader,key);}
beforeAll(async()=>{
  ({importPgnArchive}=await import('../src/chess/pgnImport.js'));
  ({db}=await import('../src/db.js'));
  expect(db.name).toBe(join(scratch,'test.db'));
  secret=(await import('../src/config.js')).config.sessionSecret;
  writer=new Database(db.name);reader=new Database(db.name,{readonly:true});
  writer.pragma('foreign_keys=ON');
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user'),(2,'other','x','user'),(3,'third','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other'),(3,'Third')");
});
afterAll(()=>{reader?.close();writer?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});

describe('source-only signed opening prefix evidence',()=>{
  it('materializes newly imported exact sources and verifies only matching signed prefixes on another connection',()=>{
    expect(importPgnArchive(db,1,pgn)).toEqual({total:1,imported:1,duplicates:0});
    expect(importPgnArchive(db,2,pgn)).toEqual({total:1,imported:1,duplicates:0});
    expect(importPgnArchive(db,1,pgn)).toEqual({total:1,imported:0,duplicates:1});
    const first=signed(1),second=signed(2);
    expect(first.source_digest).not.toBe(second.source_digest);
    expect(first.signature).not.toBe(second.signature);
    expect(JSON.parse(first.prefix_json).map((m:{san:string})=>m.san)).toEqual(['e4','e5','Nf3','Nc6','Bb5','a6']);
    const spy=vi.spyOn(Chess.prototype,'loadPgn');
    try{
      fresh();
      expect(openingPrefix(reader,source(reader,1))).toEqual(JSON.parse(first.prefix_json));
      expect(openingPrefix(reader,source(reader,2))).toEqual(JSON.parse(second.prefix_json));
      expect(spy).not.toHaveBeenCalled();
      const replace=writer.prepare('UPDATE opening_source_prefixes SET source_digest=?,prefix_json=?,signature=? WHERE game_id=?');
      // A proof copied to another owner, even with that row's valid digest,
      // cannot authenticate its prefix. Nor can forged prefix content.
      replace.run(second.source_digest,first.prefix_json,first.signature,2);
      replace.run(first.source_digest,'[{"san":"d4","fen":"forged"}]',first.signature,1);
      fresh();expect(openingPrefix(reader,source(reader,1))).toEqual(JSON.parse(first.prefix_json));
      expect(openingPrefix(reader,source(reader,2))).toEqual(JSON.parse(second.prefix_json));
      expect(spy).toHaveBeenCalledTimes(2);
      expect(signed(1).prefix_json).toContain('forged'); // read did not repair it
      replace.run(first.source_digest,first.prefix_json,first.signature,1);
      replace.run(second.source_digest,second.prefix_json,second.signature,2);
      spy.mockClear();fresh(secret+'-rotated');
      expect(openingPrefix(reader,source(reader,1))).toEqual(JSON.parse(first.prefix_json));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(signed(1)).toEqual(first);
    }finally{spy.mockRestore();fresh();}
  });
  it('fences delayed materialization and owner/source ABA without changing authoritative history',()=>{
    const original=source(reader,1),old=signed(1),proof=prepareOpeningReplay(original.pgn).proof;
    expect(proof).not.toBeNull();
    writer.prepare('UPDATE games SET pgn=? WHERE id=1').run(otherPgn);
    expect(openingPrefix(reader,source(reader,1))?.[0]?.san).toBe('d4');
    writer.prepare('UPDATE games SET pgn=? WHERE id=1').run(original.pgn);
    expect(source(reader,1).source_revision).toBe(original.source_revision+2);
    expect(db.transaction(()=>persistOpeningPrefix(db,1,1,proof,original.source_revision)).immediate()).toBe(false);
    expect(signed(1)).toEqual(old);
    const spy=vi.spyOn(Chess.prototype,'loadPgn');
    try{
      fresh();expect(openingPrefix(reader,source(reader,1))?.[0]?.san).toBe('e4');
      expect(spy).toHaveBeenCalledTimes(1);
      const before=db.prepare('SELECT * FROM games ORDER BY id').all();
      expect(materializeOpeningPrefixBatch(db,0,1)).toMatchObject({checked:1,written:1,last_id:1,has_more:true});
      expect(materializeOpeningPrefixBatch(db,1,1)).toMatchObject({checked:1,already:1,last_id:2,has_more:false});
      expect(db.prepare('SELECT * FROM games ORDER BY id').all()).toEqual(before);
      expect(signed(1).source_digest).not.toBe(old.source_digest);
      spy.mockClear();fresh();expect(openingPrefix(reader,source(reader,1))?.[0]?.san).toBe('e4');
      expect(spy).not.toHaveBeenCalled();
      const ownerProof=signed(1);
      writer.prepare('UPDATE games SET user_id=3 WHERE id=1').run();
      writer.prepare('UPDATE games SET user_id=1 WHERE id=1').run();
      fresh();expect(openingPrefix(reader,source(reader,1))?.[0]?.san).toBe('e4');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(signed(1)).toEqual(ownerProof);
      expect(db.transaction(()=>persistOpeningPrefix(db,1,1,{...proof!})).immediate()).toBe(false);
      expect(db.transaction(()=>persistOpeningPrefix(db,1,1,prepareOpeningReplay(otherPgn).proof)).immediate()).toBe(false);
    }finally{spy.mockRestore();fresh();}
  });
  it('shares only exact short replay verdicts within one population scan, keeping all row-specific counts',()=>{
    const valid='1. a4 e5 *',invalid='1. a4 e5 2. e5 *';
    const insert=db.prepare("INSERT INTO games(user_id,source,pgn,user_color,result,eco,start_fen) VALUES(?,'imported',?,?,?,?,?)");
    const ids:number[]=[];
    try{
      for(let i=0;i<120;i++)ids.push(Number(insert.run(1,valid,i%3===0?'black':'white',i%3===0?'loss':i%3===1?'win':null,'A00',null).lastInsertRowid));
      for(let i=0;i<10;i++)ids.push(Number(insert.run(1,invalid,'white','win','A00',null).lastInsertRowid));
      ids.push(Number(insert.run(1,valid,'white','win','A00',new Chess().fen()).lastInsertRowid));
      ids.push(Number(insert.run(2,valid,'white','win','A00',null).lastInsertRowid));
      const rows=ids.map(id=>db.prepare("SELECT id AS game_id,user_id AS evidence_owner_id,source_revision AS current_source_revision,pgn,CAST(pgn AS BLOB) AS evidence_bytes_pgn,start_fen,user_color,result,eco,opening_name AS game_opening_name FROM games WHERE id=?").get(id) as OpeningAnalysisRow);
      const spy=vi.spyOn(Chess.prototype,'loadPgn');
      try{
        fresh();
        const scan=new OpeningPopulationAccumulator(reader);
        for(const r of rows.slice(0,-1))scan.observe(r,null);
        expect(scan.finish(130)).toMatchObject({coverage:{legal_replay:120,excluded_no_custom_start:10,known_side:120,known_result:80,grouped:120},top:[{color:'white',played:80,wins:40,other_results:40,accuracy_games:0,avg_accuracy:null},{color:'black',played:40,losses:40,accuracy_games:0,avg_accuracy:null}]});
        // One legal and one invalid exact text replay, never source/owner
        // metadata or an admitted score from another row.
        expect(spy).toHaveBeenCalledTimes(2);
        const otherScan=new OpeningPopulationAccumulator(reader);otherScan.observe(rows.at(-1)!,null);
        expect(otherScan.finish(1).coverage.legal_replay).toBe(1);
        expect(spy).toHaveBeenCalledTimes(3);
        // A fresh scan must see changed source bytes, and malformed UTF8
        // cannot hit a cached verdict just because decoded text matches.
        writer.prepare("UPDATE games SET pgn=? WHERE id=?").run(invalid,ids[0]);
        const changed=db.prepare("SELECT id AS game_id,user_id AS evidence_owner_id,source_revision AS current_source_revision,pgn,CAST(pgn AS BLOB) AS evidence_bytes_pgn,start_fen,user_color,result,eco,opening_name AS game_opening_name FROM games WHERE id=?").get(ids[0]) as OpeningAnalysisRow;
        const next=new OpeningPopulationAccumulator(reader);
        next.observe(changed,null);next.observe(rows[1]!,null);
        next.observe({...rows[2]!,evidence_bytes_pgn:Buffer.from('different bytes')},null);
        expect(next.finish(3).coverage).toMatchObject({legal_replay:1,excluded_no_custom_start:2});
        expect(db.prepare("SELECT COUNT(*) n FROM opening_source_prefixes WHERE game_id>=?").get(ids[0])).toEqual({n:0});
      }finally{spy.mockRestore();fresh();}
    }finally{for(const id of ids)db.prepare("DELETE FROM games WHERE id=?").run(id);}
  });
  it('never signs custom, invalid or mismatched sources and rolls back derived writes with import failure',()=>{
    const fen=new Chess().fen();
    expect(prepareOpeningReplay(`[FEN "${fen}"]\n\n1. e4 *`).proof).toBeNull();
    expect(prepareOpeningReplay('*').proof).toBeNull();
    expect(()=>prepareOpeningReplay('1. e4 e5 2. e5 *')).toThrow();
    const before=db.prepare('SELECT COUNT(*) n FROM games').get();
    const evidenceBefore=db.prepare('SELECT * FROM opening_source_prefixes ORDER BY game_id').all();
    db.exec(`CREATE TRIGGER fixture_prefix_rollback BEFORE INSERT ON opening_source_prefixes BEGIN SELECT RAISE(ROLLBACK,'fixture_prefix_rollback'); END`);
    try{expect(()=>importPgnArchive(db,1,otherPgn)).toThrow(/fixture_prefix_rollback/);}
    finally{db.exec('DROP TRIGGER fixture_prefix_rollback');}
    expect(db.prepare('SELECT COUNT(*) n FROM games').get()).toEqual(before);
    expect(db.prepare('SELECT * FROM opening_source_prefixes ORDER BY game_id').all()).toEqual(evidenceBefore);
    expect(()=>materializeOpeningPrefixBatch(db,0,101)).toThrow('invalid_opening_prefix_batch');
    expect(importPgnArchive(db,1,otherPgn)).toMatchObject({imported:1});
    const id=(db.prepare('SELECT MAX(id) id FROM games').get() as {id:number}).id;
    expect(signed(id)).toBeDefined();
    db.prepare('DELETE FROM games WHERE id=?').run(id);
    expect(signed(id)).toBeUndefined();
  });
});
