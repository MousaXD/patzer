// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import KeyboardChessMove from './KeyboardChessMove';

vi.mock('react-i18next',()=>({useTranslation:()=>({t:(_key:string,options:{defaultValue?:string})=>options.defaultValue})}));
afterEach(cleanup);
const start='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const enter=(notation:string)=>{
  fireEvent.change(screen.getByRole('textbox',{name:'Play a move with your keyboard'}),{target:{value:notation}});
  fireEvent.click(screen.getByRole('button',{name:'Play move'}));
};

describe('keyboard chess move input',()=>{
  it('does not submit illegal SAN and does submit the same canonical UCI as a board move',()=>{
    const onMove=vi.fn();
    render(<KeyboardChessMove fen={start} enabled onMove={onMove}/>);
    enter('Na9');
    expect(screen.getByRole('alert').textContent).toContain('Enter a legal move');
    expect(onMove).not.toHaveBeenCalled();
    enter('Nf3');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('g1f3');
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('accepts coordinate moves, including underpromotion, from the visible board',()=>{
    const onMove=vi.fn();
    const fen='4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
    render(<KeyboardChessMove fen={fen} enabled onMove={onMove}/>);
    enter('A7A8N');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('a7a8n');
  });

  it('does not permit a move when the player is waiting for the opponent or a save',()=>{
    const onMove=vi.fn();
    render(<KeyboardChessMove fen={start} enabled={false} onMove={onMove}/>);
    expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button',{name:'Play move'}) as HTMLButtonElement).disabled).toBe(true);
    expect(onMove).not.toHaveBeenCalled();
  });
  it('announces the premove queue honestly, validates against its displayed position and uses a 44px input target',()=>{
    const onMove=vi.fn();
    render(<KeyboardChessMove fen={start} enabled queue onMove={onMove}/>);
    const field=screen.getByRole('textbox',{name:'Queue a premove with your keyboard'});
    const send=screen.getByRole('button',{name:'Queue premove'});
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText(/queued, not sent until your turn/)).toBeTruthy();
    expect(field.className).toContain('min-h-11');
    expect(send.className).toContain('min-h-11');
    enterPremove('Qh5');
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Enter a legal move');
    enterPremove('e2e4');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('e2e4');
  });
});

function enterPremove(notation:string){
  fireEvent.change(screen.getByRole('textbox',{name:'Queue a premove with your keyboard'}),{target:{value:notation}});
  fireEvent.click(screen.getByRole('button',{name:'Queue premove'}));
}
