import {describe, expect, it} from 'vitest';
import {importOpeningMetadata,prepareImportedOpeningEnrichment} from '../src/chess/importOpening.js';
import Database from 'better-sqlite3';

describe('imported opening display metadata', () => {
  it('enriches only identical TEXT bytes and owner/source even with a case-insensitive schema', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE games(user_id INTEGER, source TEXT, external_id TEXT, pgn TEXT COLLATE NOCASE, eco TEXT, opening_name TEXT)');
      const insert=db.prepare('INSERT INTO games VALUES(?,?,?,?,NULL,NULL)');
      insert.run(1,'chesscom','same','1. e4 e5 *');
      insert.run(1,'chesscom','case','1. E4 e5 *');
      insert.run(1,'chesscom','blob',Buffer.from('1. e4 e5 *'));
      insert.run(2,'chesscom','same','1. e4 e5 *');
      const enrich=prepareImportedOpeningEnrichment(db), pgn='1. e4 e5 *', metadata=importOpeningMetadata(pgn);
      expect(enrich(1,'chesscom','case',pgn,metadata)).toBe(false);
      expect(enrich(1,'chesscom','blob',pgn,metadata)).toBe(false);
      expect(enrich(1,'lichess','same',pgn,metadata)).toBe(false);
      expect(enrich(1,'chesscom','same',pgn,metadata)).toBe(true);
      expect(db.prepare('SELECT user_id,external_id FROM games WHERE eco IS NOT NULL').all()).toEqual([{user_id:1,external_id:'same'}]);
    } finally {db.close();}
  });
  it('classifies a known line from chess moves without claiming an analysis is complete', () => {
    expect(importOpeningMetadata('1. e4 e5 *')).toEqual({eco:'C20',openingName:"King's Pawn Game"});
  });

  it('does not invent an opening name for a conflicting source ECO header', () => {
    expect(importOpeningMetadata('[ECO "A00"]\n\n1. e4 e5 *'))
      .toEqual({eco:'A00',openingName:null});
  });

  it('never labels a custom starting position as an ordinary opening', () => {
    const custom = '[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"]\n\n1. e4 e5 *';
    expect(importOpeningMetadata(custom)).toEqual({eco:null,openingName:null});
  });
});
