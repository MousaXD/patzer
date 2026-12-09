import {describe,it,expect} from 'vitest';
import {ApplicationDrain,observeApplicationDrain} from '../src/applicationDrain.js';

describe('cooperative application drain',()=>{
  it('does not acknowledge cancellation until admitted work and owned closure settle',async()=>{
    const scope=new ApplicationDrain(),release=scope.enter()!;
    let finish!:()=>void;
    const closing=new Promise<void>(resolve=>{finish=resolve;});
    expect(await observeApplicationDrain(scope,[closing],()=>true,40)).toBe('deadline');
    expect(scope.signal.aborted).toBe(true);
    expect(scope.enter()).toBeNull();
    expect(scope.active).toBe(1);
    release();release();expect(scope.active).toBe(0);
    finish();
    expect(await observeApplicationDrain(scope,[closing],()=>true,200)).toBe('drained');
  });
  it('requires resource settlement even after all application tasks return',async()=>{
    const scope=new ApplicationDrain();
    expect(await observeApplicationDrain(scope,[Promise.resolve()],()=>false,40)).toBe('deadline');
  });
  it('never reports failed closure or resource observation as a successful drain',async()=>{
    expect(await observeApplicationDrain(new ApplicationDrain(),[Promise.reject(Error('fixture'))],()=>true,200)).toBe('failed');
    expect(await observeApplicationDrain(new ApplicationDrain(),[Promise.resolve()],()=>{throw Error('fixture');},200)).toBe('failed');
  });
});
