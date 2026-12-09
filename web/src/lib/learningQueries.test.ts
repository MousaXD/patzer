import { QueryClient } from '@tanstack/react-query';
import { expect,it } from 'vitest';
import { invalidateLearningProjections } from './learningQueries';

it('invalidates only the acknowledging owner’s learning projections, preserving active exercise offers',async()=>{
  const client=new QueryClient();
  const projections=['insights-v2','plan','plan-home','achievements','achievements-home'];
  const offers=['train-next','opening-trainer-review','tactics-next','tactics-daily-play','insights-cohort'];
  for(const owner of [17,18])for(const key of [...projections,...offers])client.setQueryData([key,owner,'fixture'],{owner,key});
  await invalidateLearningProjections(client,17);
  for(const owner of [17,18])for(const key of [...projections,...offers]){
    expect(client.getQueryState([key,owner,'fixture'])?.isInvalidated).toBe(owner===17&&projections.includes(key));
    expect(client.getQueryData([key,owner,'fixture'])).toEqual({owner,key});
  }
  client.clear();
});
