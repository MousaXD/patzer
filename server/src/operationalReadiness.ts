import type Database from 'better-sqlite3';

/** Read-only readiness. Startup has already checked the schema structure;
 * this endpoint cannot establish disk capacity or successful future UCI work. */
export function operationalReadiness(db:Database.Database,revision:number,localExecutable:()=>boolean){
  let database=false;
  try{
    const row=db.prepare('SELECT max(revision) AS revision FROM patzer_schema_migrations').get() as {revision:number|null};
    database=db.open&&!db.readonly&&row.revision===revision&&db.pragma('foreign_keys',{simple:true})===1
      &&db.pragma('query_only',{simple:true})===0;
  }catch{/* fixed boolean only */}
  let local_engine_executable=false;
  try{local_engine_executable=localExecutable();}catch{/* fixed boolean only */}
  return {ok:database&&local_engine_executable,database,local_engine_executable,schema_revision:revision};
}
