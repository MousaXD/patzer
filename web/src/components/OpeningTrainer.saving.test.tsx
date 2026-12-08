// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
const mocks = vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),del:vi.fn()}));
vi.mock('../api',()=>({api:mocks}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string,opts?:{defaultValue?:string})=>opts?.defaultValue??key})}));
vi.mock('../lib/sounds',()=>({soundForMove:vi.fn(),inferMoveFlagsFromSan:vi.fn()}));
vi.mock('./ChessBoard',()=>({default:({onMove,movable}: {onMove:(uci:string)=>void;movable:boolean})=><>
  <button disabled={!movable} onClick={()=>onMove('e2e4')}>Play e4</button>
  <button disabled={!movable} onClick={()=>onMove('d2d4')}>Play d4</button>
</>}));
import OpeningTrainer from './OpeningTrainer';
import { useAuth, type User } from '../state/auth';
const user=(id:number)=>({id,username:'fixture'+id,role:'user',profile:{board_theme:'green'}} as User);
const line={id:'fixture',eco:'A00',name:'Fixture opening',moves:['e4'],color:'white'};
const item={id:42,revision:7,line_id:null,line_name:'Fixture',color:'white',moves:[],fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',misses:1,streak:0};
function mount(){
 const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
 const router=createMemoryRouter([{path:'/',element:<><Link to="/home">Global Home</Link><OpeningTrainer repertoirePrefix={null} onClearRepertoire={()=>{}}/></>},{path:'/home',element:<p>Home reached</p>}],{initialEntries:['/']});
 render(<StrictMode><QueryClientProvider client={qc}><RouterProvider router={router}/></QueryClientProvider></StrictMode>);
 return {qc,router};
}
beforeEach(()=>{
 useAuth.setState({user:user(1),loading:false});
 mocks.get.mockImplementation((url:string)=>{
  if(url.startsWith('/api/openings/trainer/review?'))return Promise.resolve({items:[item]});
  if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
  throw new Error('unexpected request '+url);
 });
});
afterEach(()=>{cleanup();vi.clearAllMocks();useAuth.setState({user:null});});
async function drill(){
 fireEvent.click(await screen.findByRole('button',{name:/openings.trainer.lineNames.fixture|Fixture opening/}));
 fireEvent.click(screen.getByRole('button',{name:/openings.trainer.practiseNow/}));
}
async function review(){fireEvent.click(await screen.findByRole('button',{name:'openings.trainer.reviewStart'}));await screen.findByRole('button',{name:'Play e4'});}
describe('opening save acknowledgements',()=>{
 it('does not claim failed misses are queued; retries the identical operation after completion',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ok:true});
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  expect(screen.queryByText('openings.trainer.doneMissed')).toBeNull();
  expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({moves:['e4'],owner_id:1,operation_id:expect.any(String)});
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText('openings.trainer.doneMissed');
  expect(mocks.post.mock.calls[0]).toEqual(mocks.post.mock.calls[1]);
 });
 it('blocks navigation while a save is unconfirmed and permits explicit leave',async()=>{
  mocks.post.mockRejectedValue(new Error('queue_full'));
  const {router}=mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Global Home'));
  await screen.findByRole('button',{name:'Stay and save'});
  expect(router.state.location.pathname).toBe('/');
  fireEvent.click(screen.getByRole('button',{name:'Leave without confirmation'}));
  await screen.findByText('Home reached');
 });
 it('does not let a failed review answer turn into a different attempt; same payload can retry',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({correct:true,expected_san:'e4',expected_uci:'e2e4',streak:1,learned:false});
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  await screen.findByRole('alert');
  expect((screen.getByRole('button',{name:'Play d4'}) as HTMLButtonElement).disabled).toBe(true);
  expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({owner_id:1,revision:7,uci:'e2e4',first:true});
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText('openings.trainer.correct');
  expect(mocks.post.mock.calls[0]).toEqual(mocks.post.mock.calls[1]);
 });
 it('treats a stale review as unrecorded and never retries it blindly',async()=>{
  mocks.post.mockRejectedValue(new Error('stale_review'));
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  expect((await screen.findByRole('alert')).textContent).toContain('This review item changed');
  expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  expect(screen.queryByText('openings.trainer.correct')).toBeNull();
 });
 it('remounts on account switch and ignores the old request acknowledgement',async()=>{
  let resolve!: (x:unknown)=>void;
  mocks.post.mockReturnValueOnce(new Promise(res=>{resolve=res;}));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByText('Saving missed moves…');
  act(()=>useAuth.setState({user:user(2)}));
  await screen.findByRole('button',{name:/Fixture opening/});
  await act(async()=>resolve({ok:true}));
  expect(screen.queryByText('openings.trainer.doneMissed')).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.get.mock.calls.some(([url])=>url.includes('owner_id=2'))).toBe(true);
 });
});
