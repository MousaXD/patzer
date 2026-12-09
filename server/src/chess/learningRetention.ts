import { db } from '../db.js';
import { shiftDay, studyCalendar } from './studyCalendar.js';
import { tacticsRecallSummary } from './tactics.js';
import { openingPracticeSummary } from './openingTrainer.js';

// One owner-scoped aggregate for Train and retention. Only counted failed
// events have a first-failure category; older events retain unknown reasons.
export function personalPracticeEventCounts(owner:number){
  const row=db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(reported_solved),0) AS solved,
    COALESCE(SUM(CASE WHEN verification='canonical_line' THEN 1 ELSE 0 END),0) AS canonical,
    COALESCE(SUM(CASE WHEN alternative_kind IS NOT NULL THEN 1 ELSE 0 END),0) AS alternatives,
    COALESCE(SUM(CASE WHEN reported_solved=1 AND verification='canonical_line' THEN 1 ELSE 0 END),0) AS checked_lines,
    COALESCE(SUM(CASE WHEN reported_solved=1 AND alternative_kind IS NOT NULL THEN 1 ELSE 0 END),0) AS checked_alternatives,
    COALESCE(SUM(CASE WHEN reported_solved=0 AND first_failure_kind='move' THEN 1 ELSE 0 END),0) AS move,
    COALESCE(SUM(CASE WHEN reported_solved=0 AND first_failure_kind='hint' THEN 1 ELSE 0 END),0) AS hint,
    COALESCE(SUM(CASE WHEN reported_solved=0 AND first_failure_kind='reveal' THEN 1 ELSE 0 END),0) AS reveal,
    COALESCE(SUM(CASE WHEN reported_solved=0 AND first_failure_kind IS NULL THEN 1 ELSE 0 END),0) AS unknown
    FROM personal_practice_events WHERE user_id=? AND counted=1`).get(owner) as {
    total:number;solved:number;canonical:number;alternatives:number;checked_lines:number;checked_alternatives:number;
    move:number;hint:number;reveal:number;unknown:number
  };
  const {move,hint,reveal,unknown,checked_lines,checked_alternatives,...events}=row;
  return {events:{...events,self_reported:events.total-events.canonical-events.alternatives,first_failures:{move,hint,reveal,unknown}},
    retention:{counted:events.total,checked_lines,checked_alternatives,first_failures:{move,hint,reveal,unknown}}};
}

/** Sparse, owner-scoped history of actual acknowledged study-day events.
 * Regular unrated tactics attempts have only a UTC event timestamp, so they
 * are deliberately excluded rather than assigned a guessed local study day. */
export function learningDayActivity(owner:number,throughDay:string){
  const since=shiftDay(throughDay,-27);
  type DayRow={day:string;personal:number;openings:number;tactics_daily:number;tactics_recall:number};
  const days=db.prepare(`SELECT day,
    SUM(personal) AS personal,SUM(openings) AS openings,
    SUM(tactics_daily) AS tactics_daily,SUM(tactics_recall) AS tactics_recall
    FROM (
      SELECT study_day AS day,COUNT(*) AS personal,0 AS openings,0 AS tactics_daily,0 AS tactics_recall
        FROM personal_practice_events WHERE user_id=? AND counted=1 AND study_day BETWEEN ? AND ? GROUP BY study_day
      UNION ALL
      SELECT study_day AS day,0,COUNT(*),0,0
        FROM opening_practice_events WHERE user_id=? AND counted=1 AND study_day BETWEEN ? AND ? GROUP BY study_day
      UNION ALL
      SELECT day,0,0,COUNT(*),0
        FROM tactics_daily_completions WHERE user_id=? AND day BETWEEN ? AND ? GROUP BY day
      UNION ALL
      SELECT recall_day AS day,0,0,0,COUNT(*)
        FROM tactics_practice_receipts WHERE user_id=? AND recall_counted=1 AND recall_day BETWEEN ? AND ? GROUP BY recall_day
    ) GROUP BY day ORDER BY day DESC LIMIT 28`).all(
    owner,since,throughDay,owner,since,throughDay,owner,since,throughDay,owner,since,throughDay) as DayRow[];
  return {scope:'counted_study_day_receipts' as const,since,through:throughDay,window_days:28,days};
}

/** Historical observations, not a mastery or playing-strength estimate.
 * No raw positions, attempts, external text or additional engine work. */
export function learningRetention(owner:number){
  const calendar=studyCalendar(owner);
  const personal=personalPracticeEventCounts(owner).retention;
  return {scope:'recorded_practice' as const,study_day:calendar?.day??null,timezone:calendar?.timezone??null,
    activity:learningDayActivity(owner,calendar?.day??new Date().toISOString().slice(0,10)),
    personal,tactics:tacticsRecallSummary(owner),openings:openingPracticeSummary(owner)};
}
