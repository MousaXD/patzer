import { db } from '../db.js';
import { studyCalendar } from './studyCalendar.js';
import { tacticsRecallSummary } from './tactics.js';
import { openingPracticeSummary } from './openingTrainer.js';

/** Historical observations, not a mastery or playing-strength estimate.
 * No raw positions, attempts, external text or additional engine work. */
export function learningRetention(owner:number){
  const calendar=studyCalendar(owner);
  const personal=db.prepare(`SELECT COUNT(*) AS counted,
    COALESCE(SUM(CASE WHEN reported_solved=1 AND verification='canonical_line' THEN 1 ELSE 0 END),0) AS checked_lines,
    COALESCE(SUM(CASE WHEN reported_solved=1 AND alternative_kind IS NOT NULL THEN 1 ELSE 0 END),0) AS checked_alternatives
    FROM personal_practice_events WHERE user_id=? AND counted=1`).get(owner) as {counted:number;checked_lines:number;checked_alternatives:number};
  return {scope:'recorded_practice' as const,study_day:calendar?.day??null,timezone:calendar?.timezone??null,
    personal,tactics:tacticsRecallSummary(owner),openings:openingPracticeSummary(owner)};
}
