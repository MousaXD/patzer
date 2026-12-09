import {useEffect,useState} from 'react';
import {localDay} from './openingTrainer';

/** Refresh a *picker's* day on wake/focus or midnight without rebasing an
 * already offered practice attempt. Active drills/reviews own their day. */
export function usePracticeStudyDay(active=true):string{
  const [day,setDay]=useState(localDay);
  useEffect(()=>{
    if(!active)return;
    const refresh=()=>setDay(previous=>{
      const current=localDay();
      return current===previous?previous:current;
    });
    refresh();
    const onVisible=()=>{if(!document.hidden)refresh();};
    const interval=window.setInterval(refresh,60_000);
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',onVisible);
    return()=>{
      window.clearInterval(interval);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',onVisible);
    };
  },[active]);
  return day;
}
