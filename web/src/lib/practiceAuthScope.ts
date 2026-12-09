import {useAuth} from '../state/auth';
// The persistence key stays account-scoped so a new session can explicitly
// recover a dispatched command. Asynchronous authority is session-scoped.
export function practiceScopeCurrent(scope:{owner:number;incarnation:string}|null,epoch:number):boolean{
  const state=useAuth.getState();
  return !!scope&&!state.loading&&state.sessionEpoch===epoch&&state.user?.id===scope.owner&&state.user.created_at===scope.incarnation;
}
export function practiceIncarnationHeaders(scope:{incarnation:string}|null){
  return scope?{headers:{'X-Patzer-Account-Created-At':scope.incarnation}}:undefined;
}
