/** Compact cursor checkpoints, never retained game rows. Keep enough for a
 * million rows of normal 40-record pages; the UI can restart if a live
 * cursor boundary changes or an exceptionally long trail is unavailable. */
export const LIBRARY_PAGE_SIZE=40;
export const LIBRARY_RETAINED_PAGES=15;
const MAX_CHECKPOINTS=25_000;
export type LibraryPageRequest={offset:number;limit:number;cursor?:string};
type Edge={previous:LibraryPageRequest;next:LibraryPageRequest};
export type LibraryTrail={edges:Record<number,Edge>;highWater:number};
export const emptyLibraryTrail=():LibraryTrail=>({edges:{},highWater:0});
export function sameLibraryRequest(a:LibraryPageRequest|undefined,b:LibraryPageRequest|undefined){
  return !!a&&!!b&&a.offset===b.offset&&a.limit===b.limit&&a.cursor===b.cursor;
}
export function nextLibraryRequest(page:{games:unknown[];total:number;offset?:number;has_more?:boolean;next_cursor?:string|null},request:LibraryPageRequest):LibraryPageRequest|undefined{
  if(typeof page.has_more==='boolean'){
    if(!page.has_more||!page.games.length)return undefined;
    const offset=(page.next_cursor?request.offset:page.offset??request.offset)+page.games.length;
    if(!Number.isSafeInteger(offset)||offset<=request.offset||offset>1_000_000)return undefined;
    return {offset,limit:LIBRARY_PAGE_SIZE,...(page.next_cursor?{cursor:page.next_cursor}:{})};
  }
  if(request.limit>=200||page.games.length<request.limit||page.games.length>=page.total)return undefined;
  return {offset:0,limit:Math.min(200,request.limit+LIBRARY_PAGE_SIZE)};
}
export function previousLibraryRequest(trail:LibraryTrail,first:LibraryPageRequest){
  const edge=trail.edges[first.offset];
  return edge&&sameLibraryRequest(edge.next,first)?edge.previous:undefined;
}
export function recordLibraryPage(trail:LibraryTrail,request:LibraryPageRequest,next:LibraryPageRequest|undefined,count:number,backward:boolean):LibraryTrail{
  if(!Number.isSafeInteger(count)||count<0)return trail;
  const end=request.offset+count;
  if(backward)return trail; // validate against the original boundary, not a new trail
  const known=Object.values(trail.edges).find(edge=>edge.previous.offset===request.offset);
  // A changed forward continuation invalidates all downstream checkpoints;
  // the previously visited population must not be claimed as the new one.
  const changed=!!known&&(!sameLibraryRequest(known.previous,request)||!sameLibraryRequest(known.next,next));
  let edges=changed?Object.fromEntries(Object.entries(trail.edges).filter(([,edge])=>edge.previous.offset<request.offset)):trail.edges;
  let highWater=changed?end:Math.max(trail.highWater,end);
  if(!next||next.offset===request.offset){
    if(!next)highWater=end;
    return {edges,highWater};
  }
  if(Object.keys(edges).length<MAX_CHECKPOINTS||edges[next.offset])edges={...edges,[next.offset]:{previous:request,next}};
  return {edges,highWater};
}
