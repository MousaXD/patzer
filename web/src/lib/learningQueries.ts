import type { QueryClient } from '@tanstack/react-query';

// A committed practice observation is shared by Insights, Plan and the
// Home projections. Do not invalidate another account's private cache or
// replace an in-progress puzzle/review offer on receipt acknowledgement.
const projections=new Set(['insights-v2','plan','plan-home','achievements','achievements-home']);
export function invalidateLearningProjections(client:QueryClient,owner:number){
  return client.invalidateQueries({predicate:({queryKey})=>queryKey[1]===owner&&typeof queryKey[0]==='string'&&projections.has(queryKey[0])});
}
