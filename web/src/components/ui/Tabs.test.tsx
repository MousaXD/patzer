// @vitest-environment happy-dom
import {useState} from 'react';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Tabs} from './index';

afterEach(cleanup);
const items=[{value:'one',label:'One',content:<button>First action</button>},
  {value:'two',label:'Two',content:<button>Second action</button>},
  {value:'disabled',label:'Unavailable',disabled:true,content:null}];

describe('route-controlled tabs',()=>{
  it('links reciprocal panels, skips disabled tabs and wraps keyboard selection',()=>{
    function Example(){
      const [value,setValue]=useState('one');
      return <Tabs label="Sections" items={items} value={value} onValueChange={setValue} unmountInactive/>;
    }
    render(<Example/>);
    const one=screen.getByRole('tab',{name:'One'}),two=screen.getByRole('tab',{name:'Two'});
    const check=(active:HTMLElement,inactive:HTMLElement)=>{
      expect(active.getAttribute('aria-selected')).toBe('true');
      expect(active.tabIndex).toBe(0);
      expect(inactive.tabIndex).toBe(-1);
      expect(document.activeElement).toBe(active);
      const panel=screen.getByRole('tabpanel');
      expect(panel.id).toBe(active.getAttribute('aria-controls'));
      expect(panel.getAttribute('aria-labelledby')).toBe(active.id);
      expect(document.getElementById(inactive.getAttribute('aria-controls')!)?.hidden).toBe(true);
    };
    one.focus();check(one,two);
    fireEvent.keyDown(one,{key:'ArrowRight'});check(two,one);
    expect(screen.queryByRole('button',{name:'First action'})).toBeNull();
    fireEvent.keyDown(two,{key:'ArrowRight'});check(one,two);
    fireEvent.keyDown(one,{key:'End'});check(two,one);
    fireEvent.keyDown(two,{key:'Home'});check(one,two);
    fireEvent.keyDown(one,{key:'ArrowLeft'});check(two,one);
  });
  it('retains selected focus until a controlled navigation actually commits',()=>{
    const onChange=vi.fn();
    const {rerender}=render(<Tabs items={items} value="one" onValueChange={onChange} unmountInactive/>);
    const one=screen.getByRole('tab',{name:'One'}),two=screen.getByRole('tab',{name:'Two'});
    one.focus();fireEvent.keyDown(one,{key:'End'});
    expect(onChange).toHaveBeenCalledWith('two');
    expect(document.activeElement).toBe(one);
    rerender(<Tabs items={items} value="two" onValueChange={onChange} unmountInactive/>);
    expect(document.activeElement).toBe(two);
  });
  it('restores focus to the selected tab when dynamic panel content unmounts',()=>{
    const {rerender}=render(<Tabs items={items} value="one" onValueChange={()=>{}} unmountInactive/>);
    screen.getByRole('button',{name:'First action'}).focus();
    rerender(<Tabs items={items} value="two" onValueChange={()=>{}} unmountInactive/>);
    expect(document.activeElement).toBe(screen.getByRole('tab',{name:'Two'}));
  });
  it('restores roving focus on route-driven changes without stealing external focus',()=>{
    const view=(value:string)=><><button>Outside</button><Tabs items={items} value={value} onValueChange={()=>{}} unmountInactive/></>;
    const {rerender}=render(view('one'));
    const one=screen.getByRole('tab',{name:'One'}),two=screen.getByRole('tab',{name:'Two'});
    one.focus();rerender(view('two'));expect(document.activeElement).toBe(two);
    screen.getByRole('button',{name:'Outside'}).focus();rerender(view('one'));
    expect(document.activeElement).toBe(screen.getByRole('button',{name:'Outside'}));
    expect(one.tabIndex).toBe(0);
  });
});
