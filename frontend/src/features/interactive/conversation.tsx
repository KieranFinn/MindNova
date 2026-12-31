import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { Message } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { StudioBook } from './library';
import { PracticeBook } from '../practice/book';
import { DockContext } from './Dock';

type Connection = {
  book: StudioBook;
  practice: PracticeBook;
  held: boolean;
  ask?: (text:string) => void;
};
export const FigureContext = createContext<Connection | undefined>(undefined);
export function useConnection() {
  const connection = useContext(FigureContext);
  if (!connection) throw new Error('请在对话中打开图解。');
  return connection;
}

interface Panel {
  nodeId:string; regionId:string; draft:string; messages:Message[];
  held:boolean; generating:boolean; parked?:boolean;
  onSend:()=>boolean;
  onDraft:(text:string)=>void;
}

export function useFigures({nodeId,regionId,messages,held,generating,parked,draft,onSend,onDraft}:Panel) {
  const dock = useContext(DockContext);
  const book = useMemo(()=>new StudioBook(nodeId,regionId),[nodeId,regionId]);
  const practice = useMemo(()=>new PracticeBook(nodeId,regionId),[nodeId,regionId]);
  const [focus,bump]=useState(0);
  const latest = useMemo(()=>messages.slice().reverse().find(m=>m.nodeId===nodeId && m.role==='assistant' && m.status==='completed'),[messages,nodeId]);
  useEffect(()=>{
    if (latest) void book.load();
    return book.close;
  },[book,latest?.id,latest?.revision]);
  useEffect(()=>{
    if (latest) void practice.load();
    return practice.close;
  },[practice,!!latest]);
  const add=useEvent((text:string)=>{
    if (held||generating||parked) return;
    onDraft(draft+(draft?'\n\n':'')+text);
    dock?.showComposer();
    bump(n=>n+1);
  });
  const connection=useMemo(()=>({book,practice,held,ask:held||generating||parked?undefined:add}),[book,practice,held,generating,parked,add]);
  const send=useEvent(()=>{if (!held&&!generating&&!parked&&draft.trim()) onSend();});
  return {connection,focus,send};
}
